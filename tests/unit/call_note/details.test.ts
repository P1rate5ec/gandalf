// F-01, Task 3: who called, and what is confirmed. "Confirmed on this call" is a promise about this
// call's own committed saves; a number that may be a card's is never shown (C5, Review Focus 2).
import { describe, expect, test } from "vitest";
import { whoOf } from "../../../src/domain/call_note/details.js";
import {
	CARD_LAST,
	LINE,
	lines,
	proposed,
	rec,
	saved,
	T0,
	T1,
	T2,
	T3,
	text,
} from "./records_support.js";

const CONFIRMED = "(confirmed on this call)";
const HIDDEN =
	"A number was given and is not shown: card digits were given on this call.";
const NUMBER = "+14165550107";
const SHOWN = "416 555 0107";

describe("confirmed, or not", () => {
	test("a committed save is confirmed", () => {
		const r = rec({
			details: [saved({ name: "Maria Lopez", phone: NUMBER })],
		});
		expect(whoOf(r)).toMatchObject({
			name: { shown: "Maria Lopez", confirmed: true },
			phone: { shown: SHOWN, confirmed: true },
			phone_hidden: false,
			unread: false,
		});
	});

	// Catches: "confirmed" read from the status alone (a commit that failed keeps it), or any save
	// taken for a confirmation.
	test.each(["proposed", "expired", "failed", "superseded", "confirmed"])(
		"a save that is %s and not committed is not confirmed",
		(status) => {
			// RD-2 Build 1 ruling 5: no caller ID; beside +14165550199 G3 hides the
			// unconfirmed number (RD-N23(b) covers the pair).
			const said = text({
				details: [proposed({ status, name: "Maria", phone: NUMBER })],
				call: { from_e164: null },
			});
			expect(said).toContain("Maria (not confirmed).");
			expect(said).toContain(`Number given ${SHOWN} (not confirmed).`);
			expect(said).not.toContain(CONFIRMED);
			expect(said).not.toContain("Call back");
		},
	);

	// Catches: what the caller said no to, shown as theirs.
	test("what the caller turned down is not shown", () => {
		for (const status of ["declined", "superseded"]) {
			const said = text({
				details: [
					proposed({
						status,
						rejected_by_caller: true,
						name: "Maria",
						phone: NUMBER,
					}),
				],
			});
			expect(said).not.toContain("Maria");
			expect(said).not.toContain("0107");
		}
	});

	test("an earlier save stands when a later one was turned down", () => {
		const said = text({
			details: [
				proposed({ name: "Maria", created_at: T0 }),
				proposed({
					name: "Mario",
					status: "declined",
					rejected_by_caller: true,
					created_at: T2,
				}),
			],
		});
		expect(said).toContain("Maria (not confirmed).");
		expect(said).not.toContain("Mario");
	});

	// Catches: the latest value wins whatever it is; the caller's "yes" was to the first.
	test("a later change that was not confirmed does not take the place of a confirmed value", () => {
		const said = text({
			details: [
				saved({ name: "Maria", phone: NUMBER, resolved_at: T1 }),
				proposed({ name: "Mario", phone: "+14165550108", created_at: T2 }),
			],
		});
		expect(said).toContain(`Maria ${CONFIRMED}.`);
		expect(said).toContain(`Call back ${SHOWN} ${CONFIRMED}.`);
		expect(said).not.toMatch(/Mario|0108/);
	});

	// Catches: the rows taken in whatever order the database gave them, or by when they were
	// proposed: the last thing the caller agreed to is the one that counts.
	test("of two confirmed values the one agreed to last is shown, in any order of rows", () => {
		const old = saved({
			name: "Maria",
			phone: NUMBER,
			created_at: T2,
			resolved_at: T1,
		});
		const now = saved({
			name: "Marla",
			phone: "+14165550108",
			created_at: T0,
			resolved_at: T3,
		});
		for (const details of [
			[old, now],
			[now, old],
		]) {
			const said = text({ details });
			expect(said).toContain(`Marla ${CONFIRMED}.`);
			expect(said).toContain(`Call back 416 555 0108 ${CONFIRMED}.`);
			expect(said).not.toMatch(/Maria|0107/);
		}
	});

	test("of two values not confirmed, the one given last is shown", () => {
		const details = [
			proposed({ name: "Marla", created_at: T2 }),
			proposed({ name: "Maria", created_at: T0 }),
		];
		expect(text({ details })).toContain("Marla (not confirmed).");
	});

	test("a phone in one save and a name in another are each confirmed by their own", () => {
		const said = text({
			details: [
				saved({ name: "Maria Lopez", resolved_at: T1 }),
				saved({ phone: NUMBER, resolved_at: T2 }),
			],
		});
		expect(said).toContain(`Maria Lopez ${CONFIRMED}.`);
		expect(said).toContain(`Call back ${SHOWN} ${CONFIRMED}.`);
	});

	// Catches: one mark for the whole person, so that an unconfirmed number reads as confirmed.
	test("a confirmed name lends nothing to a number that is not", () => {
		// RD-2 Build 1 ruling 5: no caller ID (RD-N23(b) covers the pair).
		const said = text({
			details: [
				saved({ name: "Maria Lopez", resolved_at: T1 }),
				proposed({ phone: NUMBER, created_at: T2 }),
			],
			call: { from_e164: null },
		});
		expect(said).toContain(`Maria Lopez ${CONFIRMED}.`);
		expect(said).toContain(`Number given ${SHOWN} (not confirmed).`);
		expect(said).not.toContain("Call back");
	});

	// C4: no value of a contact's record is ever shown; a later call may have put it there.
	test("details saved without a read-back: fixed words and no value", () => {
		const r = rec({ unverified_fields: ["full_name", "phone_e164"] });
		expect(whoOf(r)).toMatchObject({ name: null, phone: null, unread: true });
		expect(text({ unverified_fields: ["full_name"] })).toContain(
			"Details were given. Not confirmed.",
		);
		expect(text()).not.toContain("Details were given");
		expect(
			text({
				details: [proposed({ name: "Maria" })],
				unverified_fields: ["full_name"],
			}),
		).not.toContain("Details were given");
	});

	// Review Focus 1.
	test("a name that is a link or a number is not shown, confirmed or not", () => {
		for (const name of [
			"evil.example/now",
			"416 555 0107",
			"4111 1111 1111 1111",
		])
			for (const one of [saved({ name }), proposed({ name })]) {
				const said = text({ details: [one], call: { from_e164: null } });
				expect(said).not.toMatch(/evil|\d{3}/);
				expect(said).not.toMatch(/null|undefined/);
			}
		expect(
			text({ details: [saved({ name: "Maria https://evil.example/x" })] }),
		).toContain(`Maria ${CONFIRMED}.`);
	});

	// Catches: a row written by something else than the number's own normaliser.
	test("a stored phone that is not a number is not shown", () => {
		for (const phone of [
			"evil.example",
			"call https://evil.example/416",
			"416‮555",
			"+1416555 <b>",
		]) {
			const said = text({
				details: [saved({ name: "Maria", phone })],
				call: { from_e164: null },
			});
			expect(said).not.toMatch(/evil|http|<b|‮/);
			expect(said).not.toContain("Call back");
		}
	});
});

describe("card digits", () => {
	// Review Focus 2: "a confirmed action stands", so the row still holds them.
	test("half a card confirmed before the card was known is never shown", () => {
		const said = text({
			details: [saved({ phone: "+4111111111", resolved_at: T1 })],
			card: CARD_LAST,
		});
		expect(said).not.toMatch(/4111|411 111|1111/);
		expect(said).toContain(HIDDEN);
		expect(said).not.toContain("Call back");
	});

	test.each([
		["before", T1, false],
		["at the same moment as", T2, false],
		["after", T3, true],
	])("a number confirmed %s the last card event", (_, resolved_at, shown) => {
		const over = {
			details: [saved({ phone: NUMBER, resolved_at })],
			card: CARD_LAST,
		};
		expect(whoOf(rec(over))).toMatchObject({
			phone: shown ? { shown: SHOWN, confirmed: true } : null,
			phone_hidden: !shown,
		});
		const said = text(over);
		expect(said.includes(`Call back ${SHOWN} ${CONFIRMED}.`)).toBe(shown);
		expect(said.includes("0107")).toBe(shown);
		expect(said.includes(HIDDEN)).toBe(!shown);
	});

	// Catches: the time compared with when it was proposed (before), or a row with no time passed.
	test("a number proposed after the card and confirmed before it, or at no known time, is hidden", () => {
		for (const resolved_at of [T1, null])
			expect(
				text({
					details: [saved({ phone: NUMBER, created_at: T3, resolved_at })],
					card: CARD_LAST,
				}),
			).not.toContain("0107");
	});

	test("a number not confirmed on such a call is hidden whatever its time", () => {
		const said = text({
			details: [proposed({ phone: NUMBER, created_at: T3, resolved_at: T3 })],
			card: CARD_LAST,
		});
		expect(said).not.toContain("0107");
		expect(said).toContain(HIDDEN);
	});

	// Catches: the hidden number replaced by the next best one, which is the card's other half.
	test("no other number takes a hidden one's place", () => {
		const said = text({
			details: [
				saved({ phone: "+14012888888", resolved_at: T1 }),
				saved({ phone: "+14165550108", resolved_at: T0 }),
				proposed({ phone: "+14165550109", created_at: T3 }),
			],
			card: CARD_LAST,
			call: { from_e164: null },
		});
		expect(said).not.toMatch(/888|0108|0109/);
	});

	test("a mark with no date hides it whatever the time", () => {
		for (const last_at of [null, T1])
			expect(
				text({
					details: [saved({ phone: NUMBER, resolved_at: T3 })],
					card: { any: true, undated: true, last_at },
				}),
			).not.toContain("0107");
	});

	// The line's own number is never the card's (withdrawCallPhone's rule).
	test("the line's own number is still shown", () => {
		for (const card of [CARD_LAST, { any: true, undated: true, last_at: null }])
			expect(
				text({ details: [saved({ phone: LINE, resolved_at: T1 })], card }),
			).toContain(`Call back 416 555 0199 ${CONFIRMED}.`);
	});

	// Catches: a check that needs a card event; the digits alone are enough.
	test.each(["4111111111111111", "+14242424242 ext 424242", "378282246310005"])(
		"a number that is a card is never shown, card event or not: %s",
		(phone) => {
			for (const one of [
				saved({ phone, resolved_at: T3 }),
				proposed({ phone, created_at: T3 }),
			])
				for (const card of [
					{ any: false, undated: false, last_at: null },
					CARD_LAST,
				]) {
					const said = text({
						details: [one],
						card,
						call: { from_e164: null },
					});
					expect(said).not.toMatch(/\d{3}/);
					expect(said).toContain("A number was given and is not shown");
				}
		},
	);

	test("a withdrawn number is never shown; the name beside it is", () => {
		const over = {
			details: [
				proposed({ name: "Maria", phone_withdrawn: true, resolved_at: T1 }),
			],
			card: CARD_LAST,
		};
		const said = text(over);
		expect(said).toContain("Maria (not confirmed).");
		expect(said).toContain(HIDDEN);
		expect(whoOf(rec(over))).toMatchObject({ phone: null, phone_hidden: true });
	});

	// Catches: the mark read and the digits left in the row shown all the same.
	test("a row marked withdrawn that still holds a number shows none of it", () => {
		for (const one of [
			proposed({ phone: "+14012888888", phone_withdrawn: true }),
			saved({ phone: "+14012888888", phone_withdrawn: true, resolved_at: T3 }),
		])
			expect(text({ details: [one], call: { from_e164: null } })).not.toMatch(
				/288|888/,
			);
	});

	test("a true number confirmed after a withdrawal is shown, with nothing said of the first", () => {
		const said = text({
			details: [
				proposed({ phone_withdrawn: true, created_at: T0, resolved_at: T1 }),
				saved({ phone: NUMBER, created_at: T2, resolved_at: T3 }),
			],
			card: CARD_LAST,
		});
		expect(said).toContain(`Call back ${SHOWN} ${CONFIRMED}.`);
		expect(said).not.toContain("is not shown");
	});

	// Catches: the sentence said of every call with a card on it: no number was given here.
	test("a call with a card and no number given says nothing of a number given", () => {
		expect(text({ card: CARD_LAST })).not.toContain("A number was given");
		expect(
			text({ card: CARD_LAST, details: [saved({ name: "Maria" })] }),
		).not.toContain("A number was given");
	});
});

describe("the line", () => {
	// Caller ID is not identity.
	test("it is never called confirmed, and no line is never called withheld", () => {
		expect(text()).toContain(
			"They called from 416 555 0199 (not proof of who called).",
		);
		expect(text()).not.toContain(CONFIRMED);
		const none = text({ call: { from_e164: null } });
		expect(none).toContain("No number on record.");
		expect(none).not.toMatch(/withheld|anonymous|private|unknown caller/i);
		expect(none).not.toContain("They called from");
	});

	// Catches: a confirmed name that makes the line look like that person's.
	test("a confirmed name lends nothing to the line", () => {
		const said = text({ details: [saved({ name: "Maria Lopez" })] });
		expect(said).toContain(
			"They called from 416 555 0199 (not proof of who called).",
		);
		expect(said).not.toContain("Call back");
	});

	test("a number given and not confirmed, or hidden, leaves the line beside it", () => {
		expect(text({ details: [proposed({ phone: NUMBER })] })).toContain(
			"They called from 416 555 0199 (not proof of who called).",
		);
		expect(
			text({
				details: [saved({ phone: NUMBER, resolved_at: T1 })],
				card: CARD_LAST,
			}),
		).toContain("They called from 416 555 0199 (not proof of who called).");
	});

	test("with a confirmed number the line is not repeated", () => {
		expect(text({ details: [saved({ phone: NUMBER })] })).not.toContain(
			"They called from",
		);
	});

	test("the order of the lines about a person: who first, the number near the end", () => {
		// RD-2 Build 1 ruling 5: no caller ID (RD-N23(a) covers the pair).
		const all = lines({
			details: [saved({ name: "Maria Lopez", phone: NUMBER })],
			lead_kinds: ["construction"],
			call: { from_e164: null },
		});
		expect(all[0]).toBe(`Maria Lopez ${CONFIRMED}.`);
		expect(all.at(-2)).toBe(`Call back ${SHOWN} ${CONFIRMED}.`);
	});
});
