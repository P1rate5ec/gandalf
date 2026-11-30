// F-01, Task 4: the note is built on read. It writes no table, calls no model, and reaches nothing
// of the owner's agent. Read from the code it imports.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { describe, expect, test } from "vitest";
import { writersOf } from "../../support/table_writers.js";

const OWN = [
	"src/services/call_note.ts",
	"src/services/call_note_records.ts",
	"src/domain/call_note/records.ts",
	"src/domain/call_note/strip.ts",
	"src/domain/call_note/details.ts",
	"src/domain/call_note/note.ts",
];
/**
 * The plan has the note reuse `rejectedByCaller` (settle_details.ts) and `PHONE_NOT_KEPT`
 * (number_not_kept.ts). Both modules also hold code that writes, which this check counts whole; so
 * they are left out here, and what may be taken from them is named below.
 */
const REUSED: Readonly<Record<string, readonly string[]>> = {
	"src/services/settle_details.ts": ["rejectedByCaller", "resultOf", "DETAILS"],
	"src/services/number_not_kept.ts": ["PHONE_NOT_KEPT"],
};

/** Every module the file imports, at any depth, types left out. */
function closure(entry: string, without: readonly string[]): Set<string> {
	const seen = new Set<string>();
	const waiting = [entry];
	for (let file = waiting.pop(); file !== undefined; file = waiting.pop()) {
		if (seen.has(file) || without.includes(file)) continue;
		seen.add(file);
		const source = readFileSync(file, "utf8").replace(
			/import type [^;]*;/g,
			"",
		);
		for (const [, path] of source.matchAll(
			/(?:from|import)\s*\(?"(\.[^"]+)\.js"/g,
		)) {
			const next = normalize(join(dirname(file), `${path}.ts`));
			if (existsSync(next)) waiting.push(next);
		}
	}
	return seen;
}

test("the files are there", () => {
	for (const file of OWN) expect(existsSync(file), file).toBe(true);
});

test("the reader writes no table", () => {
	expect([
		...writersOf("src/services/call_note.ts", Object.keys(REUSED)),
	]).toEqual([]);
});

test("of the two modules that also write, only the pure parts are taken", () => {
	for (const file of OWN) {
		const source = readFileSync(file, "utf8");
		for (const [module, allowed] of Object.entries(REUSED)) {
			const base = module.split("/").at(-1)?.replace(".ts", ".js");
			for (const [, names] of source.matchAll(
				new RegExp(
					`(?:import|export)\\s*(?:type\\s*)?\\{([^}]*)\\}\\s*from\\s*"[^"]*/${base}"`,
					"g",
				),
			))
				for (const name of (names ?? "").split(",").map((n) => n.trim()))
					if (name !== "") expect(allowed, `${file} ${name}`).toContain(name);
			expect(source).not.toMatch(
				new RegExp(`import\\s*(?:\\*|\\()[^;]*/${base}"`),
			);
		}
		expect(source, file).not.toMatch(
			/\.(?:insert|update|delete)\(|\b(?:insert into|delete from|for update|pg_advisory)/i,
		);
	}
});

describe("what it can reach", () => {
	test("no owner's agent, no vendor, no model", () => {
		const reached = [
			...closure("src/services/call_note.ts", Object.keys(REUSED)),
		];
		expect(reached.length).toBeGreaterThan(OWN.length);
		expect(
			reached.filter(
				(f) =>
					/^src\/(?:services\/owner\/|owner\/|receptionist\/|tools\/|http\/|adapters\/)|\/llm\//.test(
						f,
					) && !/\/port\.ts$/.test(f),
			),
		).toEqual([]);
		expect(reached.filter((f) => /llm/.test(f))).toEqual([]);
	});

	// Catches: a clock read in the pure half, so that the same records give another note.
	test("the domain's part has no clock, no database and no randomness", () => {
		for (const file of OWN.filter((f) => f.startsWith("src/domain/")))
			expect(readFileSync(file, "utf8"), file).not.toMatch(
				/Date\.now|new Date\(\)|Math\.random|from "[^"]*(?:services|db|adapters|node:)/,
			);
	});
});
