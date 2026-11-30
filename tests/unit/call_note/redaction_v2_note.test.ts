// RD-2 (redaction v2), the call note's rows RD-N01 to RD-N35: docs/design/2026-11-30-redaction-v2-rules.md,
// revision 3, section 4g, rule G and the safety line (D-132, D-133). One test per row, named by the row,
// with the row's exact input. A row that lists alternatives has one test for each. The call page's
// "Called from" and the Who card (RD-N33, RD-N34, and the page forms of N20 and N23) are in
// tests/integration/http/redaction_v2_note_page.test.ts. Fictional 555 numbers; the cards are
// published test numbers.
import { describe, expect, test } from "vitest";
import { passesLuhn } from "../../../src/domain/safety/redact_card_numbers.js";
import {
	booked,
	lines,
	type Over,
	proposed,
	saved,
	sentText,
} from "./records_support.js";

/** Rule G's exact words for each hidden field. */
const NAME_HIDDEN = "A name was given (not shown).";
const PRODUCT_HIDDEN = "a product (name not shown)";
const NUMBER_HIDDEN =
	"A number was given and is not shown (it may be a card number).";
const LINE_HIDDEN = "a number not shown (it may be a card number)";
const CARD_LATER =
	"A number was given and is not shown: card digits were given on this call.";
/** The safety line (D-133, RD-N31). */
const SAFETY =
	"A number was removed for safety; please check the call recording or call back.";

const pageOf = (over: Over): string => lines(over).join(" ");
const count = (all: readonly string[], line: string): number =>
	all.filter((one) => one === line).length;
const timesIn = (text: string, part: string): number =>
	text.split(part).length - 1;

/** Toronto is UTC−5 in January 2030: 00:05 on Tue 1 Jan. */
const at = (day: number, hour: number, minute: number): Date =>
	new Date(Date.UTC(2030, 0, day, hour + 5, minute));
const ONE = at(1, 0, 5);

/** No caller ID, so the given fields are the note's only caller digits. */
const noLine = (over: Over): Over => ({ call: { from_e164: null }, ...over });

/** caller_digits.test.ts's `draw` (spec section 5, "note draws use draw(129) and draw(130)"). */
function draw(seed: number) {
	let state = seed >>> 0;
	return (span: number) => {
		state = (Math.imul(1664525, state) + 1013904223) >>> 0;
		return state % span;
	};
}

/** The spec's generator (section 5): x ← (1103515245·x + 12345) mod 2^31, rnd(n) = x mod n. */
function lcg(seed: number) {
	let x = seed;
	return (n: number) => {
		x = (Math.imul(1103515245, x) + 12345) & 0x7fffffff;
		return x % n;
	};
}
const pad = (n: number, width: number): string =>
	String(n).padStart(width, "0");

/** A shown line and the next one, in order: `first` is followed right away by `then`. */
function expectInOrder(all: readonly string[], ...ordered: string[]): void {
	const start = all.indexOf(ordered[0] ?? "");
	expect(start, all.join("\n")).toBeGreaterThanOrEqual(0);
	expect(all.slice(start, start + ordered.length), all.join("\n")).toEqual(
		ordered,
	);
}

describe("4g: system-written text is never read (rule 1)", () => {
	test("RD-N01: one booking keeps the booking, the call-back number and the name", () => {
		const over = noLine({
			details: [saved({ name: "Maria Lopez", phone: "+14165550100" })],
			visits: [booked(ONE)],
		});
		for (const shown of [pageOf(over), sentText(over)]) {
			expect(shown, shown).toContain("Booked Tue 1 Jan 00:05.");
			expect(shown, shown).toContain(
				"Call back 416 555 0100 (confirmed on this call).",
			);
			expect(shown, shown).toContain("Maria Lopez (confirmed on this call).");
			expect(shown, shown).not.toContain(SAFETY);
		}
	});

	test("RD-N02: two bookings keep both, the call-back number and the name", () => {
		const over = noLine({
			details: [saved({ name: "Maria Lopez", phone: "+14165550100" })],
			visits: [booked(at(1, 8, 0), "a"), booked(at(6, 9, 5), "b")],
		});
		for (const shown of [pageOf(over), sentText(over)]) {
			expect(shown, shown).toContain("Booked Tue 1 Jan 08:00.");
			expect(shown, shown).toContain("Booked Sun 6 Jan 09:05.");
			expect(shown, shown).toContain(
				"Call back 416 555 0100 (confirmed on this call).",
			);
			expect(shown, shown).toContain("Maria Lopez (confirmed on this call).");
		}
	});

	test("RD-N03: a caller ID and one booking keep the caller ID line and the name", () => {
		const over: Over = {
			call: { from_e164: "+14165550100" },
			details: [saved({ name: "Maria Lopez" })],
			visits: [booked(ONE)],
		};
		for (const shown of [pageOf(over), sentText(over)]) {
			expect(shown, shown).toContain(
				"They called from 416 555 0100 (not proof of who called).",
			);
			expect(shown, shown).toContain("Maria Lopez (confirmed on this call).");
			expect(shown, shown).not.toContain(SAFETY);
		}
	});

	test("RD-N04: a count of 100 messages never hides the call-back number", () => {
		const over = noLine({
			details: [saved({ phone: "+14165550123" })],
			waiting: { messages: 100, open_tasks: ["message_approval"] },
		});
		for (const shown of [pageOf(over), sentText(over)]) {
			expect(shown, shown).toContain("100 messages to approve");
			expect(shown, shown).toContain(
				"Call back 416 555 0123 (confirmed on this call).",
			);
			expect(shown, shown).not.toContain(SAFETY);
		}
	});

	test("RD-N05: 300 draws of draw(129), one random booking each: 0 lost", () => {
		const next = draw(129);
		const lost: string[] = [];
		for (let n = 0; n < 300; n++) {
			const tail = pad(next(100), 2);
			const day = 1 + next(28);
			const hour = next(19);
			const minute = next(60);
			const over = noLine({
				details: [saved({ name: "Maria Lopez", phone: `+141655501${tail}` })],
				visits: [booked(at(day, hour, minute), "a")],
			});
			const page = pageOf(over);
			if (
				!page.includes(
					`Call back 416 555 01${tail} (confirmed on this call).`,
				) ||
				!page.includes("Maria Lopez (confirmed on this call).") ||
				page.includes("not shown") ||
				page.includes(SAFETY)
			)
				lost.push(`${tail} day ${day} ${hour}:${minute} :: ${page}`);
		}
		expect(lost, lost.slice(0, 5).join("\n")).toEqual([]);
	});

	test.each([
		[
			"the name Maria Lopez",
			{ details: [saved({ name: "Maria Lopez" })] },
			"Maria Lopez (confirmed on this call).",
		],
		[
			"the product Deck boards",
			{ products: ["Deck boards"] },
			"Product inquiry: Deck boards.",
		],
	] as const)(
		"RD-N06: %s, with a booking, is shown",
		(_label, extra, shown) => {
			const over = noLine({ ...extra, visits: [booked(ONE)] });
			expect(lines(over)).toContain(shown);
			expect(sentText(over)).toContain(shown);
			expect(pageOf(over)).toContain("Booked Tue 1 Jan 00:05.");
		},
	);
});

describe("4g: rule G1, a free-text field that completes a window is hidden first", () => {
	test("RD-N07: name Unit 4111 beside +14165550123 ext 07: the name is hidden, the number shown whole", () => {
		const over = noLine({
			details: [saved({ name: "Unit 4111", phone: "+14165550123 ext 07" })],
		});
		const page = lines(over);
		expect(page).toContain(NAME_HIDDEN);
		expect(page).toContain(
			"Call back 416 555 0123 ext 07 (confirmed on this call).",
		);
		const sent = sentText(over);
		expect(sent).toContain(NAME_HIDDEN);
		expect(sent).toContain(
			"Call back 416 555 0123 ext 07 (confirmed on this call).",
		);
		for (const shown of [pageOf(over), sent]) {
			expect(shown, shown).not.toContain("Unit");
			expect(shown, shown).not.toContain(SAFETY);
		}
	});

	test("RD-N08: name Unit four one one one beside +14165550123 ext 07: name hidden, number shown", () => {
		const over = noLine({
			details: [
				saved({ name: "Unit four one one one", phone: "+14165550123 ext 07" }),
			],
		});
		for (const shown of [pageOf(over), sentText(over)]) {
			expect(shown, shown).toContain(NAME_HIDDEN);
			expect(shown, shown).not.toContain("four one one one");
			expect(shown, shown).toContain(
				"Call back 416 555 0123 ext 07 (confirmed on this call).",
			);
		}
	});

	test("RD-N09: product Bolt four one one one beside 1111 1111 1111: product hidden, number shown", () => {
		const over = noLine({
			details: [saved({ phone: "1111 1111 1111" })],
			products: ["Bolt four one one one"],
		});
		for (const shown of [pageOf(over), sentText(over)]) {
			expect(shown, shown).toContain(`Product inquiry: ${PRODUCT_HIDDEN}.`);
			expect(shown, shown).not.toContain("four one one one");
			expect(shown, shown).toContain(
				"Call back 1111 1111 1111 (confirmed on this call).",
			);
		}
	});

	test("RD-N10: name 四二四二 beside the caller ID +424242424242: name hidden, caller ID shown", () => {
		const over: Over = {
			call: { from_e164: "+424242424242" },
			details: [saved({ name: "四二四二" })],
		};
		for (const shown of [pageOf(over), sentText(over)]) {
			expect(shown, shown).toContain(NAME_HIDDEN);
			expect(shown, shown).not.toContain("四二四二");
			expect(shown, shown).toContain(
				"They called from +424242424242 (not proof of who called).",
			);
			expect(shown, shown).not.toContain(SAFETY);
		}
	});

	test.each(["four two four two", "4242"])(
		"RD-N11: name %s beside the saved +424242424242: name hidden, number shown",
		(name) => {
			const over = noLine({
				details: [saved({ name, phone: "+424242424242" })],
			});
			for (const shown of [pageOf(over), sentText(over)]) {
				expect(shown, shown).toContain(NAME_HIDDEN);
				expect(shown, shown).not.toMatch(
					new RegExp(`(?<![+\\d])${name} \\(confirmed`),
				);
				expect(shown, shown).toContain(
					"Call back +424242424242 (confirmed on this call).",
				);
			}
		},
	);

	test("RD-N12: name four one and product one one beside +14165550123 ext 07: both hidden, number shown", () => {
		const over = noLine({
			details: [saved({ name: "four one", phone: "+14165550123 ext 07" })],
			products: ["one one"],
		});
		for (const shown of [pageOf(over), sentText(over)]) {
			expect(shown, shown).toContain(NAME_HIDDEN);
			expect(shown, shown).toContain(`Product inquiry: ${PRODUCT_HIDDEN}.`);
			expect(shown, shown).not.toContain("four one");
			expect(shown, shown).not.toContain("one one");
			expect(shown, shown).toContain(
				"Call back 416 555 0123 ext 07 (confirmed on this call).",
			);
		}
	});

	test.each(["4-111", "４１１１", "Visa 4111"])(
		"RD-N13: name %s beside the saved 1111 1111 1111: name hidden, number shown",
		(name) => {
			const over = noLine({
				details: [saved({ name, phone: "1111 1111 1111" })],
			});
			for (const shown of [pageOf(over), sentText(over)]) {
				expect(shown, shown).toContain(NAME_HIDDEN);
				expect(shown, shown).not.toContain(name);
				expect(shown, shown).not.toContain("4111 (confirmed");
				expect(shown, shown).toContain(
					"Call back 1111 1111 1111 (confirmed on this call).",
				);
			}
		},
	);

	test("RD-N14: a name and three products of digit words: all hidden, Product inquiry kept", () => {
		const over = noLine({
			details: [saved({ name: "four one one one" })],
			products: ["one one one one a", "one one one one b", "one one one one c"],
		});
		for (const shown of [pageOf(over), sentText(over)]) {
			expect(shown, shown).toContain(NAME_HIDDEN);
			expect(shown, shown).toContain(
				`Product inquiry: ${PRODUCT_HIDDEN}, ${PRODUCT_HIDDEN}, ${PRODUCT_HIDDEN}.`,
			);
			expect(shown, shown).not.toContain("one one");
		}
	});
});

describe("4g: rule G2, a saved number's extension", () => {
	test.each(["0005", "00056", "000500"])(
		"RD-N15: +14165550100 ext %s is shown whole (the printed digits hold no window)",
		(ext) => {
			const over = noLine({
				details: [saved({ phone: `+14165550100 ext ${ext}` })],
			});
			const line = `Call back 416 555 0100 ext ${ext} (confirmed on this call).`;
			expect(lines(over)).toEqual([
				"Left no request.",
				line,
				"Nothing for you to do.",
			]);
			expect(sentText(over)).toBe(lines(over).join(" "));
		},
	);

	test.each([
		["+14165550101 ext 12", "416 555 0101 ext 12"],
		["+14165550109 ext 123", "416 555 0109 ext 123"],
	])("RD-N16: %s is shown whole, with the extension", (phone, shown) => {
		const over = noLine({ details: [saved({ phone })] });
		const line = `Call back ${shown} (confirmed on this call).`;
		expect(lines(over)).toContain(line);
		expect(sentText(over)).toContain(line);
		expect(pageOf(over)).not.toContain("extension not shown");
	});

	test("RD-N17: +14242424242 ext 424242 (card-shaped from the first printed digit) is hidden, then the safety line", () => {
		const over = noLine({
			details: [saved({ phone: "+14242424242 ext 424242" })],
		});
		const page = lines(over);
		expectInOrder(page, NUMBER_HIDDEN, SAFETY);
		expect(count(page, SAFETY)).toBe(1);
		const sent = sentText(over);
		expect(sent).toContain(`${NUMBER_HIDDEN} ${SAFETY}`);
		expect(timesIn(sent, SAFETY)).toBe(1);
		expect(pageOf(over)).not.toContain("424242");
	});

	test("RD-N18: 300 draws of draw(130): 34 hidden with the safety line, 38 (extension not shown), 228 whole", () => {
		const next = draw(130);
		const tally = { hidden: 0, without_extension: 0, whole: 0, other: 0 };
		const other: string[] = [];
		for (let n = 0; n < 300; n++) {
			const tail = pad(next(100), 2);
			const len = 2 + next(5);
			let ext = "";
			for (let i = 0; i < len; i++) ext += String(next(10));
			const over = noLine({
				details: [saved({ phone: `+141655501${tail} ext ${ext}` })],
			});
			const page = lines(over);
			const shown = `416 555 01${tail}`;
			if (
				page.includes(NUMBER_HIDDEN) &&
				count(page, SAFETY) === 1 &&
				!pageOf(over).includes(shown)
			)
				tally.hidden++;
			else if (
				page.includes(
					`Call back ${shown} (extension not shown) (confirmed on this call).`,
				) &&
				!page.includes(SAFETY)
			)
				tally.without_extension++;
			else if (
				page.includes(
					`Call back ${shown} ext ${ext} (confirmed on this call).`,
				) &&
				!page.includes(SAFETY)
			)
				tally.whole++;
			else {
				tally.other++;
				other.push(`${shown} ext ${ext} :: ${page.join(" ")}`);
			}
		}
		expect(tally, other.slice(0, 5).join("\n")).toEqual({
			hidden: 34,
			without_extension: 38,
			whole: 228,
			other: 0,
		});
	});
});

describe("4g: rule G3, a number that holds a window by itself, or with another number", () => {
	test.each(["+378282246310005", "+4222222222222"])(
		"RD-N20: the caller ID %s is not shown, and the note carries the safety line",
		(from) => {
			const over: Over = { call: { from_e164: from } };
			const hidden = `They called from ${LINE_HIDDEN} (not proof of who called).`;
			const page = lines(over);
			expect(page).toContain(hidden);
			expect(count(page, SAFETY)).toBe(1);
			const sent = sentText(over);
			expect(sent).toContain(hidden);
			expect(timesIn(sent, SAFETY)).toBe(1);
			expect(pageOf(over)).not.toContain(from.slice(1));
		},
	);

	test.each(["+4111111111111111", "+378282246310005", "3782 822463 10005"])(
		"RD-N21: the saved %s is hidden, then the safety line",
		(phone) => {
			const over = noLine({ details: [saved({ phone })] });
			const page = lines(over);
			expectInOrder(page, NUMBER_HIDDEN, SAFETY);
			expect(count(page, SAFETY)).toBe(1);
			const sent = sentText(over);
			expect(sent).toContain(`${NUMBER_HIDDEN} ${SAFETY}`);
			expect(timesIn(sent, SAFETY)).toBe(1);
		},
	);

	test.each([
		["fifteen Chinese numerals (by S-5)", "四一一一一一一一一一一一一一一"],
		[
			"a card said as digit words split by x (by a window)",
			"four one one one one one x one one one one one one x one one one one",
		],
	])("RD-N22: a name of %s is hidden", (_label, name) => {
		const over = noLine({ details: [saved({ name })] });
		for (const shown of [pageOf(over), sentText(over)]) {
			expect(shown, shown).not.toContain(name);
			expect(shown, shown).not.toContain("一一一");
			expect(shown, shown).not.toContain("one one");
		}
	});

	test("RD-N23: the fixture: 41655501234165550199 holds a Luhn window (spec's window starts)", () => {
		// Group starts of both printed phones, the spec's starts inside a phone (section 2, Window).
		const digits = "41655501234165550199";
		const found: string[] = [];
		for (const start of [0, 3, 6, 10, 13, 16])
			for (
				let end = start + 13;
				end <= Math.min(start + 19, digits.length);
				end++
			)
				if (passesLuhn(digits.slice(start, end)))
					found.push(digits.slice(start, end));
		expect(found.length).toBeGreaterThan(0);
	});

	test("RD-N23(a): confirmed +14165550123 beside the caller ID +14165550199: the call-back stays, then the safety line", () => {
		const over: Over = {
			call: { from_e164: "+14165550199" },
			details: [saved({ phone: "+14165550123" })],
		};
		const callBack = "Call back 416 555 0123 (confirmed on this call).";
		const page = lines(over);
		expectInOrder(page, callBack, SAFETY);
		expect(count(page, SAFETY)).toBe(1);
		const sent = sentText(over);
		expect(sent).toContain(`${callBack} ${SAFETY}`);
		expect(timesIn(sent, SAFETY)).toBe(1);
		for (const shown of [pageOf(over), sent]) {
			expect(shown, shown).not.toContain("0199");
			expect(shown, shown).not.toContain("They called from");
		}
	});

	test("RD-N23(b): unconfirmed +14165550123 beside the caller ID +14165550199: the number is hidden, the caller ID kept", () => {
		const over: Over = {
			call: { from_e164: "+14165550199" },
			details: [proposed({ phone: "+14165550123" })],
		};
		const line = "They called from 416 555 0199 (not proof of who called).";
		// The page: the hidden number, the safety line, then the caller ID (the order of RD-N31).
		const page = lines(over);
		expectInOrder(page, NUMBER_HIDDEN, SAFETY, line);
		expect(count(page, SAFETY)).toBe(1);
		// The text: the caller ID line and the safety line, before it; the hidden-number line is the page's only.
		const sent = sentText(over);
		expect(sent).toContain(`${SAFETY} ${line}`);
		expect(timesIn(sent, SAFETY)).toBe(1);
		expect(sent).not.toContain(NUMBER_HIDDEN);
		for (const shown of [pageOf(over), sent]) {
			expect(shown, shown).not.toContain("0123");
			expect(shown, shown).not.toContain("Number given");
		}
	});

	test("RD-N23 rate: 4,000 printed NXX 555 01NN pairs (seed 11): (a) caller ID hidden 86.6% ±2.0, call-back 0.0%; (b) unconfirmed hidden 86.6% ±2.0, caller ID 0.0%", () => {
		const rnd = lcg(11);
		const phone = () => `${200 + rnd(700)}55501${pad(rnd(100), 2)}`;
		const shownOf = (d: string) =>
			`${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`;
		const N = 4000;
		const t = { a_line: 0, a_callback: 0, b_number: 0, b_line: 0 };
		for (let i = 0; i < N; i++) {
			const given = phone();
			const from = phone();
			const a = lines({
				call: { from_e164: `+1${from}` },
				details: [saved({ phone: `+1${given}` })],
			});
			if (!a.includes(`Call back ${shownOf(given)} (confirmed on this call).`))
				t.a_callback++;
			// The note never prints the caller ID beside a confirmed call-back: the safety line says it went.
			if (a.includes(SAFETY)) t.a_line++;
			const b = lines({
				call: { from_e164: `+1${from}` },
				details: [proposed({ phone: `+1${given}` })],
			});
			if (b.includes(NUMBER_HIDDEN)) t.b_number++;
			if (
				!b.includes(
					`They called from ${shownOf(from)} (not proof of who called).`,
				)
			)
				t.b_line++;
		}
		const pct = (n: number) => (100 * n) / N;
		expect(pct(t.a_callback)).toBe(0);
		expect(pct(t.b_line)).toBe(0);
		expect(
			Math.abs(pct(t.a_line) - 86.6),
			`${pct(t.a_line)}`,
		).toBeLessThanOrEqual(2);
		expect(
			Math.abs(pct(t.b_number) - 86.6),
			`${pct(t.b_number)}`,
		).toBeLessThanOrEqual(2);
	}, 120_000);

	test("RD-N24: name 4242 beside the caller ID +424242424242: the name is hidden, the caller ID shown", () => {
		const over: Over = {
			call: { from_e164: "+424242424242" },
			details: [saved({ name: "4242" })],
		};
		const page = lines(over);
		expect(page).toContain(NAME_HIDDEN);
		expect(page).toContain(
			"They called from +424242424242 (not proof of who called).",
		);
		expect(pageOf(over)).not.toContain("4242 (confirmed");
		expect(page).not.toContain(SAFETY);
	});
});

describe("4g: rule G after the cut, and what is never read", () => {
	const fill = (words: string, to: number): string =>
		`${words} ${"a".repeat(to - words.length - 1)}`;
	const SERVICE = fill("Roof and gutter repair", 170);
	const CUT: Over = noLine({
		details: [saved({ name: "Lee 4242", phone: "+14165550123 ext 09" })],
		lead_kinds: ["construction", "product"],
		services: [SERVICE],
		job_types: [SERVICE],
		products: [fill("Bolt 9", 60), fill("Nut", 60), fill("Pipe", 60)],
	});

	test("RD-N25: the fixture: 4242 + 4165550123 + 09 is a Luhn-valid 16", () => {
		expect(passesLuhn("4242416555012309")).toBe(true);
	});

	test("RD-N25: the cut_recheck note: the sent text hides the name and shows the number; the page hides the name and Bolt 9", () => {
		const callBack = "Call back 416 555 0123 ext 09 (confirmed on this call).";
		const sent = sentText(CUT);
		expect(sent).not.toContain("Lee 4242");
		expect(sent).not.toContain("4242");
		expect(sent).toContain(callBack);
		const page = pageOf(CUT);
		expect(page).toContain(NAME_HIDDEN);
		expect(page).not.toContain("Lee 4242");
		expect(page).not.toContain("Bolt 9");
		expect(page).toContain(callBack);
	});

	test("RD-N26: services configured as 4111, 1111a, 1111b, 1111c are shown", () => {
		const services = ["4111", "1111a", "1111b", "1111c"];
		const over = noLine({
			lead_kinds: ["construction"],
			services,
			job_types: services,
		});
		const line = "Construction inquiry: 4111, 1111a, 1111b, 1111c.";
		expect(lines(over)).toContain(line);
		expect(sentText(over)).toContain(line);
	});

	test("RD-N27: bookings Fri 4 Jan 13:56, Fri 4 Jan 07:44 and Mon 28 Jan 05:29 are shown", () => {
		const over = noLine({
			visits: [
				booked(at(4, 13, 56), "a"),
				booked(at(4, 7, 44), "b"),
				booked(at(28, 5, 29), "c"),
			],
		});
		for (const line of [
			"Booked Fri 4 Jan 13:56.",
			"Booked Fri 4 Jan 07:44.",
			"Booked Mon 28 Jan 05:29.",
		]) {
			expect(lines(over)).toContain(line);
			expect(sentText(over)).toContain(line);
		}
		expect(pageOf(over)).not.toContain(SAFETY);
	});

	test("RD-N28: the name security code is 123, with no card, is shown", () => {
		const over = noLine({ details: [saved({ name: "security code is 123" })] });
		const line = "security code is 123 (confirmed on this call).";
		expect(lines(over)).toContain(line);
		expect(sentText(over)).toContain(line);
	});

	test.each([
		"forty-one eleven eleven eleven eleven eleven eleven eleven",
		"肆壹壹壹壹壹壹壹壹壹壹壹壹壹壹壹",
	])("RD-N29: the name %s (outside the normaliser's set) is shown", (name) => {
		const over = noLine({ details: [saved({ name })] });
		const line = `${name} (confirmed on this call).`;
		expect(lines(over)).toContain(line);
		expect(sentText(over)).toContain(line);
	});

	test("RD-N30: 3,000 draws (seed 130) of name Unit NNNN beside +141655501NN: name hidden 29.3% ±2.5, number 0.0%", () => {
		const rnd = lcg(130);
		const N = 3000;
		let name = 0;
		let number = 0;
		for (let i = 0; i < N; i++) {
			const unit = pad(rnd(10000), 4);
			const tail = pad(rnd(100), 2);
			const over = noLine({
				details: [saved({ name: `Unit ${unit}`, phone: `+141655501${tail}` })],
			});
			const page = pageOf(over);
			if (!page.includes(`Unit ${unit} (confirmed on this call).`)) name++;
			if (
				!page.includes(`Call back 416 555 01${tail} (confirmed on this call).`)
			)
				number++;
		}
		expect((100 * number) / N).toBe(0);
		expect(
			Math.abs((100 * name) / N - 29.3),
			`${(100 * name) / N}`,
		).toBeLessThanOrEqual(2.5);
	}, 60_000);
});

describe("4g: the safety line (D-133)", () => {
	test("RD-N31: name, a card-shaped saved number and the caller ID: the exact lines, the safety line once", () => {
		const over: Over = {
			call: { from_e164: "+14165550199" },
			details: [
				saved({ name: "Maria Lopez", phone: "+14242424242 ext 424242" }),
			],
		};
		const expected = [
			"Maria Lopez (confirmed on this call).",
			"Left no request.",
			NUMBER_HIDDEN,
			SAFETY,
			"They called from 416 555 0199 (not proof of who called).",
			"Nothing for you to do.",
		];
		expect(lines(over)).toEqual(expected);
		expect(sentText(over)).toBe(expected.join(" "));
	});

	test("RD-N32: a later confirmed +14165550188, after card digits earlier on the call, is shown (the call-back half)", () => {
		// The rule D half (a phone said in a caller turn and masked whole) has no record in the note
		// today: see the report. This guard holds the call-back line the row keeps.
		const over = noLine({
			details: [
				saved({
					phone: "+14165550188",
					created_at: new Date("2030-01-07T14:52:30Z"),
					resolved_at: new Date("2030-01-07T14:52:40Z"),
				}),
			],
			card: {
				any: true,
				undated: false,
				last_at: new Date("2030-01-07T14:52:00Z"),
			},
		});
		expect(lines(over)).toContain(
			"Call back 416 555 0188 (confirmed on this call).",
		);
	});

	test.todo(
		"RD-N32: after caller turns 'my number is 416 555 0103' → '90210' (both masked by rule D), the note carries the safety line after the call-back line: NoteRecords holds no record that a complete phone was masked",
	);

	test("RD-N35: +14165550123 committed at 10:00 UTC, a card said at 10:02 UTC: the card-later line, then the safety line, once", () => {
		const over = noLine({
			details: [
				saved({
					phone: "+14165550123",
					created_at: new Date("2030-01-07T09:59:00Z"),
					resolved_at: new Date("2030-01-07T10:00:00Z"),
				}),
			],
			card: {
				any: true,
				undated: false,
				last_at: new Date("2030-01-07T10:02:00Z"),
			},
		});
		const page = lines(over);
		expectInOrder(page, CARD_LATER, SAFETY);
		expect(count(page, SAFETY)).toBe(1);
		const sent = sentText(over);
		expect(sent).toContain(`${CARD_LATER} ${SAFETY}`);
		expect(timesIn(sent, SAFETY)).toBe(1);
	});
});
