import { expect, test } from "vitest";
import { DELIVERY_STATES } from "../../../../src/db/schema_carrier.js";
import { shownDeliveryWords } from "../../../../src/domain/delivery/shown_words.js";
import { internalWords } from "../../../integration/cli/preview_checks.js";
import { claimsAboutSending } from "../../../integration/http/page_claims.js";

/* FL-119: what a page says of one message, from that message's own delivery record. */

test.each([
	[undefined, "Prepared"],
	["sending", "Being sent"],
	["retry", "Waiting to be tried again"],
	["sent", "Sent"],
	["delivered", "Delivered"],
	["undelivered", "Not delivered"],
	["failed", "Could not be sent"],
	["unknown", "Not known whether it went out"],
	["blocked", "Held back"],
] as const)("%s: %s", (state, words) => {
	expect(shownDeliveryWords(state)).toBe(words);
});

test("a word of its own for every state, none of them a claim the pages may not make", () => {
	for (const state of [...DELIVERY_STATES, undefined]) {
		const words = shownDeliveryWords(state);
		expect(words).not.toBe("");
		expect(claimsAboutSending(`<p>${words}</p>`)).toEqual([]);
		expect(internalWords(`<p>${words}</p>`)).toEqual([]);
	}
	expect(
		new Set([...DELIVERY_STATES, undefined].map(shownDeliveryWords)).size,
	).toBe(DELIVERY_STATES.length + 1);
});
