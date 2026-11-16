import { describe, expect, it } from "vitest";
import {
	classifyInbound,
	EVENT_KINDS,
	HELP_KEYWORDS,
	isAddressUnusable,
	isOptedOut,
	STOP_KEYWORDS,
	stopMet,
} from "../../../../src/domain/automations/engine/stops.js";
import { STOP_CONDITIONS } from "../../../../src/domain/automations/index.js";
import {
	addMs,
	distinctTriggers,
	event,
	hours,
	NOW,
	type Obj,
	OTHER_SUBJECT_ID,
	owned,
	PHONE_A,
	PHONE_B,
	SUBJECT_ID,
} from "./fixtures.js";

/*
 * stops.ts (spec E-04, E-14; registry `stop_conditions`):
 *   STOP_KEYWORDS = ["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "REVOKE",
 *     "OPTOUT"]
 *   HELP_KEYWORDS = ["HELP", "INFO"]   (both frozen, in this order; coordinator's rulings
 *     2026-11-16 (ruling 2, then S3), marked for the owner and counsel to check: more
 *     opt-out words send less)
 *   EVENT_KINDS = [...STOP_CONDITIONS, "inbound_message", "opt_in",
 *     "owner_cleared_opt_out", "owner_console_opt_out"] (frozen)
 *   classifyInbound(text: unknown): "stop" | "stop_uncertain" | "help" | "other"
 *     NFKC, format characters (\p{Cf}) removed; split into words at whitespace, each word
 *     without its leading and trailing punctuation and symbols, case folded. "stop" when
 *     the words joined with the whitespace collapsed equal an opt-out keyword ("OPT OUT",
 *     "STOP ALL"), or the message is only opt-out keywords ("STOP STOP"); "help" when the
 *     collapsed words equal a help keyword; "stop_uncertain" when the message has at most
 *     6 words and one of them (or adjacent words collapsed) is an opt-out keyword ("please
 *     stop", "please don't stop sending"); otherwise "other": never a substring match
 *     ("stopping"), and a longer message containing a keyword is other. Full-width and
 *     mathematical forms of Latin letters are the same letters after NFKC; a look-alike
 *     letter of another script (Cyrillic, Greek) is not a Latin letter, so "STO" +
 *     Cyrillic Er is other. (Coordinator's ruling S3; stops_round2.test.ts.)
 *   isOptedOut({ events: unknown; now: unknown }): boolean
 *     true when any STOP (kind stop_keyword, kind opt_out, or an inbound_message whose
 *     text classifies "stop") is not cleared by a LATER opt_in for the same address
 *     (null matches null) recorded at or before now. A STOP blocks every address of the
 *     contact. Malformed events or now: true (fail closed).
 *   isAddressUnusable({ address: unknown; events: unknown }): boolean
 *     true when an invalid_number_or_bounce event names this address or no address.
 *     Malformed events: true.
 *   stopMet({ trigger_id, subject_id, started_at, events }: unknown): StopCondition | null
 *     the FIRST of the trigger's registry stop_conditions met, in registry order, never
 *     one of the four global ones (stop_keyword, opt_out, invalid_number_or_bounce,
 *     contact_deleted: the decision handles those for every function). An event counts
 *     only when strictly after started_at, except complaint_open, which counts whenever
 *     it is on record (the caller passes only open complaints). "reply" is met by kinds
 *     reply and inbound_message; "inbound_contact" by inbound_contact, reply and
 *     inbound_message. Record-state kinds (appointment_cancelled, appointment_moved,
 *     appointment_completed, job_cancelled, hold_released_or_fulfilled,
 *     owner_marked_lost, lead_won, invoice_paid_or_disputed, owner_acknowledged,
 *     sequence_finished) count only for the same subject_id, or when subject_id is
 *     absent or null, except owner_acknowledged, which counts only for the same
 *     subject_id (ruling A3); every other kind is about the contact.
 * An event: { kind, at, address?, subject_id?, text? }.
 */

const BEFORE = addMs(NOW, -hours(5));
const START = addMs(NOW, -hours(3));
const AFTER = addMs(NOW, -hours(1));

describe("stops: STOP and HELP classification (E-14)", () => {
	it("E-14: lists exactly the ruled keywords, frozen: eight opt-out words and two help words", () => {
		expect([...STOP_KEYWORDS]).toEqual([
			"STOP",
			"STOPALL",
			"UNSUBSCRIBE",
			"CANCEL",
			"END",
			"QUIT",
			"REVOKE",
			"OPTOUT",
		]);
		expect([...HELP_KEYWORDS]).toEqual(["HELP", "INFO"]);
		expect(Object.isFrozen(STOP_KEYWORDS)).toBe(true);
		expect(Object.isFrozen(HELP_KEYWORDS)).toBe(true);
	});

	it("E-14: STOP in any case, with surrounding whitespace or punctuation, is a stop", () => {
		for (const text of [
			"STOP",
			"stop",
			"Stop",
			"sToP",
			"  stop  ",
			"\tSTOP\n",
			"STOP.",
			"Stop!",
			"stop!!!",
			"'stop'",
			'"STOP"',
			"(stop)",
			"...stop?",
			"\u{a0}STOP\u{3000}",
		])
			expect(classifyInbound(text), JSON.stringify(text)).toBe("stop");
	});

	it("E-14: STOP written in full-width or mathematical letters, or with invisible characters inside, is a stop", () => {
		for (const text of [
			"\u{ff33}\u{ff34}\u{ff2f}\u{ff30}",
			"\u{ff53}\u{ff54}\u{ff4f}\u{ff50}",
			"\u{1d412}\u{1d413}\u{1d40e}\u{1d40f}",
			"ST\u{200b}OP",
			"S\u{ad}TOP",
			"\u{feff}STOP",
			"STO\u{2060}P",
		])
			expect(classifyInbound(text), JSON.stringify(text)).toBe("stop");
	});

	it("E-14: STOP inside another word is not the keyword; a short sentence with STOP is uncertain; spaced or repeated STOP is a stop (ruling S3)", () => {
		for (const text of [
			"stopping",
			"nonstop",
			"unstoppable",
			"STOPS",
			"S.T.O.P",
			"",
			"   ",
		])
			expect(classifyInbound(text), JSON.stringify(text)).toBe("other");
		for (const text of [
			"please don't stop sending",
			"stop sending me these",
			"don't stop",
			"bus stop at 5",
		])
			expect(classifyInbound(text), JSON.stringify(text)).toBe(
				"stop_uncertain",
			);
		for (const text of ["S T O P", "stop stop"])
			expect(classifyInbound(text), JSON.stringify(text)).toBe("stop");
	});

	it("E-14: HELP alone is help; help inside a sentence is not", () => {
		for (const text of [
			"HELP",
			"help",
			" Help? ",
			"help!",
			"\u{ff28}\u{ff25}\u{ff2c}\u{ff30}",
		])
			expect(classifyInbound(text), JSON.stringify(text)).toBe("help");
		for (const text of ["help me", "can you help", "helpful", "HELPSTOP"])
			expect(classifyInbound(text), JSON.stringify(text)).toBe("other");
		/* Ruling S3: a short message with an opt-out word is uncertain, HELP or not. */
		expect(classifyInbound("stop help")).toBe("stop_uncertain");
	});

	it("E-14: each of the six opt-out words alone is a stop, in any case, with surrounding whitespace or punctuation", () => {
		for (const word of [
			"STOP",
			"STOPALL",
			"UNSUBSCRIBE",
			"CANCEL",
			"END",
			"QUIT",
		]) {
			const lower = word.toLowerCase();
			const title = word.charAt(0) + lower.slice(1);
			for (const text of [
				word,
				lower,
				title,
				`${title}.`,
				` ${lower}!! `,
				`\t${word}?\n`,
				`"${lower}"`,
				`(${word})`,
				`...${title}!`,
			])
				expect(classifyInbound(text), JSON.stringify(text)).toBe("stop");
		}
	});

	it("E-14: each of the two help words alone is help, in any case, with surrounding whitespace or punctuation", () => {
		for (const word of ["HELP", "INFO"]) {
			const lower = word.toLowerCase();
			const title = word.charAt(0) + lower.slice(1);
			for (const text of [
				word,
				lower,
				title,
				`${title}?`,
				` ${lower}!! `,
				`'${word}'`,
			])
				expect(classifyInbound(text), JSON.stringify(text)).toBe("help");
		}
	});

	it("E-14: an opt-out or help word inside another word is not the keyword; in a short sentence an opt-out word is uncertain; only opt-out words is a stop (ruling S3)", () => {
		for (const text of [
			"cancelled",
			"weekend",
			"ending",
			"quitting",
			"UNSUBSCRIBED",
			"more info",
			"info please",
			"information",
		])
			expect(classifyInbound(text), JSON.stringify(text)).toBe("other");
		for (const text of [
			"please cancel my appointment",
			"can I cancel?",
			"the end",
			"END OF MESSAGE",
			"quit it",
			"unsubscribe me",
			"stopall now",
		])
			expect(classifyInbound(text), JSON.stringify(text)).toBe(
				"stop_uncertain",
			);
		for (const text of ["STOP CANCEL", "QUIT END"])
			expect(classifyInbound(text), JSON.stringify(text)).toBe("stop");
	});

	it("E-14: a look-alike written with letters of another script is not a keyword", () => {
		for (const text of [
			"STO\u{420}",
			"\u{405}TOP",
			"\u{421}\u{422}\u{41e}\u{420}",
			"\u{415}ND",
			"QUI\u{3a4}",
			"H\u{395}LP",
			"\u{399}NFO",
			"\u{441}ancel",
			"st\u{43e}p",
		])
			expect(classifyInbound(text), JSON.stringify(text)).toBe("other");
	});

	it("E-14: anything that is not a string is other, and nothing throws", () => {
		for (const text of [null, undefined, 1, ["STOP"], { text: "STOP" }, true])
			expect(classifyInbound(text)).toBe("other");
	});
});

describe("stops: after STOP nothing is sent until a recorded opt-in (E-04, E-14)", () => {
	it("E-04: lists the event kinds: the registry's stop conditions plus inbound_message, opt_in and the owner's two opt-out acts", () => {
		expect([...EVENT_KINDS]).toEqual([
			...STOP_CONDITIONS,
			"inbound_message",
			"opt_in",
			"owner_cleared_opt_out",
			"owner_console_opt_out",
		]);
		expect(Object.isFrozen(EVENT_KINDS)).toBe(true);
	});

	it("E-04: no events, no opt-out", () => {
		expect(isOptedOut({ events: [], now: NOW })).toBe(false);
		expect(isOptedOut({ events: [event("reply", AFTER)], now: NOW })).toBe(
			false,
		);
	});

	it("E-14: a STOP keyword, an opt-out, or an inbound message reading STOP each opt the contact out, whenever they happened", () => {
		for (const e of [
			event("stop_keyword", BEFORE, { address: PHONE_A }),
			event("opt_out", "2020-01-01T00:00:00.000Z", { address: PHONE_A }),
			event("inbound_message", AFTER, { address: PHONE_A, text: "Stop." }),
			event("inbound_message", AFTER, {
				address: PHONE_A,
				text: "\u{ff33}\u{ff34}\u{ff2f}\u{ff30}",
			}),
			event("stop_keyword", AFTER),
		])
			expect(isOptedOut({ events: [e], now: NOW }), JSON.stringify(e)).toBe(
				true,
			);
		expect(
			isOptedOut({
				events: [
					event("inbound_message", AFTER, {
						address: PHONE_A,
						text: "please don't stop sending",
					}),
				],
				now: NOW,
			}),
		).toBe(false);
	});

	it("E-14: a later opt-in for the same address clears the STOP; an opt-in for another address, an earlier one or a future one does not", () => {
		const stop = event("stop_keyword", START, { address: PHONE_A });
		expect(
			isOptedOut({
				events: [stop, event("opt_in", AFTER, { address: PHONE_A })],
				now: NOW,
			}),
		).toBe(false);
		expect(
			isOptedOut({
				events: [event("opt_in", AFTER, { address: PHONE_A }), stop],
				now: NOW,
			}),
		).toBe(false);
		expect(
			isOptedOut({
				events: [stop, event("opt_in", AFTER, { address: PHONE_B })],
				now: NOW,
			}),
		).toBe(true);
		expect(
			isOptedOut({
				events: [stop, event("opt_in", BEFORE, { address: PHONE_A })],
				now: NOW,
			}),
		).toBe(true);
		expect(
			isOptedOut({
				events: [stop, event("opt_in", START, { address: PHONE_A })],
				now: NOW,
			}),
		).toBe(true);
		expect(
			isOptedOut({
				events: [
					stop,
					event("opt_in", addMs(NOW, hours(1)), { address: PHONE_A }),
				],
				now: NOW,
			}),
		).toBe(true);
		expect(
			isOptedOut({
				events: [
					stop,
					event("opt_in", AFTER, { address: PHONE_A }),
					event("opt_out", NOW, { address: PHONE_A }),
				],
				now: NOW,
			}),
		).toBe(true);
	});

	it("E-04: a STOP from one number of a contact with two numbers opts the whole contact out until that number opts in", () => {
		const stopB = event("stop_keyword", START, { address: PHONE_B });
		expect(isOptedOut({ events: [stopB], now: NOW })).toBe(true);
		expect(
			isOptedOut({
				events: [stopB, event("opt_in", AFTER, { address: PHONE_A })],
				now: NOW,
			}),
		).toBe(true);
		expect(
			isOptedOut({
				events: [stopB, event("opt_in", AFTER, { address: PHONE_B })],
				now: NOW,
			}),
		).toBe(false);
	});

	it("E-04: malformed events or an invalid clock count as opted out (fail closed), and nothing throws", () => {
		for (const events of [
			null,
			undefined,
			"STOP",
			{},
			[null],
			[event("stop_keyword", "not a date")],
			[event("__proto__", AFTER)],
			[event("constructor", AFTER)],
			[{ at: AFTER }],
			[event("reply", AFTER, { address: 7 })],
			[Object.create(event("reply", AFTER)) as Obj],
		])
			expect(isOptedOut({ events, now: NOW }), JSON.stringify(events)).toBe(
				true,
			);
		expect(isOptedOut({ events: [], now: "garbage" })).toBe(true);
		expect(() => isOptedOut(null as never)).not.toThrow();
	});
});

describe("stops: unusable addresses (E-15, the pure part)", () => {
	it("E-15: an invalid number or hard bounce marks that address unusable, for good; another address is not", () => {
		const bounce = event(
			"invalid_number_or_bounce",
			"2025-01-01T00:00:00.000Z",
			{ address: PHONE_A },
		);
		expect(isAddressUnusable({ address: PHONE_A, events: [bounce] })).toBe(
			true,
		);
		expect(isAddressUnusable({ address: PHONE_B, events: [bounce] })).toBe(
			false,
		);
		expect(isAddressUnusable({ address: PHONE_A, events: [] })).toBe(false);
		expect(
			isAddressUnusable({
				address: PHONE_B,
				events: [event("invalid_number_or_bounce", AFTER)],
			}),
		).toBe(true);
		expect(isAddressUnusable({ address: PHONE_A, events: "x" })).toBe(true);
		expect(
			isAddressUnusable({ address: PHONE_A, events: [event("nope", AFTER)] }),
		).toBe(true);
	});
});

describe("stops: the trigger's stop conditions (registry)", () => {
	const met = (trigger_id: string, events: unknown, subject_id = SUBJECT_ID) =>
		stopMet({ trigger_id, subject_id, started_at: START, events });

	it("stops each outbound trigger on each of its own non-global conditions, recorded after it started", () => {
		const GLOBAL = [
			"stop_keyword",
			"opt_out",
			"invalid_number_or_bounce",
			"contact_deleted",
		];
		let checked = 0;
		for (const [id, { trigger }] of distinctTriggers()) {
			for (const condition of trigger.stop_conditions) {
				if (GLOBAL.includes(condition)) continue;
				checked++;
				/* Ruling A3: an acknowledgement counts only for the same subject. */
				expect(met(id, [event(condition, AFTER)]), `${id} ${condition}`).toBe(
					condition === "owner_acknowledged" ? null : condition,
				);
				expect(
					met(id, [event(condition, AFTER, { subject_id: SUBJECT_ID })]),
					`${id} ${condition}`,
				).toBe(condition);
			}
			expect(met(id, []), id).toBeNull();
		}
		expect(checked).toBeGreaterThan(100);
	});

	it("never returns a global condition: STOP, opt-out, bounce and erasure are the decision's, for every function", () => {
		for (const [id] of distinctTriggers())
			for (const kind of [
				"stop_keyword",
				"opt_out",
				"invalid_number_or_bounce",
				"contact_deleted",
			])
				expect(
					met(id, [event(kind, AFTER, { address: PHONE_A })]),
					`${id} ${kind}`,
				).toBeNull();
	});

	it("ignores conditions a trigger does not list (a complaint does not stop the missed-call text; 18 does not stop on a reply)", () => {
		expect(owned("missed_call").trigger.stop_conditions).not.toContain(
			"complaint_open",
		);
		expect(met("missed_call", [event("complaint_open", AFTER)])).toBeNull();
		expect(owned("job_event_sendable").trigger.stop_conditions).not.toContain(
			"reply",
		);
		expect(met("job_event_sendable", [event("reply", AFTER)])).toBeNull();
		expect(
			met("review_after_completion", [event("lead_won", AFTER)]),
		).toBeNull();
	});

	it("counts an event only when it is strictly after the trigger started; complaint_open counts whenever it is on record", () => {
		expect(met("estimate_day_2_5_10", [event("reply", BEFORE)])).toBeNull();
		expect(met("estimate_day_2_5_10", [event("reply", START)])).toBeNull();
		expect(met("estimate_day_2_5_10", [event("reply", addMs(START, 1))])).toBe(
			"reply",
		);
		expect(
			met("estimate_day_2_5_10", [
				event("complaint_open", "2020-05-05T00:00:00.000Z"),
			]),
		).toBe("complaint_open");
	});

	it("treats any inbound message as a reply and as inbound contact; a reply is inbound contact", () => {
		expect(
			met("estimate_day_2_5_10", [
				event("inbound_message", AFTER, { text: "thanks" }),
			]),
		).toBe("reply");
		const inboundOnly = met("new_lead_not_reached", [
			event("inbound_contact", AFTER),
		]);
		expect(inboundOnly).toBe("inbound_contact");
		const conditions = owned("new_lead_not_reached").trigger.stop_conditions;
		expect(conditions.indexOf("reply")).toBeLessThan(
			conditions.indexOf("inbound_contact"),
		);
		expect(met("new_lead_not_reached", [event("reply", AFTER)])).toBe("reply");
		expect(
			met("new_lead_not_reached", [
				event("inbound_message", AFTER, { text: "HELP" }),
			]),
		).toBe("reply");
	});

	it("returns the first met condition in the registry's order", () => {
		for (const [id, { trigger }] of distinctTriggers()) {
			const conditions = trigger.stop_conditions.filter(
				(c) =>
					![
						"stop_keyword",
						"opt_out",
						"invalid_number_or_bounce",
						"contact_deleted",
					].includes(c),
			);
			if (conditions.length < 2) continue;
			const reversed = [...conditions].reverse().map((c) => event(c, AFTER));
			/* Ruling A3: an acknowledgement naming no subject is no acknowledgement. */
			expect(met(id, reversed), id).toBe(
				conditions.find((c) => c !== "owner_acknowledged"),
			);
			const scoped = [...conditions]
				.reverse()
				.map((c) => event(c, AFTER, { subject_id: SUBJECT_ID }));
			expect(met(id, scoped), id).toBe(conditions[0]);
		}
		const both = [event("complaint_open", AFTER), event("declined", AFTER)];
		const order = owned("estimate_day_2_5_10").trigger.stop_conditions;
		expect(met("estimate_day_2_5_10", both)).toBe(
			order.indexOf("declined") < order.indexOf("complaint_open")
				? "declined"
				: "complaint_open",
		);
	});

	it("scopes record-state events to their subject: a cancelled other appointment does not stop this one's reminder", () => {
		const cancelledOther = event("appointment_cancelled", AFTER, {
			subject_id: OTHER_SUBJECT_ID,
		});
		expect(met("reminder_before_visit", [cancelledOther])).toBeNull();
		expect(
			met("reminder_before_visit", [cancelledOther], OTHER_SUBJECT_ID),
		).toBe("appointment_cancelled");
		expect(
			met("reminder_before_visit", [
				event("appointment_cancelled", AFTER, { subject_id: null }),
			]),
		).toBe("appointment_cancelled");
		expect(
			met("owner_alert", [
				event("owner_acknowledged", AFTER, { subject_id: OTHER_SUBJECT_ID }),
			]),
		).toBeNull();
		expect(
			met("owner_alert", [
				event("owner_acknowledged", AFTER, { subject_id: SUBJECT_ID }),
			]),
		).toBe("owner_acknowledged");
	});

	it("keeps contact-level events contact-wide: a reply or a booking about another record still stops the sequence", () => {
		expect(
			met("no_show_rebook", [
				event("booked", AFTER, { subject_id: OTHER_SUBJECT_ID }),
			]),
		).toBe("booked");
		expect(
			met("estimate_day_2_5_10", [
				event("reply", AFTER, { subject_id: OTHER_SUBJECT_ID }),
			]),
		).toBe("reply");
		expect(
			met("review_after_completion", [
				event("complaint_open", AFTER, { subject_id: OTHER_SUBJECT_ID }),
			]),
		).toBe("complaint_open");
	});

	it("an unknown trigger has no stops to report", () => {
		for (const id of ["__proto__", "constructor", "nope", 1])
			expect(
				stopMet({
					trigger_id: id,
					subject_id: SUBJECT_ID,
					started_at: START,
					events: [],
				}),
			).toBeNull();
	});
});
