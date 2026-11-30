import { afterEach, describe, expect, test } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { LINES } from "../../../src/receptionist/lines.js";
import {
	type CardCall,
	cardCall,
	key,
	speak,
} from "../receptionist/card_parts_support.js";
import {
	awaitedCall,
	reply,
} from "../receptionist/confirmation_flow_support.js";
import {
	expectAwaited,
	press,
	spiedRegistry,
} from "../receptionist/keypad_flow_support.js";
import { actionRow } from "../receptionist/one_pending_support.js";
import { type Harness, played, said } from "../receptionist/support.js";

/*
 * RD-2 revision 6, rule K (r1): a keypad entry that is one key, 1 or 2 (a # or * may follow), is
 * read as the key only when (a) a card was complete before it and (b) the key completes no card.
 * Otherwise it is card entry: the card path runs and no answer is read. Rows RD-118, RD-119 and
 * RD-121 (their transcript text is in table.ts). What the caller hears is the observation: the
 * card path says the no-payment-details line; a key that is read does not.
 */

const CARD = "4111111111111111";
const SPOKEN = "my card is 4111 1111 1111 1111";

let c: CardCall | undefined;
let h: Harness | undefined;
afterEach(async () => {
	await c?.close();
	c = undefined;
	await h?.close();
	h = undefined;
});

/** A call with the model, and these inputs given first. */
async function callAfter(...inputs: ReturnType<typeof key>[]) {
	c = await cardCall({ mode: "model" });
	for (const input of inputs) await c.give(input);
	return c;
}

describe("RD-118: the key that completes a card is card entry, no answer is read", () => {
	test("RD-118: '7' x45, then 411111111111111, then '1' (keys)", async () => {
		const call = await callAfter(
			...Array.from({ length: 45 }, () => key("7")),
			key("411111111111111"),
		);
		expect(await call.give(key("1"))).toContain(LINES.no_payment_details);
	}, 60_000);

	test("guard: 411111111111111, then '1', in a short call", async () => {
		const call = await callAfter(key("411111111111111"));
		expect(await call.give(key("1"))).toContain(LINES.no_payment_details);
	});
});

describe("RD-119: a yes or no key after a complete card is read", () => {
	test.each(["2#", "1#", "2", "1", "2*"])(
		"RD-119: 'my card is 4111 1111 1111 1111' spoken, then key '%s': not card entry",
		async (digits) => {
			const call = await callAfter(speak(SPOKEN));
			expect(await call.give(key(digits))).not.toContain(
				LINES.no_payment_details,
			);
		},
	);

	test.each(["2", "1"])(
		"RD-119: the card keyed with '#', then key '%s': not card entry",
		async (digits) => {
			const call = await callAfter(key(`${CARD}#`));
			expect(await call.give(key(digits))).not.toContain(
				LINES.no_payment_details,
			);
		},
	);

	/*
	 * The point of reading it: the answer decides what waits. The card path leaves the read-back
	 * unawaited, so the caller speaks, hears it again, and then keys the answer.
	 */
	test.each([
		["2#", "declined"],
		["1", "confirmed"],
	])(
		"RD-119: a keyed card, the read-back heard again, then '%s': it is %s",
		async (digits, status) => {
			const { registry } = spiedRegistry();
			const call = await awaitedCall(
				[{ events: say("Okay.") }, { events: say("Anything else?") }],
				{ registry },
			);
			h = call.h;
			await expectAwaited(h, call.actionId);
			expect(said(await press(h, `${CARD}#`))).toEqual([
				LINES.no_payment_details,
			]);
			await played(h, await reply(h, "Sounds good."));
			await expectAwaited(h, call.actionId);
			expect(said(await press(h, digits))).not.toContain(
				LINES.no_payment_details,
			);
			expect((await actionRow(h, call.actionId)).status).toBe(status);
		},
	);

	/* What is not one lone 1 or 2 stays card entry. */
	test.each(["3", "12", "21#"])(
		"guard: after a card, '%s' is not read as an answer",
		async (digits) => {
			const call = await callAfter(key(`${CARD}#`));
			expect(await call.give(key(digits))).toContain(LINES.no_payment_details);
		},
	);
});

/*
 * RD-121 / FL-180: a second card keyed one digit per entry, its first key 1 (UATP) or 2 (MC
 * 2-series), is read as an answer. The digit is never stored. The row's rate (98.8% over 36
 * cells) needs the rule's decision from the screen, which has no interface yet.
 */
describe("RD-121: a second card's first key is read as an answer (FL-180)", () => {
	test.each([
		["UATP", "1"],
		["MC 2-series", "2"],
	])(
		"RD-121: a first card keyed with '#', then the %s card's first key '%s'",
		async (_brand, digits) => {
			const call = await callAfter(key(`${CARD}#`));
			expect(await call.give(key(digits))).not.toContain(
				LINES.no_payment_details,
			);
		},
	);

	test.todo(
		"RD-121 rate: 98.8% overall, 88.0 to 100.0 by cell, ±2.0 (seed 11, 2,000 a cell, six brands, keyed whole or spoken): needs rule K's decision from CardScreen",
	);
});
