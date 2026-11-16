import { describe, expect, it } from "vitest";
import {
	addMs,
	at,
	basisOf,
	consentRecord,
	event,
	expectedKey,
	happyInput,
	historyRecord,
	type Json,
	minutes,
	NOW,
	type Obj,
	OWNER_CONTACT_ID,
	OWNER_PHONE,
	outboundTriggerIds,
	PHONE_A,
	PHONE_B,
	run,
	SUBJECT_ID,
} from "./fixtures.js";

/*
 * decide.ts, third round: the coordinator's rulings of 2026-11-16 after the second
 * security pass (decide.test.ts and decide_round2.test.ts state the rest).
 *   N3  for the owner alert, only events carrying the owner's own address (the
 *       candidate's contact address) are read strictly: a malformed one still gives
 *       invalid_input, since it might have been a console opt-out. A malformed event that
 *       matches only by subject (a customer's address, no address, or an address that is
 *       not text) is ignored. A well-formed owner_acknowledged naming the emergency still
 *       stops the retries, whatever address it carries.
 *   N4  for the owner alert, absent or null `events` or `history` is read as an empty
 *       list and the alert still sends (or waits until due); the audit then carries
 *       `unbounded: true`. Every decision's audit carries `unbounded`: false unless the
 *       owner alert was decided without a readable events list or without a readable
 *       history list; always false for customer triggers and for decisions naming no
 *       trigger.
 *   N5  an owner_cleared_opt_out lifts an uncertain STOP's hold, and lets consent from
 *       before it stand, only when its clears_event_id names that message's id.
 */

const AGO = addMs(NOW, -minutes(10));

const keyOf = (input: Obj): string =>
	expectedKey({
		trigger_id: String(input.trigger_id),
		contact_id: String(at(input, "candidate", "contact").id),
		subject_id: String(at(input, "candidate", "subject").id),
		occurrence: String(at(input, "candidate").occurrence),
	});

function attemptRow(n: number): Obj {
	return historyRecord({
		idempotency_key: expectedKey({
			trigger_id: "owner_alert",
			contact_id: OWNER_CONTACT_ID,
			subject_id: SUBJECT_ID,
			occurrence: `attempt_${n}`,
		}),
		trigger_id: "owner_alert",
		contact_id: OWNER_CONTACT_ID,
		subject_id: SUBJECT_ID,
		address: OWNER_PHONE,
		at: addMs(NOW, -minutes(5 * (6 - n))),
		status: "sent",
		purpose: "owner_alert",
	});
}

function alert(events: Json[] = []): Obj {
	const input = happyInput("owner_alert");
	input.events = events;
	return input;
}

/** Malformed events naming the emergency, with a customer's address or none. */
const SUBJECT_ONLY_GARBAGE: Array<[string, Json]> = [
	[
		"unknown kind",
		event("nope", AGO, { subject_id: SUBJECT_ID, address: PHONE_A }),
	],
	[
		"text not text",
		event("reply", AGO, { subject_id: SUBJECT_ID, address: PHONE_B, text: 5 }),
	],
	[
		"bad timestamp",
		event("reply", "2026-13-01T00:00:00.000Z", {
			subject_id: SUBJECT_ID,
			address: PHONE_A,
			text: "ok",
		}),
	],
	["no timestamp", { kind: "reply", subject_id: SUBJECT_ID, address: PHONE_A }],
	["kind not text", { kind: 7, at: AGO, subject_id: SUBJECT_ID }],
	[
		"acknowledgement with a bad timestamp",
		event("owner_acknowledged", "yesterday", { subject_id: SUBJECT_ID }),
	],
	[
		"acknowledgement with text not text",
		event("owner_acknowledged", AGO, { subject_id: SUBJECT_ID, text: {} }),
	],
	[
		"console opt-out from a customer's number, malformed",
		event("owner_console_opt_out", AGO, {
			subject_id: SUBJECT_ID,
			address: PHONE_A,
			text: 5,
		}),
	],
	[
		"address not text",
		event("sequence_finished", AGO, { subject_id: SUBJECT_ID, address: 5 }),
	],
];

describe("decide, round 3: the owner alert reads strictly only events from the owner's own number (ruling N3)", () => {
	it("N3: a malformed event naming the emergency with a customer's number, or no number, is ignored; one carrying the owner's own number still fails closed", () => {
		for (const [name, garbage] of SUBJECT_ONLY_GARBAGE) {
			const input = alert([garbage]);
			expect(run(input), name).toMatchObject({
				outcome: "send",
				idempotency_key: keyOf(input),
			});
		}
		const all = alert(SUBJECT_ONLY_GARBAGE.map(([, e]) => e));
		expect(run(all).outcome).toBe("send");
		for (const own of [
			event("nope", AGO, { address: OWNER_PHONE }),
			event("reply", AGO, { address: OWNER_PHONE, text: 5 }),
			event("owner_console_opt_out", "bad", { address: OWNER_PHONE }),
			event("owner_console_opt_out", AGO, {
				address: OWNER_PHONE,
				text: ["x"],
			}),
			event("nope", AGO, { address: OWNER_PHONE, subject_id: SUBJECT_ID }),
		])
			expect(run(alert([own])), JSON.stringify(own)).toMatchObject({
				outcome: "skip",
				reason: "invalid_input",
			});
	});

	it("N3: a well-formed acknowledgement naming this emergency stops the retries, whatever number it carries and whatever malformed events lie beside it", () => {
		for (const extra of [
			{},
			{ address: PHONE_A },
			{ address: null },
			{ address: OWNER_PHONE },
		] as Obj[]) {
			const input = alert([
				event("nope", AGO, { subject_id: SUBJECT_ID, address: PHONE_A }),
				event("owner_acknowledged", AGO, { subject_id: SUBJECT_ID, ...extra }),
				event("owner_acknowledged", "bad", { subject_id: SUBJECT_ID }),
			]);
			expect(run(input), JSON.stringify(extra)).toMatchObject({
				outcome: "skip",
				reason: "stopped",
				audit: { stop: "owner_acknowledged", unbounded: false },
			});
		}
	});
});

describe("decide, round 3: the audit says when the owner alert was decided without its lists (ruling N4)", () => {
	const ABSENT: Array<[string, (input: Obj) => void]> = [
		[
			"events absent",
			(i) => {
				delete i.events;
			},
		],
		[
			"events null",
			(i) => {
				i.events = null;
			},
		],
		[
			"history absent",
			(i) => {
				delete i.history;
			},
		],
		[
			"history null",
			(i) => {
				i.history = null;
			},
		],
		[
			"both absent",
			(i) => {
				delete i.events;
				delete i.history;
			},
		],
		[
			"both null",
			(i) => {
				i.events = null;
				i.history = null;
			},
		],
	];

	it("N4: with events or history absent or null the owner alert still sends, or waits until due, and its audit says unbounded", () => {
		for (const [name, mutate] of ABSENT) {
			const input = alert();
			mutate(input);
			expect(run(input), name).toMatchObject({
				outcome: "send",
				idempotency_key: keyOf(input),
				audit: { unbounded: true },
			});
			const later = alert();
			mutate(later);
			at(later, "candidate").due_at = addMs(NOW, minutes(30));
			expect(run(later), `${name}, not due`).toMatchObject({
				outcome: "defer",
				reason: "not_due",
				audit: { unbounded: true },
			});
		}
		const fourth = alert();
		at(fourth, "candidate").occurrence = "attempt_4";
		delete fourth.history;
		expect(run(fourth)).toMatchObject({
			outcome: "send",
			audit: { unbounded: true },
		});
	});

	it("N4: events or history that is not a list never sends without saying unbounded", () => {
		for (const [key, value] of [
			["events", "x"],
			["events", {}],
			["events", 5],
			["history", "x"],
			["history", {}],
			["history", false],
		] as Array<[string, Json]>) {
			const input = alert();
			input[key] = value;
			const decision = run(input);
			if (decision.outcome === "send")
				expect(decision.audit.unbounded, key).toBe(true);
			else
				expect(decision, `${key} ${JSON.stringify(value)}`).toMatchObject({
					outcome: "skip",
					reason: "invalid_input",
				});
		}
	});

	it("N4: with both lists readable the owner alert's audit says unbounded false, in every outcome", () => {
		const cases: Array<[string, Obj, string]> = [];
		cases.push(["send", alert(), "send"]);
		const notDue = alert();
		at(notDue, "candidate").due_at = addMs(NOW, minutes(30));
		cases.push(["not due", notDue, "defer"]);
		cases.push([
			"acknowledged",
			alert([
				event("owner_acknowledged", AGO, {
					subject_id: SUBJECT_ID,
					address: OWNER_PHONE,
				}),
			]),
			"skip",
		]);
		cases.push([
			"console opt-out",
			alert([event("owner_console_opt_out", AGO, { address: OWNER_PHONE })]),
			"skip",
		]);
		const limit = alert();
		at(limit, "candidate").occurrence = "attempt_4";
		limit.history = [attemptRow(1), attemptRow(2), attemptRow(3)];
		cases.push(["attempt limit", limit, "skip"]);
		const noOwner = alert();
		at(noOwner, "business").owner_alert_addresses = [];
		cases.push(["no owner address", noOwner, "skip"]);
		const badContact = alert();
		at(badContact, "candidate", "contact").id = 5;
		cases.push(["malformed candidate", badContact, "skip"]);
		const off = alert();
		off.switches = {};
		cases.push(["switch off", off, "skip"]);
		for (const [name, input, outcome] of cases) {
			const decision = run(input);
			expect(decision.outcome, name).toBe(outcome);
			expect(decision.audit.unbounded, name).toBe(false);
		}
	});

	it("N4: a customer trigger's audit, and one naming no trigger, always says unbounded false, absent lists included", () => {
		for (const id of outboundTriggerIds().filter(
			(t) => basisOf(t) !== "owner_internal",
		)) {
			expect(run(happyInput(id)).audit.unbounded, id).toBe(false);
			for (const key of ["events", "history"]) {
				const absent = happyInput(id);
				delete absent[key];
				expect(run(absent), `${id} ${key} absent`).toMatchObject({
					outcome: "skip",
					reason: "invalid_input",
					audit: { unbounded: false },
				});
				const nul = happyInput(id);
				nul[key] = null;
				expect(run(nul).audit.unbounded, `${id} ${key} null`).toBe(false);
			}
		}
		const badNow = alert();
		badNow.now = "garbage";
		delete badNow.history;
		const unknown = alert();
		unknown.trigger_id = "no_such_trigger";
		delete unknown.events;
		for (const input of [null, "x", badNow, unknown])
			expect(run(input).audit.unbounded, JSON.stringify(input)).toBe(false);
	});
});

describe("decide, round 3: an owner clearing names the message it clears (ruling N5)", () => {
	const uncertain = (at: string, id: string) =>
		event("reply", at, { address: PHONE_A, text: "please stop", id });
	const clearing = (extra: Obj = {}) =>
		event("owner_cleared_opt_out", "2026-06-01T00:00:00.000Z", {
			address: PHONE_A,
			...extra,
		});

	it("N5: a clearing naming no message, another one, or a real STOP lifts no hold; one naming the message does", () => {
		const message = uncertain("2026-05-01T00:00:00.000Z", "msg-1");
		for (const clear of [
			clearing(),
			clearing({ clears_event_id: "msg-9" }),
			clearing({ clears_event_id: "stop-1" }),
		]) {
			const input = happyInput("review_after_completion");
			/* A real STOP from the other number, since opted back in, carries id stop-1. */
			input.events = [
				event("reply", "2026-04-01T00:00:00.000Z", {
					address: PHONE_B,
					text: "STOP",
					id: "stop-1",
				}),
				event("opt_in", "2026-04-15T00:00:00.000Z", { address: PHONE_B }),
				message,
				clear,
			];
			expect(run(input), JSON.stringify(clear)).toMatchObject({
				outcome: "skip",
				reason: "opt_out_uncertain",
			});
		}
		const second = happyInput("review_after_completion");
		second.events = [
			message,
			uncertain("2026-05-15T00:00:00.000Z", "msg-2"),
			clearing({ clears_event_id: "msg-1" }),
		];
		expect(run(second)).toMatchObject({
			outcome: "skip",
			reason: "opt_out_uncertain",
		});
		const named = happyInput("review_after_completion");
		named.events = [message, clearing({ clears_event_id: "msg-1" })];
		expect(run(named)).toMatchObject({
			outcome: "send",
			audit: { consent_record_id: "consent-1" },
		});
	});

	it("N5: after an opt-in, consent from before the message stands only if the owner's clearing names it", () => {
		const base = (clear: Obj): Obj => {
			const input = happyInput("review_after_completion");
			input.events = [
				uncertain("2026-05-01T00:00:00.000Z", "msg-1"),
				event("opt_in", "2026-05-20T00:00:00.000Z", { address: PHONE_A }),
				clear,
			];
			return input;
		};
		for (const clear of [clearing(), clearing({ clears_event_id: "msg-2" })])
			expect(run(base(clear)), JSON.stringify(clear)).toMatchObject({
				outcome: "skip",
				reason: "no_consent",
			});
		const fresh = base(clearing());
		fresh.consents = [
			consentRecord({ id: "fresh", recorded_at: "2026-06-02T00:00:00.000Z" }),
		];
		expect(run(fresh)).toMatchObject({
			outcome: "send",
			audit: { consent_record_id: "fresh" },
		});
		expect(run(base(clearing({ clears_event_id: "msg-1" })))).toMatchObject({
			outcome: "send",
			audit: { consent_record_id: "consent-1" },
		});
	});
});
