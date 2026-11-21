// pnpm preflight, review DR2-13: the question ids the facts line cites are tied to the register
// (docs/decisions/open_questions.md). The register has no machine-readable mark for "gates a
// real call", so this checks existence and status only: every cited id is a row there, a
// gating one is still `open`, and one covered by a safe default is still `default`. When a
// question is answered this test fails, and the list in checks_business.ts is revisited.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
	GATING_QUESTION_IDS,
	SAFE_DEFAULT_QUESTION_IDS,
} from "../../../../src/services/preflight/checks_business.js";

const REGISTER = new URL(
	"../../../../docs/decisions/open_questions.md",
	import.meta.url,
);

/** id -> the row's last cell (its status, perhaps with a note after it). */
function statuses(): Map<string, string> {
	const out = new Map<string, string>();
	for (const line of readFileSync(REGISTER, "utf8").split("\n")) {
		const cells = line.split("|").map((cell) => cell.trim());
		const id = cells[1];
		if (id !== undefined && /^Q-\d{2}$/.test(id))
			out.set(id, cells.at(-2) ?? "");
	}
	return out;
}

describe("the questions the facts line cites", () => {
	const register = statuses();
	test("the register was read", () => {
		expect(register.size).toBeGreaterThan(20);
	});
	test("the cited ids are these", () => {
		expect(GATING_QUESTION_IDS).toEqual(["Q-01", "Q-04", "Q-12"]);
		expect(SAFE_DEFAULT_QUESTION_IDS).toEqual(["Q-02", "Q-03", "Q-06", "Q-08"]);
	});
	test.each(GATING_QUESTION_IDS)("%s exists and is still open", (id) => {
		expect(register.get(id)).toBe("open");
	});
	test.each(SAFE_DEFAULT_QUESTION_IDS)(
		"%s exists and still runs on its default",
		(id) => {
			expect(register.get(id)).toBe("default");
		},
	);
});
