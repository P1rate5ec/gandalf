// F-01 round 2, the lines the pinned D-124 tests do not cover. C-1, C-2, C-4, C-5 and C-6 are
// already red. C-3 and C-7 are named limits and are not re-pinned here.
//
// A card is 13 to 19 digits that pass Luhn. A labelled security code is 3 or 4 digits after
// "cvv" / "cvc" / "security code", including digit words. The note may show a number only when
// no such card is formed by it, and the caller's own words are counted after NFKC, in any
// decimal script, and as the words zero to nine and "oh" (D-116). Published test numbers and
// fictional 555 numbers only.
import { afterEach, expect, test } from "vitest";
import {
	appointments,
	contacts,
	leads,
	productRequests,
	products,
} from "../../../src/db/schema.js";
import { noteText } from "../../../src/domain/call_note/note.js";
import { mayBeCard } from "../../../src/domain/call_note/strip.js";
import { cardsWithin } from "../../../src/domain/safety/card_brands.js";
import { passesLuhn } from "../../../src/domain/safety/redact_card_numbers.js";
import { recordAudit } from "../../../src/services/audit.js";
import { buildCallNote } from "../../../src/services/call_note.js";
import { CONFIG, createWorld } from "../follow_ups/support.js";
import { ended, NOTES } from "./call_note_support.js";
import { createDelivery } from "./support.js";

/** Visa test number, split so no one configured service name is itself a card. */
const CODES = ["4111", "1111a", "1111b", "1111c"] as const;
const VISA = "4111111111111111";
/** "four" plus these digits is that same Visa. The digits alone are not a card. */
const SPOKEN = "four 111 1111 1111 1111";
/** Arabic-Indic digits for 4242 4242 4242 4242. */
const ARABIC = "٤٢٤٢٤٢٤٢٤٢٤٢٤٢٤٢";
const ZWSP = "\u200b";
/** Visa 4242424242424242, the groups split by a character the cleaner deletes. */
const SPLIT = ["4242", "4242", "4242", "4242"].join(ZWSP);
const EN_DASH = "\u2013";

/**
 * Three visit times in America/Toronto. Day, hour and minute, in that order, are
 * 4135640744280529, and 4135640744280 (13 digits, Visa-shaped) passes Luhn.
 */
const VISITS = [
	{ day: 4, hour: 13, minute: 56, clock: "13:56" },
	{ day: 4, hour: 7, minute: 44, clock: "07:44" },
	{ day: 28, hour: 5, minute: 29, clock: "05:29" },
] as const;
const VISIT_DIGITS = "4135640744280529";
const VISIT_CARD = "4135640744280";

const toronto = (day: number, hour: number, minute: number) =>
	new Date(Date.UTC(2030, 0, day, hour + 5, minute));

let d: Awaited<ReturnType<typeof createDelivery>>;
afterEach(() => d?.close());

async function open(services?: readonly string[]) {
	const world =
		services === undefined
			? undefined
			: await createWorld(
					{},
					{
						...CONFIG,
						website: { services: services.map((name) => ({ name })) },
					},
				);
	d = await createDelivery(NOTES, world);
	return d;
}

async function shown(callId: string) {
	const note = await buildCallNote(d.deps, callId);
	expect(note?.state, "the call has a note").toBe("note");
	if (note?.state !== "note") throw new Error("no note");
	return { page: note.lines.join(" "), text: noteText(note) ?? "" };
}

test("the fixtures are cards, so a failure below is the note keeping them", () => {
	expect(passesLuhn(VISA)).toBe(true);
	expect(cardsWithin(VISA)).toContain(VISA);
	expect(passesLuhn(VISIT_CARD)).toBe(true);
	expect(cardsWithin(VISIT_DIGITS)).toContain(VISIT_CARD);
	expect(mayBeCard(SPOKEN)).toBe(true);
	expect(mayBeCard(ARABIC)).toBe(true);
	expect(mayBeCard(SPLIT.replaceAll(ZWSP, ""))).toBe(true);
});

test("a request line of short catalogue codes is one Visa on the page and in the text", async () => {
	await open(CODES);
	const callId = await ended(d.w, { fromE164: null }, {});
	let at = d.w.now().getTime();
	await d.deps.db.insert(leads).values(
		CODES.map((jobType) => {
			at += 1000;
			return {
				id: d.w.deps.ids.uuid(),
				callId,
				kind: "construction" as const,
				jobType,
				createdAt: new Date(at),
			};
		}),
	);
	const { page, text } = await shown(callId);
	expect(page, page).toContain("Construction inquiry");
	expect(mayBeCard(page), page).toBe(false);
	expect(mayBeCard(text), text).toBe(false);
	expect(page).not.toContain("1111a");
});

test("a request line shows a card said as words and digits together", async () => {
	await open([SPOKEN]);
	const callId = await ended(d.w, { fromE164: null }, {});
	await d.deps.db.insert(leads).values({
		id: d.w.deps.ids.uuid(),
		callId,
		kind: "construction",
		jobType: SPOKEN,
	});
	const { page, text } = await shown(callId);
	expect(page, page).not.toContain("four 111");
	expect(text, text).not.toContain("four 111");
	expect(mayBeCard(page), page).toBe(false);
	expect(mayBeCard(text), text).toBe(false);
});

test("a request line shows a card written in Arabic-Indic digits", async () => {
	await open([ARABIC]);
	const callId = await ended(d.w, { fromE164: null }, {});
	await d.deps.db.insert(leads).values({
		id: d.w.deps.ids.uuid(),
		callId,
		kind: "construction",
		jobType: ARABIC,
	});
	const { page, text } = await shown(callId);
	expect(page, page).not.toContain(ARABIC);
	expect(text, text).not.toContain(ARABIC);
	expect(mayBeCard(page), page).toBe(false);
});

test("a request line joins a card that zero-width characters had split", async () => {
	await open([SPLIT]);
	const callId = await ended(d.w, { fromE164: null }, {});
	await d.deps.db.insert(leads).values({
		id: d.w.deps.ids.uuid(),
		callId,
		kind: "construction",
		jobType: SPLIT,
	});
	const { page, text } = await shown(callId);
	expect(page, page).not.toContain("4242424242424242");
	expect(text).not.toContain("4242424242424242");
	expect(mayBeCard(page), page).toBe(false);
	expect(mayBeCard(text), text).toBe(false);
});

test("booking times on the note form a 13-digit card", async () => {
	await open();
	const callId = await ended(d.w, { fromE164: null }, {});
	const contactId = d.w.deps.ids.uuid();
	await d.deps.db.insert(contacts).values({ id: contactId });
	for (const visit of VISITS) {
		const id = d.w.deps.ids.uuid();
		const startsAt = toronto(visit.day, visit.hour, visit.minute);
		await d.deps.db.insert(appointments).values({
			id,
			contactId,
			resourceId: "crew",
			startsAt,
			endsAt: new Date(startsAt.getTime() + 3_600_000),
			purpose: "4111111111111111 come Thursday",
		});
		await recordAudit(d.deps.db, {
			actor_type: "receptionist",
			action: "appointment_booked",
			entity_type: "appointment",
			entity_id: id,
			call_id: callId,
			at: startsAt,
		});
	}
	const { page, text } = await shown(callId);
	for (const visit of VISITS) expect(page, page).toContain(visit.clock);
	expect(page, page).not.toContain("4111111111111111");
	expect(text, text).not.toContain("4111111111111111");
	expect(mayBeCard(page), page).toBe(false);
	expect(mayBeCard(text), text).toBe(false);
});

test("a labelled security code in the confirmed name reaches the page and the text", async () => {
	await open();
	const callId = await ended(
		d.w,
		{ fromE164: null },
		{
			full_name: "security code is 123",
			phone_e164: "+14165550123",
			phone_raw: "+14165550123",
		},
	);
	const { page, text } = await shown(callId);
	expect(page, page).toContain("416 555 0123");
	expect(page, page).not.toContain("security code is 123");
	expect(text, text).not.toContain("security code is 123");
});

test("a security code glued on with an en dash reaches the note", async () => {
	await open();
	const code = `cvv${EN_DASH}123`;
	const callId = await ended(
		d.w,
		{ fromE164: null },
		{ full_name: code, phone_e164: "+14165550123", phone_raw: "+14165550123" },
	);
	const { page, text } = await shown(callId);
	expect(page, page).not.toContain(code);
	expect(text, text).not.toContain(code);
	expect(page).not.toContain(EN_DASH);
});

test("a security code whose digits are split reaches the product line", async () => {
	await open();
	const callId = await ended(d.w, { fromE164: null }, {});
	const productId = d.w.deps.ids.uuid();
	const name = "cvc is 12 3";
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
		createdAt: d.w.now(),
		updatedAt: d.w.now(),
	});
	const { page, text } = await shown(callId);
	expect(page, page).not.toContain(name);
	expect(text, text).not.toContain(name);
});

test.each([
	["words and digits", "four 242 4242 4242 4242"],
	["double four", "double four ".repeat(8).trim()],
	["dots", "4242.4242.4242.4242"],
	[
		"an en dash between groups",
		`4242${EN_DASH}4242${EN_DASH}4242${EN_DASH}4242`,
	],
	["Arabic-Indic digits", ARABIC],
])(
	"a card in the caller's name (%s) stays off the note",
	async (_label, name) => {
		await open();
		const callId = await ended(d.w, { fromE164: null }, { full_name: name });
		const { page, text } = await shown(callId);
		expect(page, page).not.toContain(name);
		expect(text, text).not.toContain(name);
		expect(mayBeCard(page), page).toBe(false);
		expect(mayBeCard(text), text).toBe(false);
	},
);

test("an address, a time and a budget the caller said stay off the note", async () => {
	await open(["Deck repair"]);
	const callId = await ended(d.w, { fromE164: null }, {});
	const card = "4111111111111111";
	await d.deps.db.insert(leads).values({
		id: d.w.deps.ids.uuid(),
		callId,
		kind: "construction",
		jobType: card,
		locationText: `${card} Main Street`,
		timingText: "four 111 1111 1111 1111",
		budgetText: "cvv 424",
		details: `${card} on the door`,
	});
	const { page, text } = await shown(callId);
	expect(page, page).not.toContain(card);
	expect(page).not.toContain("four 111");
	expect(page).not.toContain("cvv 424");
	expect(page).not.toContain("Main Street");
	expect(text).not.toContain(card);
	expect(mayBeCard(page), page).toBe(false);
	expect(mayBeCard(text), text).toBe(false);
});

test("a visit's purpose stays off the note", async () => {
	await open();
	const callId = await ended(d.w, { fromE164: null }, {});
	const contactId = d.w.deps.ids.uuid();
	await d.deps.db.insert(contacts).values({ id: contactId });
	const id = d.w.deps.ids.uuid();
	const startsAt = toronto(10, 10, 0);
	await d.deps.db.insert(appointments).values({
		id,
		contactId,
		resourceId: "crew",
		startsAt,
		endsAt: new Date(startsAt.getTime() + 3_600_000),
		purpose: "4111111111111111 at the side door",
	});
	await recordAudit(d.deps.db, {
		actor_type: "receptionist",
		action: "appointment_booked",
		entity_type: "appointment",
		entity_id: id,
		call_id: callId,
		at: startsAt,
	});
	const { page, text } = await shown(callId);
	expect(page, page).toContain("10:00");
	expect(page).not.toContain("4111111111111111");
	expect(page).not.toContain("side door");
	expect(text).not.toContain("4111111111111111");
	expect(mayBeCard(page), page).toBe(false);
});

test("a saved number written with slashes stays off the note", async () => {
	await open();
	const raw = "4242/4242/4242/4242";
	const callId = await ended(
		d.w,
		{ fromE164: null },
		{ phone_e164: raw, phone_raw: raw },
	);
	const { page, text } = await shown(callId);
	expect(page, page).not.toContain("4242");
	expect(text, text).not.toContain("4242");
	expect(mayBeCard(page), page).toBe(false);
	expect(mayBeCard(text), text).toBe(false);
});
