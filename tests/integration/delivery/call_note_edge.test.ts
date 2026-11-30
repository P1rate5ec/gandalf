// F-01 edge: card digits that still reach the owner's text. Published test numbers only.
import { afterEach, expect, test } from "vitest";
import { productRequests, products } from "../../../src/db/schema.js";
import { mayBeCard } from "../../../src/domain/call_note/strip.js";
import type { DeliverySettings } from "../../../src/services/delivery/settings.js";
import {
	type Over,
	saved,
	sentText,
} from "../../unit/call_note/records_support.js";
import { ended, NAME, NOTES } from "./call_note_support.js";
import { createDelivery } from "./support.js";

/** Amex, 15 digits. Visa, 16 and 13. The extension completes 4242…4242 (S-1's own example). */
const AMEX = "378282246310005";
const VISA = "4111111111111111";
const VISA_13 = "4222222222222";
const EXT = "+14242424242 ext 424242";
/** 4111…1111 said as words, in pieces of at most six so a run of seven never sits together. */
const SPOKEN = [
	"four one one one one one",
	"one one one one one one",
	"one one one one",
] as const;
const SPOKEN_NAME = `${SPOKEN[0]} x ${SPOKEN[1]} x ${SPOKEN[2]}`;
/** The same card, in numerals that are not decimal digits. */
const CJK = "四一一一一一一一一一一一一一一";

let d: Awaited<ReturnType<typeof createDelivery>>;
afterEach(() => d?.close());
const open = async (over: Partial<DeliverySettings> = {}) => {
	d = await createDelivery({ ...NOTES, ...over });
	return d;
};

async function texted(): Promise<string> {
	await d.pass();
	expect(d.sender.sent).toHaveLength(1);
	return d.sender.sent[0]?.body ?? "";
}

test.each([`+${AMEX}`, `+${VISA_13}`])(
	"a caller ID that is a card never reaches the phone: %s",
	async (fromE164) => {
		await open();
		await ended(d.w, { fromE164 }, { full_name: NAME });
		const over: Over = {
			call: { from_e164: fromE164 },
			details: [saved({ name: NAME })],
		};
		const body = await texted();
		expect(mayBeCard(body), sentText(over)).toBe(false);
		expect(body).not.toContain(fromE164.slice(1));
	},
);

test.each([`+${VISA}`, `+${AMEX}`, "3782 822463 10005", EXT])(
	"a card saved as the caller ID is not texted back: %s",
	async (card) => {
		await open();
		await ended(
			d.w,
			{ fromE164: card },
			{ full_name: NAME, phone_e164: card, phone_raw: card },
		);
		const over: Over = {
			call: { from_e164: card },
			details: [saved({ name: NAME, phone: card })],
		};
		const body = await texted();
		expect(mayBeCard(body), sentText(over)).toBe(false);
		expect(body).not.toContain("Call back");
	},
);

test("a card written in Chinese numerals never reaches the phone", async () => {
	await open();
	await ended(d.w, { fromE164: null }, { full_name: CJK });
	const over: Over = {
		call: { from_e164: null },
		details: [saved({ name: CJK })],
	};
	const body = await texted();
	expect(body, sentText(over)).not.toContain(CJK);
});

test("a card said as words across product names never reaches the phone", async () => {
	await open();
	const callId = await ended(d.w, { fromE164: null }, { full_name: NAME });
	let at = d.w.now().getTime();
	for (const name of SPOKEN) {
		const productId = d.w.deps.ids.uuid();
		await d.deps.db.insert(products).values({
			id: productId,
			sku: `SKU-${productId}`,
			name,
		});
		await d.deps.db.insert(productRequests).values({
			id: d.w.deps.ids.uuid(),
			callId,
			productId,
			quantity: 1,
			kind: "quote",
			status: "approved",
			createdAt: new Date(at),
			updatedAt: new Date(at),
		});
		at += 1000;
	}
	const body = await texted();
	expect(
		body,
		sentText({ products: [...SPOKEN], call: { from_e164: null } }),
	).not.toContain(SPOKEN[0]);
	expect(body).not.toContain(SPOKEN[1]);
});

test("a card said as words, split so no seven sit together, never reaches the phone", async () => {
	await open();
	await ended(d.w, { fromE164: null }, { full_name: SPOKEN_NAME });
	const over: Over = {
		call: { from_e164: null },
		details: [saved({ name: SPOKEN_NAME })],
	};
	const body = await texted();
	expect(body, sentText(over)).not.toContain(SPOKEN[0]);
});
