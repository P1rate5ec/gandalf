import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { transitiveImporters } from "../support/import_graph.js";

/*
 * The follow-up engine is the owner's (invariant 1): nothing a caller reaches may import
 * it, directly or through another file. And it has one sender, the local outbox.
 */

const FOLDER = "src/services/follow_ups";
const FILES = readdirSync(FOLDER).filter((name) => name.endsWith(".ts"));
const PUBLIC_ROOTS = [
	"src/receptionist/",
	"src/tools/public/",
	"src/http/brain/",
	"src/simulator/",
];

describe("the follow-up engine is reached from owner code only", () => {
	test.each(FILES)("%s is imported by no public code", (file) => {
		const importers = [...transitiveImporters("src", `${FOLDER}/${file}`)];
		const reached = importers.filter((path) =>
			PUBLIC_ROOTS.some((root) => path.startsWith(root)),
		);
		expect(reached).toEqual([]);
	});

	test("the folder is not empty, so the check above checks something", () => {
		expect(FILES.length).toBeGreaterThan(10);
	});
});

describe("nothing leaves this machine", () => {
	const sources = FILES.map(
		(file) => [file, readFileSync(`${FOLDER}/${file}`, "utf8")] as const,
	);

	test("no file of the engine uses the network or a provider adapter", () => {
		for (const [file, text] of sources)
			expect(
				/\bfetch\(|node:https?|node:net|adapters\/messaging|adapters\/telephony/.test(
					text,
				),
				file,
			).toBe(false);
	});

	test("allowTransmit is passed once, beside the local outbox sender", () => {
		const passing = sources.filter(([, text]) => /allowTransmit:/.test(text));
		expect(passing.map(([file]) => file)).toEqual(["run.ts"]);
		const text = passing[0]?.[1] ?? "";
		expect(text.match(/allowTransmit:/g)).toHaveLength(1);
		expect(text.match(/sender: /g)).toHaveLength(1);
		expect(text).toContain("sender: localOutboxSender(");
		expect(text).not.toMatch(/sender\?*:\s*ClaimSenderPort/);
	});
});
