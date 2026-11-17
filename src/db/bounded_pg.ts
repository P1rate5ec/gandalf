import pg from "pg";
import type { DatabaseLimits } from "../config/env.js";
import {
	DatabaseClosedError,
	DatabaseUnavailableError,
	type DatabaseUnavailableReason,
	DatabaseUsageError,
	printableClass,
	printableCode,
} from "./errors.js";

/**
 * CORE-9 / SEC-1, D-031: a node-postgres pool whose every query is bounded and whose
 * every failure is typed. Two subclasses do the work:
 *
 * - the client (one per connection) keeps an `error` listener for its whole life, so a
 *   connection that dies while idle OR checked out never reaches an unhandled `error`
 *   event (DB-1, DB-3); arms its own connect timer and, while a query is in flight, a
 *   read deadline that destroys the socket when the server goes silent (DB-2); and turns
 *   connection-level failures into DatabaseUnavailableError;
 * - the pool bounds the wait for a connection, refuses use after close with
 *   DatabaseClosedError (DB-6), and routes `query` through a checked-out bounded client.
 *
 * Every runtime connection starts with `statement_timeout` and
 * `idle_in_transaction_session_timeout` in its start-up packet (DB-2, DB-4). The start-up
 * migration uses one dedicated session marked for maintenance (DB-8).
 */

export type DatabaseHealthReason =
	| "unverified"
	| "closed"
	| DatabaseUnavailableReason;

export type DatabaseHealth =
	| { readonly ok: true }
	| { readonly ok: false; readonly reason: DatabaseHealthReason };

/** A pino-compatible sink. Fields are the event, a reason, an error class and a plain code; never a message, a host, SQL or a parameter. */
export interface DatabaseLogger {
	warn(fields: Readonly<Record<string, string>>, message: string): void;
}

/** One JSON line on stderr: used when the caller gives no logger. */
export const STDERR_LOGGER: DatabaseLogger = {
	warn: (fields, message) => {
		process.stderr.write(
			`${JSON.stringify({ level: "warn", ...fields, msg: message })}\n`,
		);
	},
};

const HEALTHY: DatabaseHealth = Object.freeze({ ok: true });

/** The state one handle shares between its pool and its clients. */
export class ClientState {
	#closed = false;
	#health: DatabaseHealth = { ok: false, reason: "unverified" };
	readonly limits: DatabaseLimits;
	readonly logger: DatabaseLogger;
	constructor(limits: DatabaseLimits, logger: DatabaseLogger) {
		this.limits = limits;
		this.logger = logger;
	}
	get closed(): boolean {
		return this.#closed;
	}
	/** The per-turn read deadline, or the longer one of the maintenance session. */
	readDeadlineMs(maintenance: boolean): number {
		const grace = this.limits.readDeadlineMs - this.limits.statementTimeoutMs;
		return maintenance
			? this.limits.maintenanceTimeoutMs + grace
			: this.limits.readDeadlineMs;
	}
	health(): DatabaseHealth {
		return this.#closed ? { ok: false, reason: "closed" } : this.#health;
	}
	/** DB-5: only a query that actually succeeded makes the client healthy. */
	succeeded(): void {
		if (!this.#closed) this.#health = HEALTHY;
	}
	failed(reason: DatabaseUnavailableReason): void {
		if (!this.#closed) this.#health = { ok: false, reason };
	}
	close(): void {
		this.#closed = true;
	}
	report(event: string, reason: string, error?: unknown): void {
		const code = printableCode((error as { code?: unknown } | undefined)?.code);
		try {
			this.logger.warn(
				{
					event,
					reason,
					error_class: error === undefined ? "none" : printableClass(error),
					code: code ?? "none",
				},
				"database",
			);
		} catch {
			// A failing log sink must not turn a handled failure into a crash.
		}
	}
}

/** Sessions checked out for maintenance (the start-up migration): the longer read deadline. */
export const MAINTENANCE_SESSIONS = new WeakSet<object>();

const SOCKET_CODES = new Set([
	"ECONNREFUSED",
	"ECONNRESET",
	"ETIMEDOUT",
	"EPIPE",
	"ENOTFOUND",
	"EHOSTUNREACH",
	"EHOSTDOWN",
	"ENETUNREACH",
	"ENETDOWN",
	"EAI_AGAIN",
	"ECONNABORTED",
]);

/** SQLSTATEs that mean the connection or the server is gone, not that the SQL was wrong. */
function connectionState(code: string): boolean {
	return (
		/^08[0-9A-Z]{3}$/.test(code) ||
		code === "57P01" || // admin shutdown / terminated by an operator
		code === "57P02" || // crash shutdown
		code === "57P03" || // cannot connect now (starting up)
		code === "53300" || // too many connections
		code === "25P03" // idle-in-transaction timeout (DB-4): the session was ended
	);
}

const codeOf = (error: unknown): string | undefined =>
	printableCode((error as { code?: unknown } | null | undefined)?.code);

type Callback = (error: Error | null | undefined, result?: unknown) => void;

/** The node-postgres internals the bounded client reads (not in the public typings). */
interface PgInternals {
	readonly connection: {
		readonly stream: { destroy(): void };
	} & NodeJS.EventEmitter;
	readonly _ending: boolean;
}

/** The client class for one handle's pool. */
export function boundedClientClass(state: ClientState): typeof pg.Client {
	return class BoundedClient extends pg.Client {
		/** The bound that destroyed this connection, if one did. */
		#fired: DatabaseUnavailableReason | undefined;
		/** Set once the connection has failed; then every query on it fails typed. */
		#lost = false;
		#lostCode: string | undefined;
		/** The socket closed (as opposed to an error raised while it was still open). */
		#socketClosed = false;

		constructor(config?: string | pg.ClientConfig) {
			super(config);
			const internals = this as unknown as PgInternals;
			// Registered before node-postgres's own `end` listener (added at connect).
			internals.connection.once("end", () => {
				this.#socketClosed = true;
			});
			// DB-1 / DB-3: for the client's whole life, idle or checked out.
			this.on("error", (error: unknown) => {
				if (this.#lost) return;
				this.#lost = true;
				this.#lostCode = codeOf(error);
				const reason = this.#fired ?? "connection_lost";
				state.failed(reason);
				state.report("database_connection_error", reason, error);
			});
		}

		#destroy(reason: DatabaseUnavailableReason): void {
			this.#fired ??= reason;
			(this as unknown as PgInternals).connection.stream.destroy();
		}

		override connect(): Promise<pg.Client>;
		override connect(
			callback: ((err: Error) => void) | ((err: null, c: pg.Client) => void),
		): void;
		override connect(callback?: unknown): Promise<pg.Client> | undefined {
			const connecting = new Promise<pg.Client>((resolve, reject) => {
				const timer = setTimeout(
					() => this.#destroy("connect_timeout"),
					state.limits.connectTimeoutMs,
				);
				timer.unref();
				super.connect((error: Error | null) => {
					clearTimeout(timer);
					if (error === null || error === undefined) {
						resolve(this);
						return;
					}
					const typed = this.#classifyConnect(error);
					state.failed(
						typed instanceof DatabaseUnavailableError
							? typed.reason
							: "connect_failed",
					);
					state.report(
						"database_connect_failed",
						typed instanceof DatabaseUnavailableError
							? typed.reason
							: "connect_failed",
						error,
					);
					reject(typed);
				});
			});
			if (typeof callback !== "function") return connecting;
			const cb = callback as Callback;
			connecting.then(
				(client) => cb(null, client),
				(error: Error) => cb(error),
			);
			return undefined;
		}

		#classifyConnect(error: Error): Error {
			if (this.#fired !== undefined)
				return new DatabaseUnavailableError(this.#fired, codeOf(error));
			const code = codeOf(error);
			if (error instanceof pg.DatabaseError)
				return code !== undefined && connectionState(code)
					? new DatabaseUnavailableError("connect_failed", code)
					: error;
			if (code !== undefined && SOCKET_CODES.has(code))
				return new DatabaseUnavailableError("connect_failed", code);
			// The server hung up during start-up, with no error message of its own.
			if (this.#socketClosed)
				return new DatabaseUnavailableError("connect_failed", code);
			// TLS refused, a password callback failing, ...: configuration, not an outage.
			return error;
		}

		// biome-ignore lint/suspicious/noExplicitAny: the override must accept every overload of pg.Client#query
		override query(config: any, values?: any, callback?: any): any {
			let cb: unknown = callback;
			let vals: unknown = values;
			if (typeof vals === "function") {
				cb = vals;
				vals = undefined;
			}
			let cfg: unknown = config;
			if (cfg !== null && typeof cfg === "object") {
				const object = cfg as {
					submit?: unknown;
					callback?: unknown;
					query_timeout?: unknown;
				};
				if (typeof object.submit === "function")
					throw new DatabaseUsageError(
						"query objects (cursors, streams) are not supported: they cannot be bounded",
					);
				if (object.query_timeout !== undefined)
					throw new DatabaseUsageError(
						"query_timeout is not supported: the client bounds every query itself",
					);
				if (typeof object.callback === "function") {
					cb ??= object.callback;
					cfg = { ...object, callback: undefined };
				}
			}
			const running = this.#bounded(cfg, vals);
			if (typeof cb !== "function") return running;
			const done = cb as Callback;
			running.then(
				(result) => done(null, result),
				(error: Error) => done(error),
			);
			return undefined;
		}

		async #bounded(config: unknown, values: unknown): Promise<unknown> {
			if (this.#lost)
				throw new DatabaseUnavailableError(
					this.#fired ?? "connection_lost",
					this.#lostCode,
				);
			const timer = setTimeout(
				() => this.#destroy("read_deadline"),
				state.readDeadlineMs(MAINTENANCE_SESSIONS.has(this)),
			);
			timer.unref();
			try {
				const result: unknown = await (
					super.query as (c: unknown, v: unknown) => Promise<unknown>
				).call(this, config, values);
				state.succeeded();
				return result;
			} catch (error) {
				throw this.#classifyQuery(error);
			} finally {
				clearTimeout(timer);
			}
		}

		#classifyQuery(error: unknown): unknown {
			if (this.#fired !== undefined) {
				state.failed(this.#fired);
				return new DatabaseUnavailableError(this.#fired, codeOf(error));
			}
			const code = codeOf(error);
			if (error instanceof pg.DatabaseError) {
				if (code === "57014") {
					state.failed("statement_timeout");
					return new DatabaseUnavailableError("statement_timeout", code);
				}
				if (code !== undefined && connectionState(code)) {
					state.failed("connection_lost");
					return new DatabaseUnavailableError("connection_lost", code);
				}
				return error;
			}
			if (this.#lost || (code !== undefined && SOCKET_CODES.has(code))) {
				state.failed("connection_lost");
				return new DatabaseUnavailableError(
					"connection_lost",
					this.#lostCode ?? code,
				);
			}
			if ((this as unknown as PgInternals)._ending && state.closed)
				return new DatabaseClosedError();
			return error;
		}
	};
}

/** The pool for one handle. `connectionString` is kept off every enumerable field. */
export function createBoundedPool(
	connectionString: string,
	state: ClientState,
	max: number | undefined,
): pg.Pool {
	const Client = boundedClientClass(state);
	class BoundedPool extends pg.Pool {
		#ending: Promise<void> | undefined;

		constructor() {
			super({
				Client: Client as unknown as new () => pg.ClientBase,
				...(max !== undefined ? { max } : {}),
				statement_timeout: state.limits.statementTimeoutMs,
				idle_in_transaction_session_timeout:
					state.limits.idleInTransactionTimeoutMs,
				keepAlive: true,
				keepAliveInitialDelayMillis: 10_000,
			});
			// Read by each new client; hidden from inspect and JSON (DB-11).
			Object.defineProperty(this.options, "connectionString", {
				value: connectionString,
				enumerable: false,
			});
			// DB-1: an idle client's error reaches the pool; the client's own listener logs it.
			this.on("error", () => undefined);
		}

		#acquire(): Promise<pg.PoolClient> {
			if (state.closed) return Promise.reject(new DatabaseClosedError());
			return new Promise<pg.PoolClient>((resolve, reject) => {
				let timedOut = false;
				const timer = setTimeout(() => {
					timedOut = true;
					state.failed("connect_timeout");
					state.report("database_connect_failed", "connect_timeout");
					reject(new DatabaseUnavailableError("connect_timeout"));
				}, state.limits.connectTimeoutMs);
				timer.unref();
				super.connect().then(
					(client) => {
						clearTimeout(timer);
						if (timedOut) client.release();
						else resolve(client);
					},
					(error: unknown) => {
						clearTimeout(timer);
						if (timedOut) return;
						reject(
							state.closed && !(error instanceof DatabaseUnavailableError)
								? new DatabaseClosedError()
								: error,
						);
					},
				);
			});
		}

		override connect(): Promise<pg.PoolClient>;
		override connect(
			callback: (
				err: Error | undefined,
				client: pg.PoolClient | undefined,
				done: (release?: unknown) => void,
			) => void,
		): void;
		override connect(callback?: unknown): Promise<pg.PoolClient> | undefined {
			const acquired = this.#acquire();
			if (typeof callback !== "function") return acquired;
			const cb = callback as (
				err: Error | undefined,
				client: pg.PoolClient | undefined,
				done: (release?: unknown) => void,
			) => void;
			acquired.then(
				(client) =>
					cb(undefined, client, (release?: unknown) =>
						client.release(release as Error | boolean | undefined),
					),
				(error: Error) => cb(error, undefined, () => undefined),
			);
			return undefined;
		}

		// biome-ignore lint/suspicious/noExplicitAny: the override must accept every overload of pg.Pool#query
		override query(text: any, values?: any, callback?: any): any {
			let cb: unknown = callback;
			let vals: unknown = values;
			if (typeof vals === "function") {
				cb = vals;
				vals = undefined;
			}
			if (typeof text === "function")
				throw new DatabaseUsageError(
					"pool.query takes the query first and the callback last",
				);
			const running = (async () => {
				const client = await this.#acquire();
				try {
					return await (
						client.query as (t: unknown, v: unknown) => Promise<unknown>
					).call(client, text, vals);
				} finally {
					// A dead connection is not queryable, so the pool discards it.
					client.release();
				}
			})();
			if (typeof cb !== "function") return running;
			const done = cb as Callback;
			running.then(
				(result) => done(null, result),
				(error: Error) => done(error),
			);
			return undefined;
		}

		override end(): Promise<void>;
		override end(callback: () => void): void;
		override end(callback?: unknown): Promise<void> | undefined {
			state.close();
			this.#ending ??= super.end();
			if (typeof callback !== "function") return this.#ending;
			const cb = callback as () => void;
			this.#ending.then(cb, cb);
			return undefined;
		}
	}
	return new BoundedPool();
}
