import pg from "pg";
import { boundedClientClass, isLostConnection } from "./bounded_client.js";
import type { ClientState } from "./client_state.js";
import {
	DatabaseClosedError,
	DatabaseUnavailableError,
	DatabaseUsageError,
} from "./errors.js";

/**
 * CORE-9 / SEC-1, D-031: the node-postgres pool of one handle. It bounds the wait for a
 * connection, refuses use after close with DatabaseClosedError (DB-6), and routes `query`
 * through a checked-out bounded client (bounded_client.ts).
 *
 * Every connection starts with `statement_timeout` (the per-turn value, or the maintenance
 * value under the batch profile), `lock_timeout` (DR-6) and
 * `idle_in_transaction_session_timeout` in its start-up packet (DB-2, DB-4).
 */

type Callback = (error: Error | null | undefined, result?: unknown) => void;

/**
 * Wraps this checkout's `release` (pg-pool gives each checkout its own) so that a connection
 * the client marked lost is released with `true`: node-postgres's documented way to have the
 * pool disconnect and remove a client instead of keeping it, whatever the caller passed.
 * pg-pool then frees the slot and serves the next waiter on a new connection.
 */
function destroyIfLost(client: pg.PoolClient): void {
	const release = client.release.bind(client);
	client.release = (destroy?: Error | boolean) =>
		release(destroy || isLostConnection(client) || undefined);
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
				statement_timeout: state.sessionStatementTimeoutMs,
				lock_timeout: state.limits.lockTimeoutMs,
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
						destroyIfLost(client);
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
					// A dead connection is destroyed, not pooled (destroyIfLost).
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
