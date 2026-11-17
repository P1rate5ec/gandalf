// Round 2 of the outage path's failing proofs (task 13c rebuilt, review OR-1 to OR-7, D-024):
// shared helpers for the files named w2_13r2_*. Test support only. Every caller value is
// synthetic; card digits are assembled at run time from parts, so no source line holds a
// card-shaped literal. Adapted from the reviewer's read-only probes (probe_util.ts).
import { sql } from "drizzle-orm";
import type { Database } from "../../../src/db/client.js";
import { DependencyUnavailableError } from "../../../src/receptionist/dependency_error.js";
import { collect, type Harness } from "../../unit/receptionist/support.js";

/** One four-digit group of the Visa test number, and its first group. */
export const ONES = "1".repeat(4);
export const FIRST_GROUP = `4${"1".repeat(3)}`;
/** Digit runs (digits only) that are any eight consecutive digits of the card. */
const CARD_DIGIT_RUNS = [`4${"1".repeat(7)}`, "1".repeat(8)];

export const speak = (h: Harness, text: string) =>
	collect(h.session.handleInput({ kind: "speech", text }));

/** Every string inside a value (objects, arrays), depth first. */
export function strings(value: unknown): string[] {
	if (typeof value === "string") return [value];
	if (Array.isArray(value)) return value.flatMap(strings);
	if (value !== null && typeof value === "object")
		return Object.values(value).flatMap(strings);
	return [];
}

/** Each string of `value` whose digits (all other characters dropped) hold 8 card digits. */
export function cardDigitsIn(where: string, value: unknown): string[] {
	const found: string[] = [];
	for (const text of strings(value)) {
		const digits = text.replace(/\D/g, "");
		if (CARD_DIGIT_RUNS.some((run) => digits.includes(run)))
			found.push(`${where}: ${text.slice(0, 160)}`);
	}
	return found;
}

/** Every string value of every row of every table that holds 8 card digits. */
export async function cardDigitsInDatabase(db: Database): Promise<string[]> {
	const tables = (await db.execute(
		sql`SELECT table_name FROM information_schema.tables WHERE table_schema='public'`,
	)) as unknown as { rows: { table_name: string }[] };
	const found: string[] = [];
	for (const { table_name } of tables.rows) {
		const res = (await db.execute(
			sql.raw(`SELECT row_to_json(t)::text AS j FROM "${table_name}" t`),
		)) as unknown as { rows: { j: string }[] };
		for (const { j } of res.rows)
			found.push(...cardDigitsIn(table_name, JSON.parse(j)));
	}
	return found;
}

/** Every string value of every row of every table that contains `needle`. */
export async function rowsHolding(
	db: Database,
	needle: string,
): Promise<string[]> {
	const tables = (await db.execute(
		sql`SELECT table_name FROM information_schema.tables WHERE table_schema='public'`,
	)) as unknown as { rows: { table_name: string }[] };
	const found: string[] = [];
	for (const { table_name } of tables.rows) {
		const res = (await db.execute(
			sql.raw(`SELECT row_to_json(t)::text AS j FROM "${table_name}" t`),
		)) as unknown as { rows: { j: string }[] };
		for (const { j } of res.rows)
			for (const text of strings(JSON.parse(j)))
				if (text.includes(needle))
					found.push(`${table_name}: ${text.slice(0, 160)}`);
	}
	return found;
}

/**
 * OP-19 (DR-2): a database whose COMMIT went through but whose reply was lost. Wraps the
 * harness's database: once armed, the next transaction that inserts into a table named in
 * `tables` runs to the end and COMMITS, then the caller's path is told the database is
 * unavailable (as a lost reply looks), and the outage stays on (`goDown`) until the test
 * brings it back. Only the session's handle is wrapped; `h.db` stays the plain handle.
 */
export class LostCommitReply {
	private armedFor: ReadonlySet<string> | undefined;
	/** Tables inserted into by the transaction whose reply was lost (empty until then). */
	fired: string[] = [];

	constructor(private readonly h: Harness) {
		const inner = h.services.db;
		const self = this;
		const wrap = (tx: object, inserted: Set<string>): object =>
			new Proxy(tx, {
				get(target, property, receiver) {
					const value = Reflect.get(target, property, receiver);
					if (property === "insert" && typeof value === "function")
						return (table: unknown) => {
							const name = tableName(table);
							if (name !== undefined) inserted.add(name);
							return value.call(target, table);
						};
					if (property === "transaction" && typeof value === "function")
						return (
							work: (tx: object) => Promise<unknown>,
							...rest: unknown[]
						) =>
							value.call(
								target,
								(inner: object) => work(wrap(inner, inserted)),
								...rest,
							);
					return typeof value === "function" ? value.bind(target) : value;
				},
			});
		const outer = new Proxy(inner, {
			get(target, property, receiver) {
				const value = Reflect.get(target, property, receiver);
				if (property === "transaction" && typeof value === "function")
					return async (
						work: (tx: object) => Promise<unknown>,
						...rest: unknown[]
					) => {
						const inserted = new Set<string>();
						const result = await value.call(
							target,
							(tx: object) => work(wrap(tx, inserted)),
							...rest,
						);
						const armed = self.armedFor;
						if (
							armed !== undefined &&
							[...inserted].some((t) => armed.has(t))
						) {
							self.armedFor = undefined;
							self.fired = [...inserted];
							self.h.outage.goDown();
							throw new DependencyUnavailableError(
								"simulated lost reply after COMMIT",
							);
						}
						return result;
					};
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
		(h.services as { db: Database }).db = outer as Database;
	}

	/** The next committed transaction that inserts into one of `tables` loses its reply. */
	arm(...tables: string[]): void {
		this.armedFor = new Set(tables);
		this.fired = [];
	}
}

function tableName(table: unknown): string | undefined {
	if (table === null || typeof table !== "object") return undefined;
	const symbols = Object.getOwnPropertySymbols(table);
	for (const symbol of symbols)
		if (String(symbol) === "Symbol(drizzle:Name)") {
			const name = (table as Record<symbol, unknown>)[symbol];
			return typeof name === "string" ? name : undefined;
		}
	return undefined;
}
