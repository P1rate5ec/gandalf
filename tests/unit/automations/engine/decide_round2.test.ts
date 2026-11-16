import { describe, expect, it } from "vitest";
import { decide } from "../../../../src/domain/automations/engine/decide.js";
import { AUTOMATION_FUNCTIONS } from "../../../../src/domain/automations/index.js";
import { stablePayloadHash } from "../../../../src/domain/confirmation/hash.js";
import {
	addMs,
	approvalFor,
	at,
	basisOf,
	clone,
	consentRecord,
	distinctTriggers,
	event,
	expectedKey,
	happyInput,
	historyRecord,
	hours,
	type Json,
	list,
	minutes,
	NOW,
	type Obj,
	OTHER_SUBJECT_ID,
	OWNER_CONTACT_ID,
	OWNER_PHONE,
	outboundTriggerIds,
	PHONE_A,
	PHONE_B,
	pick,
	run,
	SUBJECT_ID,
	seeded,
	sendPayloadHash,
} from "./fixtures.js";

/*
 * decide.ts, second round: the coordinator's rulings of 2026-11-16 after the security
 * review (decide.test.ts states the rest, with the precedence and the audit's keys).
 *   S1  every inbound kind's text (inbound_message, reply, inbound_contact) is read for
 *       STOP; a STOP there is a global opt-out and voids consent recorded before it.
 *   S3  skip reason "opt_out_uncertain" (right after "opted_out"): a "stop_uncertain"
 *       message from any of the contact's numbers holds every customer trigger until a
 *       later opt_in for its address (consent recorded before it then stays void, as
 *       after a STOP) or a later "owner_cleared_opt_out" for its address (the owner
 *       judged it no opt-out: earlier consent stands; since ruling N5, round 3, only a
 *       clearing naming the message's id in clears_event_id). The owner's clearing never
 *       clears a real STOP.
 *   S4  a tier-4 send's payload hash is stablePayloadHash({ message, to: { address,
 *       channel }, sender: business.name, template_version }) (fixtures.sendPayloadHash);
 *       message.template_version is a required non-empty string for a tier-4 send
 *       (missing or not a string: invalid_input).
 *   S5  the one-a-day cap exempts history rows by trusted trigger id only.
 *   S6  settings.first_reply_window_minutes above 60 is treated as not set.
 *   S8  a marketing trigger may have no contact on its subject only when the registry
 *       marks it approved per run (owner_approval "each_run"); any other trigger needs
 *       subject.contact_id equal to the candidate's contact.
 *   R1  a consent record or approval whose id does not match /^[A-Za-z0-9_-]{1,64}$/ is
 *       unreadable: no consent, no approval; such an id never reaches a decision.
 *   A1  history statuses "skipped" (never a send or an attempt) and "dead" (counted);
 *       a row with the same key in any state is already sent. The owner alert reads
 *       only what it needs (its switch; candidate contact id, address and channel,
 *       erased_at, subject entity and id, occurrence, started_at, due_at, latest_at,
 *       template_id, template_approved, required_facts, facts; events naming its own
 *       address or its subject; history rows of owner_alert for its subject and any row
 *       with its key; business.owner_alert_addresses) and ignores everything else
 *       however malformed. Customer triggers stay fail-closed on anything malformed.
 *   A2  for the owner alert only, a missing or blank required fact does not block: it
 *       sends and audit.missing_facts lists the names, in required_facts order, each
 *       once. audit.missing_facts is [] on every other decision.
 *   A3  an owner_acknowledged event counts only for the same subject.
 *   A4  the owner alert is silenced (opted_out) only by an event of kind
 *       "owner_console_opt_out" for its own address; no text, stop_keyword or opt_out
 *       event silences it.
 */

const night = "2026-11-17T03:00:00.000Z";
const morning = "2026-11-17T13:00:00.000Z";

function withNow(input: Obj, now: string): Obj {
	const copy = clone(input);
	copy.now = now;
	at(copy, "candidate").started_at = addMs(now, -hours(1));
	at(copy, "candidate").due_at = addMs(now, -hours(1));
	return copy;
}

const contactOf = (input: Obj) => at(input, "candidate", "contact");
const subjectOf = (input: Obj) => at(input, "candidate", "subject");
const messageOf = (input: Obj) => at(input, "candidate", "message");
const keyOf = (input: Obj): string =>
	expectedKey({
		trigger_id: String(input.trigger_id),
		contact_id: String(contactOf(input).id),
		subject_id: String(subjectOf(input).id),
		occurrence: String(at(input, "candidate").occurrence),
	});

function expectSkip(input: unknown, reason: string): void {
	const decision = run(input);
	expect(decision.outcome, `${decision.outcome} ${decision.reason}`).toBe(
		"skip",
	);
	expect(decision.reason).toBe(reason);
}

const customerTriggers = (): string[] =>
	outboundTriggerIds().filter((id) => basisOf(id) !== "owner_internal");

/** A customer input that would send (tier 4 with its approval). */
function sending(id: string): Obj {
	const input = happyInput(id);
	if (at(input, "candidate").offer_policy !== null)
		input.approval = approvalFor(input);
	return input;
}

/** History row for attempt n of the owner alert about `subject`. */
function attemptRow(n: number, extra: Obj = {}): Obj {
	const subject =
		typeof extra.subject_id === "string" ? extra.subject_id : SUBJECT_ID;
	return historyRecord({
		idempotency_key: expectedKey({
			trigger_id: "owner_alert",
			contact_id: OWNER_CONTACT_ID,
			subject_id: subject,
			occurrence: `attempt_${n}`,
		}),
		trigger_id: "owner_alert",
		contact_id: OWNER_CONTACT_ID,
		subject_id: subject,
		address: OWNER_PHONE,
		at: addMs(NOW, -minutes(5 * (6 - n))),
		status: "sent",
		purpose: "owner_alert",
		...extra,
	});
}

/** Attempt n of the alert about SUBJECT_ID, attempts 1 to n-1 in history. */
function attempt(n: number): Obj {
	const input = happyInput("owner_alert");
	at(input, "candidate").occurrence = `attempt_${n}`;
	input.history = Array.from({ length: n - 1 }, (_, i) => attemptRow(i + 1));
	return input;
}

describe("decide, round 2: a STOP in any inbound words (ruling S1)", () => {
	it("S1: a STOP in a reply or an inbound contact opts the contact out, for every customer trigger", () => {
		const stops = [
			event("reply", addMs(NOW, -minutes(30)), {
				address: PHONE_A,
				text: "STOP",
			}),
			event("inbound_contact", addMs(NOW, -hours(30)), {
				address: PHONE_B,
				text: "Revoke",
			}),
			event("reply", addMs(NOW, -hours(2)), {
				address: PHONE_A,
				text: "opt out",
			}),
		];
		for (const id of customerTriggers())
			for (const stop of stops) {
				const input = sending(id);
				input.events = [clone(stop)];
				expectSkip(input, "opted_out");
			}
	});

	it("S1: a STOP in a reply voids consent recorded before it, even after a later opt-in", () => {
		const input = happyInput("review_after_completion");
		input.events = [
			event("reply", "2026-05-01T00:00:00.000Z", {
				address: PHONE_A,
				text: "stop",
			}),
			event("opt_in", "2026-06-01T00:00:00.000Z", { address: PHONE_A }),
		];
		expectSkip(input, "no_consent");
		input.consents = [
			consentRecord({ id: "fresh", recorded_at: "2026-06-02T00:00:00.000Z" }),
		];
		expect(run(input)).toMatchObject({
			outcome: "send",
			audit: { consent_record_id: "fresh" },
		});
	});
});

describe("decide, round 2: an uncertain STOP holds sends until cleared (ruling S3)", () => {
	const uncertain = (text = "please stop", address = PHONE_A, kind = "reply") =>
		event(kind, "2026-05-01T00:00:00.000Z", { address, text, id: "msg-1" });

	it("S3: an uncertain STOP, in any inbound kind and from either of the contact's numbers, holds every customer trigger; a real STOP outranks it", () => {
		for (const id of customerTriggers())
			for (const e of [
				uncertain(),
				uncertain("stop texting me", PHONE_B, "inbound_message"),
				uncertain("can I cancel?", PHONE_A, "inbound_contact"),
			]) {
				const input = sending(id);
				input.events = [e];
				expect(run(input), `${id} ${JSON.stringify(e)}`).toMatchObject({
					outcome: "skip",
					reason: "opt_out_uncertain",
				});
			}
		const both = happyInput("missed_call");
		both.events = [
			uncertain(),
			event("stop_keyword", addMs(NOW, -hours(1)), { address: PHONE_A }),
		];
		expectSkip(both, "opted_out");
	});

	it("S3: six words hold, seven do not; a keyword inside another word or a look-alike holds nothing", () => {
		const six = happyInput("review_after_completion");
		six.events = [uncertain("please stop sending me these texts")];
		expectSkip(six, "opt_out_uncertain");
		for (const text of [
			"please stop sending me these texts now",
			"stopping by tomorrow",
			"please st\u{43e}p",
		]) {
			const input = happyInput("job_event_sendable");
			input.events = [uncertain(text, PHONE_A, "inbound_message")];
			expect(run(input).outcome, text).toBe("send");
		}
	});

	it("S3: a later opt-in clears it but consent from before it stays void; the owner's clearing restores the earlier consent", () => {
		const optIn = happyInput("review_after_completion");
		optIn.events = [
			uncertain(),
			event("opt_in", "2026-06-01T00:00:00.000Z", { address: PHONE_A }),
		];
		expectSkip(optIn, "no_consent");
		optIn.consents = [
			consentRecord({ id: "fresh", recorded_at: "2026-06-02T00:00:00.000Z" }),
		];
		expect(run(optIn).outcome).toBe("send");
		const cleared = happyInput("review_after_completion");
		cleared.events = [
			uncertain(),
			event("owner_cleared_opt_out", "2026-06-01T00:00:00.000Z", {
				address: PHONE_A,
				clears_event_id: "msg-1",
			}),
		];
		expect(run(cleared)).toMatchObject({
			outcome: "send",
			audit: { consent_record_id: "consent-1" },
		});
	});

	it("S3: the owner's clearing counts only for that number, only after the message and by now, and never clears a real STOP", () => {
		for (const clear of [
			event("owner_cleared_opt_out", "2026-06-01T00:00:00.000Z", {
				address: PHONE_B,
				clears_event_id: "msg-1",
			}),
			event("owner_cleared_opt_out", "2026-04-01T00:00:00.000Z", {
				address: PHONE_A,
				clears_event_id: "msg-1",
			}),
			event("owner_cleared_opt_out", addMs(NOW, hours(1)), {
				address: PHONE_A,
				clears_event_id: "msg-1",
			}),
		]) {
			const input = happyInput("missed_call");
			input.events = [uncertain(), clear];
			expectSkip(input, "opt_out_uncertain");
		}
		const real = happyInput("missed_call");
		real.events = [
			event("reply", "2026-05-01T00:00:00.000Z", {
				address: PHONE_A,
				text: "STOP",
			}),
			event("owner_cleared_opt_out", "2026-06-01T00:00:00.000Z", {
				address: PHONE_A,
			}),
		];
		expectSkip(real, "opted_out");
	});
});

describe("decide, round 2: a tier-4 approval covers who it goes to and from whom (ruling S4)", () => {
	const TIER4 = ["referral_after_job", "repeat_customer_offer"];

	it("S4: changing the address, the channel, the sender's name, the template version or the message after approval asks again", () => {
		for (const id of TIER4) {
			const base = happyInput(id);
			base.approval = approvalFor(base);
			expect(run(base), id).toMatchObject({
				outcome: "send",
				audit: { approval_id: "approval-1" },
			});
			const changes: Array<(input: Obj) => void> = [
				(input) => {
					contactOf(input).address = PHONE_B;
					list(input, "consents").push(
						consentRecord({
							id: "c-b",
							address: PHONE_B,
							purpose: "marketing",
						}),
					);
				},
				(input) => {
					contactOf(input).channel = "email";
					list(input, "consents").push(
						consentRecord({
							id: "c-e",
							channel: "email",
							purpose: "marketing",
						}),
					);
				},
				(input) => {
					at(input, "business").name = "Other Renovations";
				},
				(input) => {
					messageOf(input).template_version = "tv-2";
				},
				(input) => {
					messageOf(input).facts = { reward: "a different reward" };
				},
			];
			for (const change of changes) {
				const input = clone(base);
				change(input);
				expect(run(input), `${id} ${change.toString()}`).toEqual({
					outcome: "needs_approval",
					idempotency_key: keyOf(base),
					payload_hash: sendPayloadHash(input),
					audit: expect.objectContaining({ approval_id: null }),
				});
				input.approval = approvalFor(input);
				expect(run(input).outcome, `${id} re-approved`).toBe("send");
			}
		}
	});

	it("S4: an approval of the message alone (the old payload) is no approval", () => {
		for (const id of TIER4) {
			const input = happyInput(id);
			input.approval = approvalFor(input, {
				payload_hash: stablePayloadHash(messageOf(input)),
			});
			expect(run(input).outcome, id).toBe("needs_approval");
		}
	});

	it("S4: a tier-4 send needs a template version; no other trigger does", () => {
		for (const id of TIER4)
			for (const version of [undefined, "", 5, null, ["tv-1"]]) {
				const input = happyInput(id);
				input.approval = approvalFor(input);
				if (version === undefined) delete messageOf(input).template_version;
				else messageOf(input).template_version = version as Json;
				expectSkip(input, "invalid_input");
			}
		for (const id of customerTriggers()) {
			if (TIER4.includes(id)) continue;
			const input = happyInput(id);
			expect(messageOf(input).template_version, id).toBeUndefined();
			expect(run(input).outcome, id).toBe("send");
		}
	});
});

describe("decide, round 2: caps, the direct-reply window and the campaign exception (rulings S5, S6, S8, A1)", () => {
	it("S5: a row's purpose label never exempts it from the one-a-day cap; a row of an exempt trigger is exempt", () => {
		const labelled = happyInput("estimate_day_2_5_10");
		labelled.history = [
			historyRecord({
				trigger_id: "review_after_completion",
				subject_id: OTHER_SUBJECT_ID,
				at: addMs(NOW, -hours(3)),
				purpose: "owner_alert",
			}),
		];
		expect(run(labelled)).toMatchObject({
			reason: "cap_reached",
			audit: { cap: "cross_function" },
		});
		const reply = happyInput("estimate_day_2_5_10");
		reply.history = [
			historyRecord({
				trigger_id: "conversation_reply",
				subject_id: OTHER_SUBJECT_ID,
				at: addMs(NOW, -hours(3)),
				purpose: "automation",
			}),
		];
		expect(run(reply).outcome).toBe("send");
	});

	it("S6: a direct-reply window above 60 minutes is not set: 16's reply at night waits for the morning", () => {
		for (const window of [61, 600, 10_000_000]) {
			const input = withNow(happyInput("first_reply_written"), night);
			at(input, "settings").first_reply_window_minutes = window;
			at(input, "candidate").started_at = addMs(night, -minutes(2));
			at(input, "candidate").due_at = addMs(night, -minutes(2));
			expect(run(input), String(window)).toMatchObject({
				outcome: "defer",
				reason: "quiet_hours",
				not_before: morning,
			});
		}
		const hour = withNow(happyInput("first_reply_written"), night);
		at(hour, "settings").first_reply_window_minutes = 60;
		at(hour, "candidate").started_at = addMs(night, -minutes(2));
		at(hour, "candidate").due_at = addMs(night, -minutes(2));
		expect(run(hour).outcome).toBe("send");
	});

	it("S8: only a trigger approved per run may have no contact on its subject; any other marketing trigger needs the record's own contact", () => {
		const marketing = [...distinctTriggers()].filter(([, o]) =>
			o.owners.some((f) => f.consent.basis === "marketing"),
		);
		let campaigns = 0;
		let others = 0;
		for (const [id, { trigger }] of marketing) {
			const input = sending(id);
			subjectOf(input).contact_id = null;
			if (trigger.owner_approval === "each_run") {
				campaigns++;
				expect(run(input).outcome, id).toBe("send");
			} else {
				others++;
				expectSkip(input, "not_record_contact");
			}
		}
		expect(campaigns).toBeGreaterThan(3);
		expect(others).toBeGreaterThan(3);
		const referral = sending("referral_after_job");
		subjectOf(referral).contact_id = null;
		expectSkip(referral, "not_record_contact");
	});

	it("A1: a skipped row is never a send, a dead row is; a row with this key in either state is already sent", () => {
		const skipped = happyInput("missed_call");
		skipped.history = [historyRecord({ status: "skipped" })];
		expect(run(skipped).outcome).toBe("send");
		const dead = happyInput("missed_call");
		dead.history = [historyRecord({ status: "dead" })];
		expect(run(dead)).toMatchObject({
			reason: "cap_reached",
			audit: { cap: "per_contact_per_day" },
		});
		for (const status of ["skipped", "dead"]) {
			const again = happyInput("missed_call");
			again.history = [
				historyRecord({
					idempotency_key: keyOf(again),
					trigger_id: "missed_call",
					subject_id: SUBJECT_ID,
					at: "2026-01-01T00:00:00.000Z",
					status,
				}),
			];
			expectSkip(again, "already_sent");
		}
		const alertSkipped = attempt(4);
		alertSkipped.history = list(alertSkipped, "history").map((row) => ({
			...(row as Obj),
			status: "skipped",
		}));
		expect(run(alertSkipped).outcome).toBe("send");
		const alertDead = attempt(4);
		alertDead.history = list(alertDead, "history").map((row) => ({
			...(row as Obj),
			status: "dead",
		}));
		expectSkip(alertDead, "attempt_limit_reached");
	});
});

describe("decide, round 2: only safe ids are relied on (ruling R1)", () => {
	const UNSAFE = [
		"c\u{1b}[31m",
		"<b>id</b>",
		"id\nnext",
		"+15555550123",
		"x".repeat(65),
		"has space",
		"caf\u{e9}",
	];

	it("R1: a consent record or an approval with an unsafe id is none, and the id never reaches the decision", () => {
		for (const id of UNSAFE) {
			const consent = happyInput("missed_call");
			consent.consents = [consentRecord({ id, purpose: "transactional" })];
			expectSkip(consent, "no_consent");
			const beside = happyInput("missed_call");
			beside.consents = [
				consentRecord({
					id: "safe-1",
					purpose: "transactional",
					recorded_at: "2026-01-01T00:00:00.000Z",
				}),
				consentRecord({
					id,
					purpose: "transactional",
					recorded_at: "2026-06-01T00:00:00.000Z",
				}),
			];
			expect(run(beside)).toMatchObject({
				outcome: "send",
				audit: { consent_record_id: "safe-1" },
			});
			const approval = happyInput("referral_after_job");
			approval.approval = approvalFor(approval, { id });
			const decision = run(approval);
			expect(decision.outcome, JSON.stringify(id)).toBe("needs_approval");
			for (const d of [decision, run(beside), run(consent)])
				expect(JSON.stringify(d)).not.toContain(
					JSON.stringify(id).slice(1, -1),
				);
		}
		const fine = happyInput("referral_after_job");
		fine.approval = approvalFor(fine, { id: "A_b-9".padEnd(64, "x") });
		expect(run(fine).outcome).toBe("send");
	});
});

describe("decide, round 2: the owner alert reads only what it needs (rulings A1 to A4)", () => {
	it("A1: malformed parts the owner alert does not read do not block it", () => {
		const cases: Array<[string, (input: Obj) => void]> = [
			[
				"settings array",
				(i) => {
					i.settings = [];
				},
			],
			[
				"settings text",
				(i) => {
					i.settings = "on";
				},
			],
			[
				"consents text",
				(i) => {
					i.consents = "x";
				},
			],
			[
				"consents absent",
				(i) => {
					delete i.consents;
				},
			],
			[
				"approval number",
				(i) => {
					i.approval = 5;
				},
			],
			[
				"business name number",
				(i) => {
					at(i, "business").name = 5;
				},
			],
			[
				"business timezone null",
				(i) => {
					at(i, "business").timezone = null;
				},
			],
			[
				"business timezone absent",
				(i) => {
					delete at(i, "business").timezone;
				},
			],
			[
				"business quiet hours junk",
				(i) => {
					at(i, "business").quiet_hours = [7];
				},
			],
			[
				"contact timezone number",
				(i) => {
					contactOf(i).timezone = 5;
				},
			],
			[
				"subject contact number",
				(i) => {
					subjectOf(i).contact_id = 5;
				},
			],
			[
				"offer policy text",
				(i) => {
					at(i, "candidate").offer_policy = "x";
				},
			],
			[
				"run approval number",
				(i) => {
					at(i, "candidate").run_approval = 7;
				},
			],
			[
				"unknown event kind for another number",
				(i) => {
					i.events = [event("nope", NOW, { address: PHONE_A })];
				},
			],
			[
				"junk events",
				(i) => {
					i.events = [null, 5, "x", { at: NOW }];
				},
			],
			[
				"bad event for another emergency",
				(i) => {
					i.events = [event("reply", "bad", { subject_id: OTHER_SUBJECT_ID })];
				},
			],
			[
				"unknown status on another trigger's row",
				(i) => {
					i.history = [historyRecord({ status: "bogus" })];
				},
			],
			[
				"unknown status on another emergency's row",
				(i) => {
					i.history = [
						attemptRow(1, { subject_id: OTHER_SUBJECT_ID, status: "bogus" }),
					];
				},
			],
			[
				"junk history rows",
				(i) => {
					i.history = [null, "x", 5, {}];
				},
			],
			[
				"another trigger's row without fields",
				(i) => {
					i.history = [{ trigger_id: "missed_call" }];
				},
			],
			[
				"an extra top-level key",
				(i) => {
					i.unexpected = { deep: [null] };
				},
			],
		];
		for (const [name, mutate] of cases) {
			const input = attempt(2);
			mutate(input);
			expect(run(input), name).toMatchObject({
				outcome: "send",
				idempotency_key: keyOf(input),
			});
		}
	});

	it("A1: whatever garbage fills the parts it does not read, the owner alert with its switch on, an owner address and attempts below the limit sends", () => {
		const random = seeded(2_026_111_602);
		const GARBAGE: Json[] = [
			null,
			0,
			-1,
			5,
			"",
			"x",
			"garbage",
			true,
			[],
			[1, "x", null],
			{},
			{ a: 1 },
			{ caps: "x" },
			[{ kind: "nope" }],
		];
		const g = () => pick(random, GARBAGE);
		const NOWS = [NOW, night, "2026-03-08T07:30:00.000Z"];
		const ago = (now: string) =>
			addMs(now, -minutes(1 + Math.floor(random() * 3000)));
		for (let i = 0; i < 600; i++) {
			const now = pick(random, NOWS);
			const n = 1 + Math.floor(random() * 3);
			const input = withNow(happyInput("owner_alert"), now);
			at(input, "candidate").occurrence = `attempt_${n}`;
			if (random() < 0.5)
				input.switches = Object.fromEntries(
					AUTOMATION_FUNCTIONS.map((f) => [f.switch.key, true]),
				);
			for (const key of ["settings", "consents", "approval", "extra"])
				if (random() < 0.6) {
					if (random() < 0.2) delete input[key];
					else input[key] = g();
				}
			const business = at(input, "business");
			for (const key of ["name", "timezone", "quiet_hours", "other"])
				if (random() < 0.6) {
					if (random() < 0.2) delete business[key];
					else business[key] = g();
				}
			if (random() < 0.5) contactOf(input).timezone = g();
			if (random() < 0.5) subjectOf(input).contact_id = g();
			if (random() < 0.5) at(input, "candidate").offer_policy = g();
			if (random() < 0.5) at(input, "candidate").run_approval = g();
			if (random() < 0.4) {
				messageOf(input).required_facts = ["caller_number", "caller_name"];
				messageOf(input).facts = pick(random, [
					{},
					{ caller_number: "" },
					{ caller_number: "+15555550142", caller_name: " " },
				]);
			}
			const history: Json[] = Array.from({ length: n - 1 }, (_, k) =>
				attemptRow(k + 1, {
					status: pick(random, ["sent", "failed", "queued", "leased"]),
					at: ago(now),
				}),
			);
			for (let k = Math.floor(random() * 6); k > 0; k--)
				history.push(
					pick(random, [
						g(),
						attemptRow(1 + Math.floor(random() * 3), {
							subject_id: OTHER_SUBJECT_ID,
							status: pick(random, ["sent", "bogus", 5]),
						}),
						attemptRow(4 + k, {
							status: pick(random, ["cancelled", "skipped"]),
							at: ago(now),
						}),
						historyRecord({ trigger_id: "missed_call", status: "bogus" }),
						historyRecord({ trigger_id: "review_after_completion", at: "x" }),
						{ trigger_id: "estimate_day_2_5_10" },
					]),
				);
			input.history = history;
			const events: Json[] = [];
			for (let k = Math.floor(random() * 6); k > 0; k--)
				events.push(
					pick(random, [
						g(),
						event("nope", ago(now), { address: PHONE_A }),
						event("reply", "bad", { address: PHONE_B }),
						event("__proto__", ago(now), { subject_id: OTHER_SUBJECT_ID }),
						event("stop_keyword", ago(now), { address: PHONE_A }),
						event("opt_out", ago(now)),
						event("inbound_message", ago(now), {
							address: PHONE_B,
							text: "STOP",
						}),
						event("owner_console_opt_out", ago(now), { address: PHONE_A }),
						event("owner_acknowledged", ago(now)),
						event("owner_acknowledged", ago(now), {
							subject_id: OTHER_SUBJECT_ID,
						}),
						event("sequence_finished", ago(now)),
						event("invalid_number_or_bounce", ago(now)),
						event("contact_deleted", ago(now), { address: PHONE_A }),
						event("stop_keyword", ago(now), { address: OWNER_PHONE }),
						event("opt_out", ago(now), { address: OWNER_PHONE }),
						event("reply", ago(now), {
							address: OWNER_PHONE,
							text: pick(random, ["STOP", "please stop", "revoke", "ok"]),
						}),
						event("opt_in", ago(now), { address: OWNER_PHONE }),
						/* Ruling N3 (round 3): malformed events naming this emergency with a
						 * customer's number, or none, are ignored. */
						event("nope", ago(now), {
							subject_id: SUBJECT_ID,
							address: PHONE_A,
						}),
						event("owner_acknowledged", "bad", { subject_id: SUBJECT_ID }),
						event("owner_acknowledged", ago(now), {
							subject_id: SUBJECT_ID,
							address: PHONE_B,
							text: 5,
						}),
						event("owner_console_opt_out", "bad", {
							subject_id: SUBJECT_ID,
							address: PHONE_A,
						}),
						event("sequence_finished", ago(now), {
							subject_id: SUBJECT_ID,
							address: 5,
						}),
						{ kind: 7, at: ago(now), subject_id: SUBJECT_ID },
						event("reply", ago(now), {
							subject_id: SUBJECT_ID,
							address: PHONE_A,
							text: g(),
						}),
						event(
							pick(random, ["nope", "owner_acknowledged", "stop_keyword"]),
							String(g()),
							{
								subject_id: SUBJECT_ID,
								address: pick(random, [PHONE_A, PHONE_B, null]),
							},
						),
					]),
				);
			input.events = events;
			const decision = run(input);
			expect(
				decision.outcome,
				`${i}: ${decision.reason} ${JSON.stringify(input)}`,
			).toBe("send");
			expect(decision.idempotency_key).toBe(keyOf(input));
			/* Ruling N4 (round 3): both lists were readable. */
			expect(decision.audit.unbounded).toBe(false);
		}
	});

	it("A2: missing or blank facts do not block the owner alert: it sends and lists their names once each; a customer trigger still skips", () => {
		const input = attempt(1);
		messageOf(input).required_facts = [
			"caller_name",
			"caller_number",
			"job_address",
			"caller_number",
		];
		messageOf(input).facts = {
			caller_name: "Robin Example",
			caller_number: "  ",
			job_address: null,
		};
		const decision = run(input);
		expect(decision).toMatchObject({
			outcome: "send",
			audit: { fact: null, missing_facts: ["caller_number", "job_address"] },
		});
		expect(JSON.stringify(decision)).not.toContain("Robin Example");
		messageOf(input).facts = {};
		expect(run(input).audit.missing_facts).toEqual([
			"caller_name",
			"caller_number",
			"job_address",
		]);
		const customer = happyInput("reminder_before_visit");
		messageOf(customer).required_facts = ["visit_time"];
		expect(run(customer)).toMatchObject({
			outcome: "skip",
			reason: "missing_fact",
			audit: { fact: "visit_time", missing_facts: [] },
		});
	});

	it("A3: an acknowledgement naming no emergency or another one does not stop the alert; one naming this emergency does", () => {
		for (const extra of [
			{},
			{ subject_id: null },
			{ subject_id: OTHER_SUBJECT_ID },
		]) {
			const input = attempt(2);
			input.events = [
				event("owner_acknowledged", addMs(NOW, -minutes(1)), extra as Obj),
			];
			expect(run(input).outcome, JSON.stringify(extra)).toBe("send");
		}
		const acked = attempt(2);
		acked.events = [
			event("owner_acknowledged", addMs(NOW, -minutes(1)), {
				subject_id: SUBJECT_ID,
			}),
		];
		expect(run(acked)).toMatchObject({
			outcome: "skip",
			reason: "stopped",
			audit: { stop: "owner_acknowledged" },
		});
	});

	it("A4: no text, keyword or opt-out event from the owner's number silences the alert; only the owner's console opt-out for that number does", () => {
		for (const e of [
			event("stop_keyword", addMs(NOW, -hours(2)), { address: OWNER_PHONE }),
			event("opt_out", addMs(NOW, -hours(2)), { address: OWNER_PHONE }),
			event("inbound_message", addMs(NOW, -hours(2)), {
				address: OWNER_PHONE,
				text: "STOP",
			}),
			event("reply", addMs(NOW, -hours(2)), {
				address: OWNER_PHONE,
				text: "please stop",
			}),
			event("inbound_contact", addMs(NOW, -hours(2)), {
				address: OWNER_PHONE,
				text: "REVOKE",
			}),
			event("owner_console_opt_out", addMs(NOW, -hours(2)), {
				address: "+15555550111",
			}),
			event("owner_console_opt_out", addMs(NOW, -hours(2))),
		]) {
			const input = attempt(1);
			input.events = [e];
			expect(run(input).outcome, JSON.stringify(e)).toBe("send");
		}
		const silenced = attempt(1);
		silenced.events = [
			event("owner_console_opt_out", addMs(NOW, -hours(2)), {
				address: OWNER_PHONE,
			}),
		];
		expectSkip(silenced, "opted_out");
		for (const id of customerTriggers()) {
			const input = sending(id);
			input.events = [
				event("owner_console_opt_out", addMs(NOW, -hours(2)), {
					address: PHONE_A,
				}),
			];
			expect(run(input).outcome, id).not.toBe("send");
		}
	});
});

describe("decide, round 2: the audit's missing_facts field", () => {
	it("A2: every decision carries missing_facts, [] unless the owner alert went with facts missing", () => {
		for (const id of outboundTriggerIds()) {
			const decision = decide(sending(id)) as unknown as {
				audit: Record<string, unknown>;
			};
			expect(decision.audit.missing_facts, id).toEqual([]);
		}
		const skipped = happyInput("missed_call");
		skipped.switches = {};
		expect(run(skipped).audit.missing_facts).toEqual([]);
		expect(run(null).audit.missing_facts).toEqual([]);
	});
});
