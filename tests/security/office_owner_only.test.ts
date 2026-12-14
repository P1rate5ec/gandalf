import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { OWNER_FOLDERS } from "../../scripts/import_boundaries/rules.js";
import { transitiveImporters } from "../support/import_graph.js";

/* The back office is the owner's (invariant 1), and nothing in it can send. */

const FOLDER = "src/services/office";
const FILES = readdirSync(FOLDER).filter((name) => name.endsWith(".ts"));

describe("the back office is reached from owner code only", () => {
	test("it is an owner folder of the import-boundary check", () => {
		expect(OWNER_FOLDERS).toContain("services/office");
	});

	test("no public code imports it through any chain", () => {
		for (const file of FILES) {
			const reached = [
				...transitiveImporters("src", `${FOLDER}/${file}`),
			].filter((path) =>
				/^src\/(receptionist|tools\/public|http\/brain|simulator)\//.test(path),
			);
			expect(reached, file).toEqual([]);
		}
		expect(FILES.length).toBeGreaterThan(1);
	}, 240_000);

	test("no file of it uses the network, a provider adapter or a card field", () => {
		for (const file of FILES) {
			const text = readFileSync(`${FOLDER}/${file}`, "utf8");
			expect(
				/\bfetch\(|node:https?|node:net|adapters\/(messaging|telephony|payments)/.test(
					text,
				),
				file,
			).toBe(false);
			// The one exception is the safety helper that masks card numbers in words shown to the
			// owner (src/domain/safety, invariant 6): it removes card numbers, it is not a card field.
			const fields = text.replaceAll(/\bredactCardNumbers\b/g, "");
			expect(/card_?number|\bcvv\b|\bcvc\b/i.test(fields), file).toBe(false);
		}
	});
});
