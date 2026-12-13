import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { transitiveImporters } from "../support/import_graph.js";

/*
 * The connections (D-157) are the owner's: no public code reaches the vault, the OAuth flow, the
 * Gmail, Calendar or QuickBooks adapters or the connections' services through any chain of imports
 * (invariant 1). Booking (public) reads only the connection_busy table, never this code. No file of
 * it logs, and the Gmail adapter has no way to send.
 */

const FOLDERS = [
	"src/adapters/oauth",
	"src/adapters/google_gmail",
	"src/adapters/google_calendar",
	"src/adapters/quickbooks",
	"src/services/connections",
];
const FILES = [
	...FOLDERS.flatMap((folder) =>
		readdirSync(folder)
			.filter((name) => name.endsWith(".ts"))
			.map((name) => `${folder}/${name}`),
	),
	"src/cli/connections_kit.ts",
	"src/cli/connect.ts",
];
const PUBLIC =
	/^src\/(receptionist|tools\/public|http\/(brain|site|phone|carrier)|simulator|voice_loop|evals)\//;

describe("the connections are reached from owner code only", () => {
	test("no public code imports them through any chain", () => {
		for (const file of FILES) {
			const reached = [...transitiveImporters("src", file)].filter((path) =>
				PUBLIC.test(path),
			);
			expect(reached, file).toEqual([]);
		}
		expect(FILES.length).toBeGreaterThan(15);
	}, 240_000);

	test("no file of them logs, prints a token, or sends mail", () => {
		for (const file of FILES) {
			const text = readFileSync(file, "utf8");
			expect(/console\.|\.log\(/.test(text), file).toBe(false);
			expect(/messages\/send|gmail\.send|\/send\b/.test(text), file).toBe(
				false,
			);
		}
	});
});
