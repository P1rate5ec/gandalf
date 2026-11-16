import { describe, expect, it } from "vitest";
import {
	classifyInbound,
	isOptedOut,
	isOptOutUncertain,
	stopMet,
} from "../../../../src/domain/automations/engine/stops.js";
import {
	addMs,
	event,
	hours,
	NOW,
	OTHER_SUBJECT_ID,
	PHONE_A,
	PHONE_B,
	SUBJECT_ID,
} from "./fixtures.js";

/*
 * stops.ts, second round (coordinator's rulings S1, S3 and A3 of 2026-11-16, after the
 * security review; stops.test.ts states the rest):
 *   S1: the text of every inbound event kind (inbound_message, reply, inbound_contact) is
 *     classified; a "stop" there is an opt-out exactly like one in inbound_message.
 *   S3: STOP_KEYWORDS gains REVOKE and OPTOUT; whitespace inside the message is collapsed
 *     before matching ("OPT OUT", "STOP ALL"); a message of only opt-out keywords
 *     ("STOP STOP") is a stop. classifyInbound may return "stop_uncertain": at most 6
 *     words, one of them (or adjacent words collapsed) an opt-out keyword, and not a
 *     keyword-only message. Longer messages stay other; look-alikes stay other.
 *   isOptOutUncertain({ events: unknown; now: unknown }): boolean
 *     true when an inbound event's text classifies "stop_uncertain" and no LATER event
 *     for the same address (null matches null) recorded at or before now clears it:
 *     kind opt_in, or kind owner_cleared_opt_out (the owner cleared it in the console;
 *     since ruling N5, round 3, only one naming the message's id in clears_event_id).
 *     owner_cleared_opt_out never clears a real STOP. Malformed events or now: true.
 *   A3: an owner_acknowledged event counts only for the same subject_id (one naming no
 *     subject is no acknowledgement).
 */

const BEFORE = addMs(NOW, -hours(5));
const START = addMs(NOW, -hours(3));
const AFTER = addMs(NOW, -hours(1));

describe("stops, round 2: the opt-out words (ruling S3)", () => {
	it("S3: REVOKE and OPTOUT alone are stops, in any case, with surrounding whitespace or punctuation", () => {
		for (const word of ["REVOKE", "OPTOUT"]) {
			const lower = word.toLowerCase();
			const title = word.charAt(0) + lower.slice(1);
			for (const text of [
				word,
				lower,
				title,
				`${title}.`,
				` ${lower}!! `,
				`"${word}"`,
			])
				expect(classifyInbound(text), JSON.stringify(text)).toBe("stop");
		}
	});

	it("S3: whitespace inside the message is collapsed before matching: OPT OUT, STOP ALL and spaced-out letters are stops", () => {
		for (const text of [
			"OPT OUT",
			"opt out",
			"Opt  Out.",
			"opt\tout",
			"STOP ALL",
			"stop all!",
			"Stop\nAll",
			"un subscribe",
			"S T O P",
			"q u i t",
		])
			expect(classifyInbound(text), JSON.stringify(text)).toBe("stop");
	});

	it("S3: a message that is only opt-out keywords, repeated or mixed, is a stop", () => {
		for (const text of [
			"STOP STOP",
			"stop. stop!",
			"QUIT QUIT QUIT",
			"STOP CANCEL",
			"opt out stop",
			"Unsubscribe, stop.",
			Array.from({ length: 40 }, () => "STOP").join(" "),
		])
			expect(classifyInbound(text), JSON.stringify(text)).toBe("stop");
	});

	it("S3: a short message (at most six words) with an opt-out word as a whole word is stop_uncertain", () => {
		for (const text of [
			"please stop",
			"stop texting me",
			"please don't stop sending",
			"Stop, please.",
			"REVOKE my consent",
			"please opt out",
			"I said END",
			"stop all of this",
			"please stop sending me these texts",
		])
			expect(classifyInbound(text), JSON.stringify(text)).toBe(
				"stop_uncertain",
			);
	});

	it("S3: seven words or more stay other, as does a keyword inside another word; six words is the limit", () => {
		expect(classifyInbound("please stop sending me these texts")).toBe(
			"stop_uncertain",
		);
		for (const text of [
			"please stop sending me these texts now",
			"I want you to stop texting me now",
			"stopping by tomorrow to drop the keys",
			"the bus stopped",
			"we are ending soon",
			"information please",
		])
			expect(classifyInbound(text), JSON.stringify(text)).toBe("other");
	});

	it("S3: a look-alike in another script is other, alone or in a short sentence; the same in Latin letters is not", () => {
		expect(classifyInbound("please stop")).toBe("stop_uncertain");
		expect(classifyInbound("OPTOUT")).toBe("stop");
		for (const text of [
			"please st\u{43e}p",
			"R\u{415}VOKE",
			"OPT\u{41e}UT",
			"\u{41e}PT OUT",
			"\u{405}TOP \u{405}TOP",
			"\u{405}TOP texting me",
		])
			expect(classifyInbound(text), JSON.stringify(text)).toBe("other");
	});
});

describe("stops, round 2: every inbound kind's text is read (ruling S1)", () => {
	it("S1: a STOP in a reply or an inbound contact opts the contact out exactly like one in an inbound message", () => {
		for (const kind of ["reply", "inbound_contact", "inbound_message"])
			for (const text of ["STOP", "revoke", "opt out", "Stop stop"]) {
				const e = event(kind, AFTER, { address: PHONE_A, text });
				expect(isOptedOut({ events: [e], now: NOW }), `${kind} ${text}`).toBe(
					true,
				);
			}
		const cleared = [
			event("reply", START, { address: PHONE_B, text: "STOP" }),
			event("opt_in", AFTER, { address: PHONE_B }),
		];
		expect(isOptedOut({ events: cleared, now: NOW })).toBe(false);
		expect(
			isOptedOut({
				events: [
					event("reply", AFTER, { address: PHONE_A, text: "please stop" }),
				],
				now: NOW,
			}),
		).toBe(false);
	});
});

describe("stops, round 2: an uncertain STOP holds sends until cleared (ruling S3)", () => {
	const uncertain = (
		kind = "inbound_message",
		address: string | null = PHONE_A,
	) => event(kind, START, { address, text: "please stop", id: "msg-1" });
	/* Ruling N5 (round 3): the owner's clearing names the message it clears. */
	const naming = (kind: string): Record<string, string> =>
		kind === "owner_cleared_opt_out" ? { clears_event_id: "msg-1" } : {};

	it("S3: an uncertain STOP in any inbound kind holds; nothing, a clear STOP or other words do not count as uncertain", () => {
		for (const kind of ["reply", "inbound_contact", "inbound_message"])
			expect(
				isOptOutUncertain({ events: [uncertain(kind)], now: NOW }),
				kind,
			).toBe(true);
		for (const events of [
			[],
			[event("reply", AFTER, { address: PHONE_A, text: "thanks" })],
			[event("inbound_message", AFTER, { address: PHONE_A, text: "STOP" })],
			[event("stop_keyword", AFTER, { address: PHONE_A })],
			[
				event("inbound_message", AFTER, {
					address: PHONE_A,
					text: "please stop sending me these texts now",
				}),
			],
		])
			expect(
				isOptOutUncertain({ events, now: NOW }),
				JSON.stringify(events),
			).toBe(false);
	});

	it("S3: it is cleared by a later opt-in or a later owner clearing for its address, recorded by now; not by one for another address, an earlier one or a future one", () => {
		for (const kind of ["opt_in", "owner_cleared_opt_out"]) {
			expect(
				isOptOutUncertain({
					events: [
						uncertain(),
						event(kind, AFTER, { address: PHONE_A, ...naming(kind) }),
					],
					now: NOW,
				}),
				kind,
			).toBe(false);
			for (const clear of [
				event(kind, AFTER, { address: PHONE_B, ...naming(kind) }),
				event(kind, BEFORE, { address: PHONE_A, ...naming(kind) }),
				event(kind, START, { address: PHONE_A, ...naming(kind) }),
				event(kind, addMs(NOW, hours(1)), {
					address: PHONE_A,
					...naming(kind),
				}),
			])
				expect(
					isOptOutUncertain({ events: [uncertain(), clear], now: NOW }),
					`${kind} ${JSON.stringify(clear)}`,
				).toBe(true);
		}
	});

	it("S3: the owner's clearing never clears a real STOP", () => {
		for (const stop of [
			event("stop_keyword", START, { address: PHONE_A }),
			event("reply", START, { address: PHONE_A, text: "STOP" }),
			event("opt_out", START, { address: PHONE_A }),
		]) {
			const events = [
				stop,
				event("owner_cleared_opt_out", AFTER, { address: PHONE_A }),
			];
			expect(isOptedOut({ events, now: NOW }), JSON.stringify(stop)).toBe(true);
			expect(isOptOutUncertain({ events, now: NOW })).toBe(false);
		}
	});

	it("S3: malformed events or an invalid clock count as uncertain (fail closed), and nothing throws", () => {
		for (const events of [null, "x", [null], [event("nope", AFTER)]])
			expect(isOptOutUncertain({ events, now: NOW })).toBe(true);
		expect(isOptOutUncertain({ events: [], now: "garbage" })).toBe(true);
		expect(() => isOptOutUncertain(null as never)).not.toThrow();
	});
});

describe("stops, round 2: an acknowledgement is about one emergency (ruling A3)", () => {
	const met = (events: unknown) =>
		stopMet({
			trigger_id: "owner_alert",
			subject_id: SUBJECT_ID,
			started_at: START,
			events,
		});

	it("A3: an acknowledgement naming no subject, or another, does not stop the alert; one naming this emergency does", () => {
		const noSubject = event("owner_acknowledged", AFTER);
		expect(met([noSubject])).toBeNull();
		expect(
			met([event("owner_acknowledged", AFTER, { subject_id: null })]),
		).toBeNull();
		expect(
			met([
				event("owner_acknowledged", AFTER, { subject_id: OTHER_SUBJECT_ID }),
			]),
		).toBeNull();
		expect(
			met([event("owner_acknowledged", AFTER, { subject_id: SUBJECT_ID })]),
		).toBe("owner_acknowledged");
	});
});
