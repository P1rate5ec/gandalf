// F-01c, D-129. The whole-note card check judges the caller's own digits only (name, products,
// and the other words the caller said that the note shows), joined across the note. Booking
// times, dates, counts, the call-back number and the caller ID stay out of that count: each
// number still has its own check. One counter for every check: digit words, spaces, dashes,
// dots, full-width digits and Chinese numerals. A card is 13 to 19 digits that pass Luhn.
// Fictional 555 numbers; the cards are published test numbers.
import { expect, test } from "vitest";
import { mayBeCard } from "../../../src/domain/call_note/strip.js";
import { cardsWithin } from "../../../src/domain/safety/card_brands.js";
import {
	booked,
	lines,
	type Over,
	saved,
	sentText,
} from "./records_support.js";

/** 00:05 in Toronto on Tue 1 Jan 2030. Winter is UTC−5. */
const ONE = new Date(Date.UTC(2030, 0, 1, 5, 5));
/** 08:00 and 09:05 the same month, a second visit. */
const TWO_A = new Date(Date.UTC(2030, 0, 1, 13, 0));
const TWO_B = new Date(Date.UTC(2030, 0, 6, 14, 5));

const PHONE = "+14165550100";
const SHOWN = "416 555 0100";
const HIDDEN = "not shown";

const torontoNote = (
	visits: NonNullable<Over["visits"]>,
	extra: Over = {},
): Over => ({
	call: { from_e164: null },
	details: [saved({ name: "Maria Lopez", phone: PHONE })],
	...extra,
	visits,
});

const pageOf = (over: Over): string => lines(over).join(" ");

function draw(seed: number) {
	let state = seed >>> 0;
	return (span: number) => {
		state = (Math.imul(1664525, state) + 1013904223) >>> 0;
		return state % span;
	};
}

test("the fixtures are cards, so a later failure is the note hiding a lead or keeping a caller's digits", () => {
	// Day, hour and minute of Tue 1 Jan 00:05, then 4165550100.
	expect(cardsWithin("100054165550100").length).toBeGreaterThan(0);
	expect(mayBeCard(PHONE)).toBe(false);
	// 1 + that number + 0005 is 15 digits, UATP-shaped, and passes Luhn. The number alone does not.
	expect(mayBeCard(`${PHONE} ext 0005`)).toBe(true);
	expect(mayBeCard("+14165550123 ext 07")).toBe(false);
	expect(cardsWithin("4165550123100").length).toBeGreaterThan(0);
});

test("one booked visit keeps the call-back number and the caller's name", () => {
	const over = torontoNote([booked(ONE)]);
	const page = pageOf(over);
	const sent = sentText(over);
	expect(page, page).toContain("Booked Tue 1 Jan 00:05.");
	expect(page, page).toContain(`Call back ${SHOWN}`);
	expect(sent, sent).toContain(`Call back ${SHOWN}`);
	expect(page, page).toContain("Maria Lopez");
	expect(sent, sent).toContain("Maria Lopez");
	expect(page, page).not.toContain(HIDDEN);
});

test("two booked visits keep the call-back number and the caller's name", () => {
	const over = torontoNote([booked(TWO_A, "a"), booked(TWO_B, "b")]);
	const page = pageOf(over);
	const sent = sentText(over);
	expect(page, page).toContain("Booked Tue 1 Jan 08:00.");
	expect(page, page).toContain("Booked Sun 6 Jan 09:05.");
	expect(page, page).toContain(`Call back ${SHOWN}`);
	expect(sent, sent).toContain(`Call back ${SHOWN}`);
	expect(page, page).toContain("Maria Lopez");
	expect(page, page).not.toContain(HIDDEN);
});

test("a caller ID and one booked visit keep the caller ID line and the name", () => {
	const over: Over = {
		call: { from_e164: PHONE },
		details: [saved({ name: "Maria Lopez" })],
		visits: [booked(ONE)],
	};
	const page = pageOf(over);
	const sent = sentText(over);
	expect(page, page).toContain("Booked Tue 1 Jan 00:05.");
	expect(page, page).toContain(`They called from ${SHOWN}`);
	expect(sent, sent).toContain(`They called from ${SHOWN}`);
	expect(page, page).toContain("Maria Lopez");
	expect(page, page).not.toContain(HIDDEN);
});

test("a waiting count never hides the call-back number", () => {
	// 4165550123 and the count 100 are 4165550123100, a 13-digit window.
	const over: Over = {
		call: { from_e164: null },
		details: [saved({ name: "Maria Lopez", phone: "+14165550123" })],
		waiting: { messages: 100, open_tasks: ["message_approval"] },
	};
	const page = pageOf(over);
	const sent = sentText(over);
	expect(page, page).toContain("100 messages to approve");
	expect(page, page).toContain("Call back 416 555 0123");
	expect(sent, sent).toContain("Call back 416 555 0123");
	expect(page, page).toContain("Maria Lopez");
	expect(page, page).not.toContain(HIDDEN);
});

test("seeded bookings keep the call-back number when the caller said no digit", () => {
	const next = draw(129);
	const lost: string[] = [];
	for (let n = 0; n < 300; n++) {
		const tail = String(next(100)).padStart(2, "0");
		const phone = `+141655501${tail}`;
		const shown = `416 555 01${tail}`;
		const day = 1 + next(28);
		const hour = next(19);
		const minute = next(60);
		const over = torontoNote(
			[booked(new Date(Date.UTC(2030, 0, day, hour + 5, minute)), "a")],
			{ details: [saved({ name: "Maria Lopez", phone })] },
		);
		const page = pageOf(over);
		if (
			!page.includes(shown) ||
			!page.includes("Maria Lopez") ||
			page.includes(HIDDEN)
		)
			lost.push(`${phone} day ${day} ${hour}:${minute} :: ${page}`);
		if (lost.length === 5) break;
	}
	expect(lost, lost.join("\n")).toEqual([]);
});

test("a card said as digit words beside a saved number is not shown", () => {
	const over: Over = {
		call: { from_e164: null },
		details: [
			saved({ name: "Unit four one one one", phone: "+14165550123 ext 07" }),
		],
	};
	const page = pageOf(over);
	const sent = sentText(over);
	expect(page, page).toContain("Call back 416 555 0123 ext 07");
	expect(sent, sent).toContain("Call back 416 555 0123 ext 07");
	expect(page, page).not.toContain("four one one one");
	expect(sent, sent).not.toContain("four one one one");
	expect(page, page).not.toContain(HIDDEN);
});

test("a card said as digit words on a product beside a saved number is not shown", () => {
	const over: Over = {
		call: { from_e164: null },
		details: [saved({ phone: "1111 1111 1111" })],
		products: ["Bolt four one one one"],
	};
	const page = pageOf(over);
	const sent = sentText(over);
	expect(page, page).toContain("Call back 1111 1111 1111");
	expect(page, page).toContain("Product inquiry");
	expect(page, page).not.toContain("four one one one");
	expect(sent, sent).not.toContain("four one one one");
});

test("a card said as Chinese numerals beside the caller ID is not shown", () => {
	const over: Over = {
		call: { from_e164: "+424242424242" },
		details: [saved({ name: "四二四二" })],
	};
	const page = pageOf(over);
	const sent = sentText(over);
	expect(page, page).toContain("They called from +424242424242");
	expect(sent, sent).toContain("They called from +424242424242");
	expect(page, page).not.toContain("四二四二");
	expect(sent, sent).not.toContain("四二四二");
});

test("a card said as digit words beside a saved twelve-digit number is not shown", () => {
	const over: Over = {
		call: { from_e164: null },
		details: [saved({ name: "four two four two", phone: "+424242424242" })],
	};
	const page = pageOf(over);
	const sent = sentText(over);
	expect(page, page).toContain("Call back +424242424242");
	expect(sent, sent).toContain("Call back +424242424242");
	expect(page, page).not.toContain("four two four two");
	expect(sent, sent).not.toContain("four two four two");
});

test("digit words split across the name and a product, beside the saved number, are not shown", () => {
	const over: Over = {
		call: { from_e164: null },
		details: [saved({ name: "four one", phone: "+14165550123 ext 07" })],
		products: ["one one"],
	};
	const page = pageOf(over);
	const sent = sentText(over);
	expect(page, page).toContain("Call back 416 555 0123 ext 07");
	expect(page, page).not.toContain("four one");
	expect(page, page).not.toContain("one one");
	expect(sent, sent).not.toContain("four one");
	expect(page, page).not.toContain(HIDDEN);
});

test("a domestic number whose extension completes a card shows the number without the extension", () => {
	for (const phone of [
		"+14165550100 ext 0005",
		"+14165550100 ext 00056",
		"+14165550100 ext 000500",
	]) {
		const over: Over = {
			call: { from_e164: null },
			details: [saved({ phone })],
		};
		const page = pageOf(over);
		const sent = sentText(over);
		expect(mayBeCard(PHONE), phone).toBe(false);
		expect(mayBeCard(phone), phone).toBe(true);
		expect(page, page).toContain(`${SHOWN} (extension not shown)`);
		expect(sent, sent).toContain(`${SHOWN} (extension not shown)`);
		expect(page, page).not.toContain(HIDDEN);
		expect(sent, sent).not.toContain("ext ");
	}
});

test("seeded 555 numbers with an extension are never hidden unless the number itself may be a card", () => {
	const next = draw(130);
	const lost: string[] = [];
	for (let n = 0; n < 300; n++) {
		const tail = String(next(100)).padStart(2, "0");
		const len = 2 + next(5);
		let ext = "";
		for (let i = 0; i < len; i++) ext += String(next(10));
		const base = `+141655501${tail}`;
		const phone = `${base} ext ${ext}`;
		if (mayBeCard(base)) continue;
		const over: Over = {
			call: { from_e164: null },
			details: [saved({ phone })],
		};
		const page = pageOf(over);
		const shown = `416 555 01${tail}`;
		if (!page.includes(shown) || page.includes(HIDDEN))
			lost.push(`${phone} :: ${page}`);
		if (lost.length === 5) break;
	}
	expect(lost, lost.join("\n")).toEqual([]);
});

test("a digit-free name stays on a note whose booking would trip the whole-text check", () => {
	const over = torontoNote([booked(ONE)]);
	const page = pageOf(over);
	const sent = sentText(over);
	expect(page, page).toContain("Booked Tue 1 Jan 00:05.");
	expect(page, page).toContain("Maria Lopez");
	expect(sent, sent).toContain("Maria Lopez");
});

test("a digit-free product name stays on that same note", () => {
	const over = torontoNote([booked(ONE)], { products: ["Deck boards"] });
	const page = pageOf(over);
	const sent = sentText(over);
	expect(page, page).toContain("Booked Tue 1 Jan 00:05.");
	expect(page, page).toContain("Deck boards");
	expect(sent, sent).toContain("Deck boards");
	expect(page, page).not.toContain("name not shown");
});

test("a digit-free name and a fine number, with no booking, both show", () => {
	const over: Over = {
		call: { from_e164: null },
		details: [saved({ name: "Maria Lopez", phone: "+14165550123" })],
	};
	const page = pageOf(over);
	expect(page, page).toContain("Maria Lopez");
	expect(page, page).toContain("Call back 416 555 0123");
	expect(page, page).not.toContain(HIDDEN);
	expect(mayBeCard(sentText(over)), sentText(over)).toBe(false);
});

test("digit words spread across a name and three products are not shown", () => {
	const over: Over = {
		call: { from_e164: null },
		details: [saved({ name: "four one one one" })],
		products: ["one one one one a", "one one one one b", "one one one one c"],
	};
	const page = pageOf(over);
	const sent = sentText(over);
	expect(page, page).toContain("Product inquiry");
	expect(page, page).not.toContain("four one one one");
	expect(page, page).not.toContain("one one one one");
	expect(sent, sent).not.toContain("four one one one");
	expect(mayBeCard(page), page).toBe(false);
});

test("dashed digits beside a saved number are not shown", () => {
	const over: Over = {
		call: { from_e164: null },
		details: [saved({ name: "4-111", phone: "1111 1111 1111" })],
	};
	const page = pageOf(over);
	const sent = sentText(over);
	expect(page, page).toContain("Call back 1111 1111 1111");
	expect(page, page).not.toContain("4-111");
	expect(sent, sent).not.toContain("4-111");
	expect(mayBeCard(page), page).toBe(false);
});

test("full-width digits beside a saved number are not shown", () => {
	const over: Over = {
		call: { from_e164: null },
		details: [saved({ name: "４１１１", phone: "1111 1111 1111" })],
	};
	const page = pageOf(over);
	const sent = sentText(over);
	expect(page, page).toContain("Call back 1111 1111 1111");
	expect(page, page).not.toContain("４１１１");
	expect(page, page).not.toContain("4111 (confirmed");
	expect(sent, sent).not.toContain("4111 (confirmed");
	expect(mayBeCard(page), page).toBe(false);
});
