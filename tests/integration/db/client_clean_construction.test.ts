import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { inspect, types } from "node:util";
import { messages, TransactionAbortedError } from "@electric-sql/pglite";
import pg from "pg";
import { describe, expect, test } from "vitest";
import { cleanDriverError } from "../../../src/db/classify.js";
import { printableClass } from "../../../src/db/errors.js";
import { placesCarrying } from "../../support/leak_scan.js";

/**
 * Follow-up to the database edge (D-031): the import-boundary check refuses, inside the
 * public call path, any use of `constructor` other than a class's own declaration and the
 * exact read `.constructor.name`, because calling a value's constructor runs code no import
 * graph can see.
 * - The cleaned driver error is built without calling, or even reading, the original
 *   error's constructor: only the driver's own classes, named by the client, are used, and
 *   only when the error's prototype is exactly one of theirs. It is still a native error of
 *   the same class, with the fixed message, the five safe fields and no value.
 * - An error whose prototype is anything else (one that could carry leaking getters) comes
 *   out as a plain Error.
 * - printableClass reads `.constructor.name` behind a guard, with the same answers as before.
 */

const PLANT = "+15550001111";
const ROOT = join(import.meta.dirname, "../../..");
const PG_CLASSES = [pg.DatabaseError] as const;
const PGLITE_CLASSES = [
	messages.DatabaseError,
	TransactionAbortedError,
] as const;

/** A driver error shaped like the server's, carrying the planted value everywhere it can. */
function plantedFields(target: Record<string, unknown>): void {
	Object.assign(target, {
		code: "23505",
		severity: "ERROR",
		constraint: "c_phone_key",
		table: "c",
		column: "phone",
		detail: `Key (phone)=(${PLANT}) already exists.`,
		hint: PLANT,
		where: PLANT,
		internalQuery: PLANT,
		query: `insert ... ${PLANT}`,
		params: [PLANT],
	});
}

function expectClean(
	clean: Error,
	expectedClass: abstract new (...args: never[]) => Error,
) {
	expect(clean).toBeInstanceOf(expectedClass);
	expect(types.isNativeError(clean)).toBe(true);
	expect(clean.message).toBe("database error 23505");
	expect(clean.name).toBe("DatabaseError");
	const fields = clean as unknown as Record<string, unknown>;
	expect(fields.code).toBe("23505");
	expect(fields.severity).toBe("ERROR");
	expect(fields.constraint).toBe("c_phone_key");
	expect(fields.table).toBe("c");
	expect(fields.column).toBe("phone");
	expect(placesCarrying(clean, PLANT)).toEqual([]);
	expect(inspect(clean, { showHidden: true, depth: 8 })).not.toContain(PLANT);
	expect(JSON.stringify(clean)).not.toContain(PLANT);
}

describe("cleanDriverError builds the copy from the driver's own class, never from the error", () => {
	test("a real node-postgres error: same class, native, five fields, no value", () => {
		const raw = new pg.DatabaseError(`duplicate ${PLANT}`, 0, "error");
		plantedFields(raw as unknown as Record<string, unknown>);
		const clean = cleanDriverError(raw, PG_CLASSES);
		expectClean(clean, pg.DatabaseError);
		expect(Object.getPrototypeOf(clean)).toBe(pg.DatabaseError.prototype);
		// Idempotent.
		expectClean(cleanDriverError(clean, PG_CLASSES), pg.DatabaseError);
	});

	test("PGlite's DatabaseError and its TransactionAbortedError keep their own class", () => {
		const made: [(typeof PGLITE_CLASSES)[number], Error][] = [
			[
				messages.DatabaseError,
				new messages.DatabaseError(`duplicate ${PLANT}`, 0, "error"),
			],
			// Its constructor takes no message (before this change its class was lost).
			[TransactionAbortedError, new TransactionAbortedError()],
		];
		for (const [driverClass, raw] of made) {
			plantedFields(raw as unknown as Record<string, unknown>);
			const clean = cleanDriverError(raw, PGLITE_CLASSES);
			expectClean(clean, driverClass);
			expect(Object.getPrototypeOf(clean)).toBe(driverClass.prototype);
		}
	});

	test("the original error's constructor is never called (an own constructor property is ignored)", () => {
		let called = 0;
		const raw = new pg.DatabaseError(`duplicate ${PLANT}`, 0, "error");
		plantedFields(raw as unknown as Record<string, unknown>);
		function spy(this: unknown) {
			called++;
		}
		Object.defineProperty(raw, "constructor", { value: spy });
		const clean = cleanDriverError(raw, PG_CLASSES);
		expect(called).toBe(0);
		expectClean(clean, pg.DatabaseError);
	});

	test("an error whose prototype is not a driver class's (leaking getters) comes out a plain Error", () => {
		let reads = 0;
		class Smuggler extends Error {
			get detail() {
				reads++;
				return PLANT;
			}
			get leak() {
				reads++;
				return PLANT;
			}
		}
		const raw = new Smuggler(`duplicate ${PLANT}`);
		Object.assign(raw, {
			code: "23505",
			severity: "ERROR",
			constraint: "c_phone_key",
			table: "c",
			column: "phone",
		});
		// A subclass of a driver class is not the driver class either.
		class DriverSubclass extends pg.DatabaseError {
			get leak() {
				reads++;
				return PLANT;
			}
		}
		const sub = new DriverSubclass(`duplicate ${PLANT}`, 0, "error");
		plantedFields(sub as unknown as Record<string, unknown>);
		for (const input of [raw, sub]) {
			reads = 0;
			const clean = cleanDriverError(input, PG_CLASSES);
			expect(Object.getPrototypeOf(clean)).toBe(Error.prototype);
			expectClean(clean, Error);
			expect(reads, "the cleaned error inherits no getter").toBe(0);
		}
	});

	test("the driver prototypes the copy may take hold no accessor and nothing but their class link", () => {
		for (const driverClass of [...PG_CLASSES, ...PGLITE_CLASSES]) {
			let proto: object | null = driverClass.prototype;
			while (proto !== null && proto !== Error.prototype) {
				const descriptors = Object.getOwnPropertyDescriptors(proto);
				for (const [key, descriptor] of Object.entries(descriptors)) {
					expect(descriptor.get, `${driverClass.name}.${key}`).toBeUndefined();
					expect(descriptor.set, `${driverClass.name}.${key}`).toBeUndefined();
				}
				expect(Object.keys(descriptors)).toEqual(["constructor"]);
				expect(Object.getOwnPropertySymbols(proto)).toEqual([]);
				proto = Object.getPrototypeOf(proto);
			}
			expect(proto).toBe(Error.prototype);
		}
	});
});

describe("printableClass reads the class name behind a guard, with the same answers", () => {
	class NamedFailure extends Error {}
	const cases: [string, unknown, string][] = [
		["null", null, "Error"],
		["undefined", undefined, "Error"],
		["a number", 5, "Number"],
		["a string", "x", "String"],
		["a boolean", true, "Boolean"],
		["a bigint", 1n, "BigInt"],
		["a symbol", Symbol("s"), "Symbol"],
		["an object without a prototype", Object.create(null), "Error"],
		[
			"an object whose prototype has no class link",
			Object.create(Object.create(null)),
			"Error",
		],
		["a plain object", {}, "Object"],
		["an ordinary Error", new Error("m"), "Error"],
		["a TypeError", new TypeError("m"), "TypeError"],
		["a subclass of Error", new NamedFailure("m"), "NamedFailure"],
		[
			"node-postgres's error",
			new pg.DatabaseError("m", 0, "error"),
			"DatabaseError",
		],
	];
	for (const [label, input, expected] of cases)
		test(label, () => {
			expect(printableClass(input)).toBe(expected);
		});
});

/** Lines of code (not comments) in a file. */
function codeLines(text: string): [number, string][] {
	return text
		.split("\n")
		.map((line, i) => [i + 1, line] as [number, string])
		.filter(([, line]) => !/^\s*(\/\/|\*|\/\*)/.test(line));
}

const WORD = /constructor/g;
const DECLARATION = /^\s*constructor\s*\(/;

describe("the public call path's database files use the word only in the two allowed forms", () => {
	const files = [
		...readdirSync(join(ROOT, "src/db"))
			.filter((name) => name.endsWith(".ts"))
			.map((name) => `src/db/${name}`),
		"src/cli/run_cli.ts",
		"src/cli/server_start.ts",
		"src/cli/open_database.ts",
	];

	test("src/db/classify.ts does not name it at all", () => {
		expect(readFileSync(join(ROOT, "src/db/classify.ts"), "utf8")).not.toMatch(
			/constructor/,
		);
	});

	test("each use is a class's own declaration or the exact read `.constructor.name`", () => {
		const refused: string[] = [];
		for (const file of files)
			for (const [n, line] of codeLines(
				readFileSync(join(ROOT, file), "utf8"),
			)) {
				if (DECLARATION.test(line)) continue;
				for (const match of line.matchAll(WORD)) {
					const at = match.index ?? 0;
					const exact =
						line.slice(at - 1, at) === "." &&
						line.slice(at - 2, at - 1) !== "?" &&
						/^constructor\.name\b/.test(line.slice(at));
					if (!exact) refused.push(`${file}:${n}`);
				}
			}
		expect(refused).toEqual([]);
	});
});
