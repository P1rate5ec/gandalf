import pg from "pg";
import {
	CONNECTION_LOST_SOCKET_CODES,
	cleanDriverError,
	codeOf,
	connectionState,
	redactValues,
	STATEMENT_BOUND_STATES,
} from "./classify.js";
import { type ClientState, MAINTENANCE_SESSIONS } from "./client_state.js";
import {
	DatabaseClosedError,
	DatabaseUnavailableError,
	type DatabaseUnavailableReason,
	DatabaseUsageError,
} from "./errors.js";

/** The only class node-postgres gives a server error; a cleaned copy takes its prototype. */
const PG_ERROR_CLASSES = [pg.DatabaseError] as const;

/**
 * CORE-9 / SEC-1, D-031: the node-postgres client (one per connection) of a bounded pool.
 *
 * - It keeps an `error` listener for its whole life, so a connection that dies while idle
 *   OR checked out never reaches an unhandled `error` event (DB-1, DB-3).
 * - It arms its own connect timer and, while a query is in flight, a read deadline that
 *   destroys the socket when the server goes silent (DB-2).
 * - It turns connection-level failures into DatabaseUnavailableError, and a statement the
 *   server ended by a bound (statement or lock timeout) into one that leaves health alone
 *   (DR-6); every query-level outage is logged once.
 * - Any other driver error leaves it cleaned (DR-1): its class and code, no value.
 * - `end()` destroys a socket whose peer ignores the goodbye, after CLOSE_GRACE_MS (DR-3).
 */

/** How long `end()` lets the server close its side before the socket is destroyed (DR-3). */
export const CLOSE_GRACE_MS = 1_000;

type Callback = (error: Error | null | undefined, result?: unknown) => void;

/** The node-postgres internals the bounded client reads (not in the public typings). */
interface PgInternals {
	readonly connection: {
		readonly stream: { destroy(): void };
	} & NodeJS.EventEmitter;
	readonly _ending: boolean;
}

/**
 * Connections known to be gone (a socket error, or a server code that ends the session read
 * by a statement). The pool reads it when a connection is released, so a dead connection is
 * destroyed instead of pooled even when the caller releases it without an error (drizzle's
 * transaction does): node-postgres alone still counts such a connection queryable when the
 * server's FATAL error reached an active statement before the socket's end.
 */
const LOST_CONNECTIONS = new WeakSet<object>();

/** True once this connection has been marked lost (see LOST_CONNECTIONS). */
export function isLostConnection(client: object): boolean {
	return LOST_CONNECTIONS.has(client);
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
				this.#markLost(codeOf(error));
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
					const reason =
						typed instanceof DatabaseUnavailableError
							? typed.reason
							: "connect_failed";
					state.failed(reason);
					state.report("database_connect_failed", reason, error);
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
					: cleanDriverError(error, PG_ERROR_CLASSES);
			if (code !== undefined && CONNECTION_LOST_SOCKET_CODES.has(code))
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
			if (this.#lost) {
				redactValues(values);
				throw new DatabaseUnavailableError(
					this.#fired ?? "connection_lost",
					this.#lostCode,
				);
			}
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
				// DR-1 (b): before drizzle builds its wrapper from this same array.
				redactValues(values);
				redactValues((config as { values?: unknown } | null)?.values);
				throw this.#classifyQuery(error);
			} finally {
				clearTimeout(timer);
			}
		}

		#classifyQuery(error: unknown): unknown {
			if (this.#fired !== undefined) {
				state.failed(this.#fired);
				return this.#outage(this.#fired, codeOf(error), error);
			}
			const code = codeOf(error);
			if (error instanceof pg.DatabaseError) {
				const bound =
					code === undefined ? undefined : STATEMENT_BOUND_STATES.get(code);
				// DR-6: the server answered; the connection and the database are fine.
				if (bound !== undefined) return this.#outage(bound, code, error);
				if (code !== undefined && connectionState(code)) {
					this.#markLost(code);
					state.failed("connection_lost");
					return this.#outage("connection_lost", code, error);
				}
				return cleanDriverError(error, PG_ERROR_CLASSES);
			}
			if (
				this.#lost ||
				(code !== undefined && CONNECTION_LOST_SOCKET_CODES.has(code))
			) {
				this.#markLost(code);
				state.failed("connection_lost");
				return this.#outage("connection_lost", this.#lostCode, error);
			}
			if ((this as unknown as PgInternals)._ending && state.closed)
				return new DatabaseClosedError();
			return error;
		}

		/**
		 * The connection is gone; every later statement on it (drizzle's ROLLBACK, which then
		 * replaces the original error) reports the code that ended it, 57P01 for example, and
		 * the pool destroys it on release (LOST_CONNECTIONS).
		 */
		#markLost(code: string | undefined): void {
			if (this.#lost) return;
			this.#lost = true;
			this.#lostCode = code;
			LOST_CONNECTIONS.add(this);
		}

		/** DR-6: one log line per query-level outage (reason, the error's class, the driver's code). */
		#outage(
			reason: DatabaseUnavailableReason,
			sourceCode: string | undefined,
			error: unknown,
		): DatabaseUnavailableError {
			state.report("database_query_unavailable", reason, error, sourceCode);
			return new DatabaseUnavailableError(reason, sourceCode);
		}

		override end(): Promise<void>;
		override end(callback: (err: Error) => void): void;
		override end(callback?: unknown): Promise<void> | undefined {
			const internals = this as unknown as PgInternals;
			if (!this.#socketClosed) {
				// DR-3: a peer that ignores Terminate and the FIN would hold the socket (and the
				// process) open for ever. The timer itself holds nothing open.
				const timer = setTimeout(
					() => internals.connection.stream.destroy(),
					CLOSE_GRACE_MS,
				);
				timer.unref();
				internals.connection.once("end", () => clearTimeout(timer));
			}
			if (typeof callback === "function") {
				super.end(callback as (err: Error) => void);
				return undefined;
			}
			return super.end();
		}
	};
}
