// OP-35 (regression pins): the callback task's need line through the import. The captured need is
// card-redacted first, then every number sequence of 7 or more digits becomes "[number removed]"
// (maskLongNumbers, OP-34); ordinary numbers (a count, a year) stay.
// KL-5 (registered by the coordinator, closed by HR-5 on 2026-11-17): twelve card digits read with
// commas between the groups were three short sequences; under HR-5 they are one, and hidden.
// Card digits are built at run time.
import { afterEach, describe, expect, test } from "vitest";
import {
	CARD_REDACTION_MARK,
	NUMBER_REMOVED_MARK,
} from "../../../src/domain/safety/index.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { createTestDeps, START, type TestDeps } from "./support.js";
import { CARD, ListingSpool } from "./w2_13r_support.js";
import { cardDigitsIn, FIRST_GROUP, ONES } from "./w2_13r2_support.js";
import { uuid } from "./w2_13r4_support.js";
import { tasksOf } from "./w2_13r5_support.js";

const PHONE = "416 555 0101";
const HALF = `${FIRST_GROUP} ${ONES}`;

let deps: TestDeps | undefined;
afterEach(async () => {
	await deps?.close();
	deps = undefined;
});

/** Imports one record whose captured need is `need`; the callback task's body. */
async function bodyFor(n: number, need: string): Promise<string> {
	const d = await createTestDeps();
	deps = d;
	const report = await replaySpool(
		new ListingSpool([
			{
				spool_id: uuid(0x6350 + n),
				recorded_at: START.toISOString(),
				call: {
					provider: "testvoice",
					provider_call_id: `pc-r6-need-${n}`,
					from_e164: null,
					to_e164: null,
				},
				captured: { need_summary: need },
				turns: [
					{ role: "caller", text: "please call me", row_id: uuid(0x6360 + n) },
				],
				reason: "database_unavailable",
			},
		]),
		d,
	);
	expect(report.failed).toEqual([]);
	const callbacks = (await tasksOf(d.db)).filter((t) => t.kind === "callback");
	expect(callbacks, "one callback task").toHaveLength(1);
	return callbacks[0]?.body ?? "";
}

const needLine = (body: string) =>
	body.split("\n").find((line) => line.startsWith("Need: "));

/** Every 7-digit window of `digits` found in the body reduced to its digits. */
function windowsIn(body: string, digits: string): string[] {
	const reduced = body.replace(/\D/g, "");
	const found: string[] = [];
	for (let i = 0; i + 7 <= digits.length; i++) {
		const window = digits.slice(i, i + 7);
		if (reduced.includes(window)) found.push(window);
	}
	return found;
}

describe("OP-35: the need line hides long numbers and keeps ordinary ones", () => {
	test("OP-35 regression pin: a phone number, a half card in groups, a count and a year: the first two hidden, the last two kept", async () => {
		const body = await bodyFor(
			1,
			`call ${PHONE} about 2 bathrooms, my card starts ${HALF}, the house was built in 1998`,
		);
		expect(needLine(body)).toBe(
			`Need: call ${NUMBER_REMOVED_MARK} about 2 bathrooms, my card starts ${NUMBER_REMOVED_MARK}, the house was built in 1998`,
		);
		expect(windowsIn(body, PHONE.replace(/\D/g, ""))).toEqual([]);
		expect(windowsIn(body, HALF.replace(/\D/g, ""))).toEqual([]);
		expect(cardDigitsIn("task", body)).toEqual([]);
	});

	test("OP-35 regression pin: a full card in the need: the card redactor runs first, its mark appears", async () => {
		const body = await bodyFor(2, `a new roof, my card is ${CARD}`);
		expect(needLine(body)).toBe(
			`Need: a new roof, my card is ${CARD_REDACTION_MARK}`,
		);
		expect(cardDigitsIn("task", body)).toEqual([]);
	});

	test("KL-5 (closed): twelve card digits read with commas between the groups are hidden in the need line (superseded by HR-5, 2026-11-17)", async () => {
		const commas = [FIRST_GROUP, ONES, ONES].join(", ");
		const body = await bodyFor(3, `my card is ${commas}`);
		expect(needLine(body)).toBe(`Need: my card is ${NUMBER_REMOVED_MARK}`);
		expect(cardDigitsIn("task", body)).toEqual([]);
	});
});
