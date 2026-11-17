import { createServer, type Server, type Socket } from "node:net";

/**
 * A tiny PostgreSQL wire-protocol server on loopback, for tests of the database client's
 * bounds (CORE-9 / SEC-1). It speaks just enough of protocol 3.0 for node-postgres:
 * trust authentication, the simple and the extended query flows, and error responses.
 * Every query gets an empty result unless `respond` says otherwise.
 *
 * It never touches a real server. It can go silent, delay, answer with an error, or drop
 * a connection, so the client's timeouts can be proved without waiting on an operating
 * system's TCP retransmission.
 */

/** What the server does with one statement. */
export type FakeAction =
	| { readonly kind: "ok" }
	| { readonly kind: "silent" }
	| { readonly kind: "drop" }
	| {
			readonly kind: "error";
			readonly code: string;
			readonly severity?: string;
			/** Extra ErrorResponse fields (message, detail, hint, ...), as a real server sends. */
			readonly fields?: ErrorFields;
			/**
			 * A FATAL error whose socket end the client has not read yet: no ReadyForQuery and
			 * no close, the deterministic form of a FATAL read before the FIN.
			 */
			readonly keepOpen?: boolean;
	  }
	| { readonly kind: "delay"; readonly ms: number; readonly then: FakeAction };

export const OK: FakeAction = { kind: "ok" };
export const SILENT: FakeAction = { kind: "silent" };
export const DROP: FakeAction = { kind: "drop" };
/** ErrorResponse fields beyond the code and severity, by their protocol meaning. */
export interface ErrorFields {
	readonly message?: string;
	readonly detail?: string;
	readonly hint?: string;
	readonly where?: string;
	readonly internalQuery?: string;
	readonly schema?: string;
	readonly table?: string;
	readonly column?: string;
	readonly dataType?: string;
	readonly constraint?: string;
	readonly routine?: string;
}

const FIELD_LETTERS: Readonly<Record<keyof ErrorFields, string>> = {
	message: "M",
	detail: "D",
	hint: "H",
	where: "W",
	internalQuery: "q",
	schema: "s",
	table: "t",
	column: "c",
	dataType: "d",
	constraint: "n",
	routine: "R",
};

export const errorAction = (
	code: string,
	severity = "ERROR",
	fields?: ErrorFields,
): FakeAction => ({
	kind: "error",
	code,
	severity,
	...(fields !== undefined ? { fields } : {}),
});
/** A FATAL error read before the socket's end (the end never comes while the test runs). */
export const fatalKeepOpen = (code: string): FakeAction => ({
	kind: "error",
	code,
	severity: "FATAL",
	keepOpen: true,
});
export const delay = (ms: number, then: FakeAction = OK): FakeAction => ({
	kind: "delay",
	ms,
	then,
});

/** How a new connection's start-up is handled. */
export type FakeStartup =
	| "ok"
	/** Accept the TCP connection, then never answer. */
	| "silent"
	/** Refuse TLS ('N') to an SSLRequest, then continue in plain text. */
	| "no_tls"
	/** Close the TCP connection as soon as it is accepted (a FIN, nothing sent). */
	| "close_on_accept"
	/** Reset the TCP connection as soon as it is accepted. */
	| "reset_on_accept"
	/** Read the start-up message, then close without answering. */
	| "close_after_startup"
	/** Answer the start-up with a FATAL error carrying this SQLSTATE (and fields), then close. */
	| { readonly fatal: string; readonly fields?: ErrorFields };

export interface FakeConnection {
	readonly id: number;
	/** Start-up parameters the client sent (user, database, statement_timeout, ...). */
	readonly params: Readonly<Record<string, string>>;
	/** Every statement received, in order (simple and extended). */
	readonly statements: string[];
	/** Every parameter value received in Bind messages, as text. */
	readonly boundValues: string[];
	closed: boolean;
	/** Ends the TCP connection from the server side. */
	drop(): void;
	/** Sends an unsolicited FATAL error (as a terminating backend does), then closes. */
	fatal(code: string): void;
}

export interface FakePgServer {
	readonly port: number;
	readonly connections: FakeConnection[];
	/** A postgres:// URL to this server, with the given password in it. */
	url(password?: string): string;
	/** Decides each statement's fate; replaceable during a test. */
	respond: (statement: string, connection: FakeConnection) => FakeAction;
	startup: FakeStartup;
	close(): Promise<void>;
}

const SSL_REQUEST = 80877103;
const GSS_REQUEST = 80877104;
const CANCEL_REQUEST = 80877102;

function message(type: string, payload: Buffer = Buffer.alloc(0)): Buffer {
	const header = Buffer.alloc(5);
	header.write(type, 0, "latin1");
	header.writeInt32BE(payload.length + 4, 1);
	return Buffer.concat([header, payload]);
}

function cstring(text: string): Buffer {
	return Buffer.from(`${text}\0`, "utf8");
}

function int32(value: number): Buffer {
	const b = Buffer.alloc(4);
	b.writeInt32BE(value, 0);
	return b;
}

function errorResponse(
	code: string,
	severity: string,
	fields: ErrorFields = {},
): Buffer {
	const extra: Buffer[] = [];
	for (const [name, letter] of Object.entries(FIELD_LETTERS)) {
		if (name === "message") continue;
		const value = fields[name as keyof ErrorFields];
		if (value !== undefined) extra.push(Buffer.from(letter), cstring(value));
	}
	return message(
		"E",
		Buffer.concat([
			Buffer.from("S"),
			cstring(severity),
			Buffer.from("V"),
			cstring(severity),
			Buffer.from("C"),
			cstring(code),
			Buffer.from("M"),
			cstring(fields.message ?? `fake server error ${code}`),
			...extra,
			Buffer.from([0]),
		]),
	);
}

const readyForQuery = (status: "I" | "T" | "E") =>
	message("Z", Buffer.from(status, "latin1"));

export async function startFakePgServer(
	options: {
		respond?: (statement: string, c: FakeConnection) => FakeAction;
		startup?: FakeStartup;
		/**
		 * A peer that ignores the client's goodbye: the Terminate message is not answered
		 * and the client's FIN does not close the server's side (a half-open peer).
		 */
		ignoreTerminate?: boolean;
	} = {},
): Promise<FakePgServer> {
	const sockets = new Set<Socket>();
	const connections: FakeConnection[] = [];
	let nextId = 1;
	const ignoreTerminate = options.ignoreTerminate === true;
	const server: Server = createServer(
		{ allowHalfOpen: ignoreTerminate },
		(socket) => {
			sockets.add(socket);
			socket.on("close", () => sockets.delete(socket));
			socket.on("error", () => undefined);
			if (fake.startup === "close_on_accept") {
				socket.end();
				return;
			}
			if (fake.startup === "reset_on_accept") {
				socket.resetAndDestroy();
				return;
			}
			handle(socket);
		},
	);

	const fake: FakePgServer = {
		port: 0,
		connections,
		url: (password = "pw") =>
			`postgres://fakeuser:${encodeURIComponent(password)}@127.0.0.1:${fake.port}/fakedb`,
		respond: options.respond ?? (() => OK),
		startup: options.startup ?? "ok",
		close: () =>
			new Promise<void>((resolve) => {
				for (const s of sockets) s.destroy();
				server.close(() => resolve());
			}),
	};

	function handle(socket: Socket): void {
		let buffer = Buffer.alloc(0);
		let started = false;
		let txStatus: "I" | "T" | "E" = "I";
		let silent = false;
		let pendingExtended: string | undefined;
		const params: Record<string, string> = {};
		const connection: FakeConnection = {
			id: nextId++,
			params,
			statements: [],
			boundValues: [],
			closed: false,
			drop: () => {
				connection.closed = true;
				socket.destroy();
			},
			fatal: (code) => {
				connection.closed = true;
				socket.end(errorResponse(code, "FATAL"));
			},
		};
		socket.on("close", () => {
			connection.closed = true;
		});

		const write = (chunk: Buffer) => {
			if (!socket.destroyed && !silent) socket.write(chunk);
		};

		const track = (statement: string) => {
			const s = statement.trim().toLowerCase();
			if (s.startsWith("begin")) txStatus = "T";
			else if (s.startsWith("commit") || s.startsWith("rollback"))
				txStatus = "I";
		};

		/** Runs an action; `reply` sends the success messages for this statement. */
		const act = (
			action: FakeAction,
			statement: string,
			reply: () => void,
			fail: (
				code: string,
				severity: string,
				fields?: ErrorFields,
				keepOpen?: boolean,
			) => void,
		) => {
			switch (action.kind) {
				case "ok":
					track(statement);
					reply();
					return;
				case "silent":
					silent = true;
					return;
				case "drop":
					connection.drop();
					return;
				case "error":
					fail(
						action.code,
						action.severity ?? "ERROR",
						action.fields,
						action.keepOpen,
					);
					return;
				case "delay": {
					const timer = setTimeout(
						() => act(action.then, statement, reply, fail),
						action.ms,
					);
					socket.once("close", () => clearTimeout(timer));
					return;
				}
			}
		};

		const onStartup = (body: Buffer) => {
			const code = body.readInt32BE(0);
			if (code === SSL_REQUEST || code === GSS_REQUEST) {
				socket.write("N");
				return;
			}
			if (code === CANCEL_REQUEST) {
				socket.end();
				return;
			}
			const fields = body.subarray(4).toString("utf8").split("\0");
			for (let i = 0; i + 1 < fields.length; i += 2) {
				const key = fields[i];
				if (key === undefined || key === "") break;
				params[key] = fields[i + 1] ?? "";
			}
			started = true;
			connections.push(connection);
			const startup = fake.startup;
			if (startup === "silent") {
				silent = true;
				return;
			}
			if (startup === "close_after_startup") {
				socket.end();
				return;
			}
			if (typeof startup === "object") {
				socket.end(errorResponse(startup.fatal, "FATAL", startup.fields));
				return;
			}
			write(message("R", int32(0)));
			write(message("K", Buffer.concat([int32(connection.id), int32(42)])));
			write(readyForQuery("I"));
		};

		const onMessage = (type: string, body: Buffer) => {
			if (silent) return;
			switch (type) {
				case "Q": {
					const statement = body.toString("utf8").replace(/\0$/, "");
					connection.statements.push(statement);
					act(
						fake.respond(statement, connection),
						statement,
						() => {
							write(message("C", cstring("SELECT 0")));
							write(readyForQuery(txStatus));
						},
						(code, severity, fields, keepOpen) => {
							write(errorResponse(code, severity, fields));
							if (severity === "FATAL") {
								if (!keepOpen) socket.end();
							} else {
								if (txStatus === "T") txStatus = "E";
								write(readyForQuery(txStatus));
							}
						},
					);
					return;
				}
				case "P": {
					const nameEnd = body.indexOf(0);
					const textEnd = body.indexOf(0, nameEnd + 1);
					pendingExtended = body
						.subarray(nameEnd + 1, textEnd)
						.toString("utf8");
					return;
				}
				case "B": {
					// portal\0 statement\0 int16 nformats [int16]* int16 nparams [int32 len, bytes]*
					let at = body.indexOf(0) + 1;
					at = body.indexOf(0, at) + 1;
					const formats = body.readInt16BE(at);
					at += 2 + formats * 2;
					const count = body.readInt16BE(at);
					at += 2;
					for (let i = 0; i < count; i++) {
						const length = body.readInt32BE(at);
						at += 4;
						if (length >= 0) {
							connection.boundValues.push(
								body.subarray(at, at + length).toString("utf8"),
							);
							at += length;
						}
					}
					return;
				}
				case "D":
				case "E":
				case "H":
				case "C":
					return;
				case "S": {
					const statement = pendingExtended ?? "";
					pendingExtended = undefined;
					connection.statements.push(statement);
					act(
						fake.respond(statement, connection),
						statement,
						() => {
							write(message("1"));
							write(message("2"));
							write(message("n"));
							write(message("C", cstring("SELECT 0")));
							write(readyForQuery(txStatus));
						},
						(code, severity, fields, keepOpen) => {
							write(errorResponse(code, severity, fields));
							if (severity === "FATAL") {
								if (!keepOpen) socket.end();
							} else {
								if (txStatus === "T") txStatus = "E";
								write(readyForQuery(txStatus));
							}
						},
					);
					return;
				}
				case "X":
					if (!ignoreTerminate) socket.end();
					return;
			}
		};

		socket.on("data", (chunk: Buffer) => {
			buffer = Buffer.concat([buffer, chunk]);
			for (;;) {
				if (!started) {
					if (buffer.length < 4) return;
					const length = buffer.readInt32BE(0);
					if (buffer.length < length) return;
					const body = buffer.subarray(4, length);
					buffer = buffer.subarray(length);
					onStartup(body);
					continue;
				}
				if (buffer.length < 5) return;
				const type = String.fromCharCode(buffer[0] ?? 0);
				const length = buffer.readInt32BE(1);
				if (buffer.length < length + 1) return;
				const body = buffer.subarray(5, length + 1);
				buffer = buffer.subarray(length + 1);
				onMessage(type, body);
			}
		});
	}

	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (address === null || typeof address === "string")
		throw new Error("fake server: no port");
	(fake as { port: number }).port = address.port;
	return fake;
}
