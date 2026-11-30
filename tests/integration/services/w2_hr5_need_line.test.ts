// HR-5 end to end: the callback task's need line through the import of a spool record. The
// captured need is card-redacted, then every number sequence of seven or more digits, its groups
// joined by spaces, punctuation or the word "and", becomes "[number removed]"; ordinary numbers
// stay as written. Card digits are built at run time.
import { afterEach, describe, expect, test } from "vitest";
import {
	CARD_REDACTION_MARK,
	NUMBER_REMOVED_MARK as M,
} from "../../../src/domain/safety/index.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { createTestDeps, START, type TestDeps } from "./support.js";
import { ListingSpool } from "./w2_13r_support.js";
import { cardDigitsIn, FIRST_GROUP, ONES } from "./w2_13r2_support.js";
import { uuid } from "./w2_13r4_support.js";
import { tasksOf } from "./w2_13r5_support.js";

let deps: TestDeps | undefined;
afterEach(async () => {
	await deps?.close();
	deps = undefined;
});

/** Imports one record whose captured need is `need`; the callback task's need line. */
async function needLineFor(n: number, need: string): Promise<string> {
	const d = await createTestDeps();
	deps = d;
	const report = await replaySpool(
		new ListingSpool([
			{
				spool_id: uuid(0x7350 + n),
				recorded_at: START.toISOString(),
				call: {
					provider: "testvoice",
					provider_call_id: `pc-hr5-need-${n}`,
					from_e164: null,
					to_e164: null,
				},
				captured: { need_summary: need },
				turns: [
					{ role: "caller", text: "please call me", row_id: uuid(0x7360 + n) },
				],
				reason: "database_unavailable",
			},
		]),
		d,
	);
	expect(report.failed).toEqual([]);
	const callbacks = (await tasksOf(d.db)).filter((t) => t.kind === "callback");
	expect(callbacks, "one callback task").toHaveLength(1);
	const body = callbacks[0]?.body ?? "";
	expect(cardDigitsIn("task", body), "card digits in the task").toEqual([]);
	return body.split("\n").find((line) => line.startsWith("Need: ")) ?? "";
}

/** Every 7-digit window of `digits` found in the line reduced to its digits. */
function windowsIn(line: string, digits: string): string[] {
	const reduced = line.replace(/\D/g, "");
	const found: string[] = [];
	for (let i = 0; i + 7 <= digits.length; i++) {
		const window = digits.slice(i, i + 7);
		if (reduced.includes(window)) found.push(window);
	}
	return found;
}

describe("HR-5: the need line hides long numbers whatever joins their groups", () => {
	test("HR-5e twelve card digits read with commas between the groups are hidden (KL-5 closed)", async () => {
		const commas = [FIRST_GROUP, ONES, ONES].join(", ");
		const line = await needLineFor(1, `my card is ${commas}`);
		expect(line).toBe(`Need: my card is ${M}`);
		expect(
			windowsIn(line, [FIRST_GROUP, ONES, ONES].join("")),
			"card digits",
		).toEqual([]);
	});

	test("HR-5e two phone numbers with slashes and semicolons hidden; the ordinary numbers beside them kept as written", async () => {
		const line = await needLineFor(
			2,
			"call 416/555/0101 or 647; 555; 0199 about 2 bathrooms and 3 bedrooms, 1,200 square feet, at 5:30 on 12/25, 3/4 inch pipe",
		);
		expect(line).toBe(
			`Need: call ${M} or ${M} about 2 bathrooms and 3 bedrooms, 1,200 square feet, at 5:30 on 12/25, 3/4 inch pipe`,
		);
		expect(windowsIn(line, "4165550101")).toEqual([]);
		expect(windowsIn(line, "6475550199")).toEqual([]);
	});

	test('HR-5e two numbers joined by "and" are one sequence and one mark', async () => {
		// 4165550101 and 6475550199 join into a run whose window from the first phone's first digit
		// passes Luhn, so the card redaction marks it first (D-119); the rest of the run continues
		// that window and goes with it (D-126). Either mark is one mark; no digit of either number
		// is left.
		const line = await needLineFor(
			3,
			"my numbers are 416 555 0101 and 647 555 0199, thanks",
		);
		expect([
			`Need: my numbers are ${M}, thanks`,
			`Need: my numbers are ${CARD_REDACTION_MARK}, thanks`,
		]).toContain(line);
		expect(line.replace(/\D/g, "")).toBe("");
		expect(windowsIn(line, "4165550101")).toEqual([]);
		expect(windowsIn(line, "6475550199")).toEqual([]);
	});

	test("HR-5e a number in parentheses and with colons: hidden, the text around it kept", async () => {
		const line = await needLineFor(4, "reach me (416) 555:0101 after work");
		expect(line).toBe(`Need: reach me ${M} after work`);
		expect(windowsIn(line, "4165550101")).toEqual([]);
	});

	test("HR-5e pin: ordinary numbers only: the need line is the need as given", async () => {
		const need =
			"2 bathrooms and 3 bedrooms, 1,200 square feet, at 5:30 on 12/25, 3/4 inch";
		expect(await needLineFor(5, need)).toBe(`Need: ${need}`);
	});
});
