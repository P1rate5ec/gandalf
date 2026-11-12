import type { Database } from "../db/client.js";
import { DependencyUnavailableError } from "../receptionist/dependency_error.js";

/** Query entry points of the drizzle handle. Builders are created by these, so failing them fails every query. */
const QUERY_METHODS = new Set([
	"select",
	"selectDistinct",
	"selectDistinctOn",
	"insert",
	"update",
	"delete",
	"execute",
	"transaction",
	"with",
	"$with",
	"$count",
	"query",
]);

export interface SwitchableDatabase {
	/** Use this handle wherever a Database is expected. */
	readonly db: Database;
	/** From now on every query throws a connection error (SQLSTATE 08006). */
	goDown(): void;
	goUp(): void;
	readonly isDown: boolean;
}

/**
 * Wraps a real database so a test or fixture can simulate an outage: while down,
 * every query entry point throws the way a lost connection does. Transactions that
 * already started keep their own handle.
 */
export function makeSwitchableDatabase(real: Database): SwitchableDatabase {
	let down = false;
	const db = new Proxy(real, {
		get(target, property, receiver) {
			if (down && typeof property === "string" && QUERY_METHODS.has(property)) {
				return () => {
					throw new DependencyUnavailableError(
						"simulated database outage: connection refused",
					);
				};
			}
			const value = Reflect.get(target, property, receiver);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	return {
		db,
		goDown: () => {
			down = true;
		},
		goUp: () => {
			down = false;
		},
		get isDown() {
			return down;
		},
	};
}
