import { describe, expect, it } from "vitest";
import {
	DEFER_REASONS,
	decide,
	OUTCOMES,
	SKIP_REASONS,
} from "../../../../src/domain/automations/engine/decide.js";
import { AUTOMATION_FUNCTIONS } from "../../../../src/domain/automations/index.js";
import { stablePayloadHash } from "../../../../src/domain/confirmation/hash.js";
import {
	AUDIT_KEYS,
	addMs,
	approvalFor,
	at,
	BUSINESS_NAME,
	CONTACT_ID,
	clone,
	consentRecord,
	DECISION_KEYS,
	deepFreeze,
	distinctTriggers,
	EMAIL_A,
	event,
	expectedKey,
	fn,
	happyInput,
	historyRecord,
	hours,
	type Json,
	list,
	minutes,
	NOW,
	type Obj,
	OTHER_CONTACT_ID,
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
 * decide.ts (spec section 3, E-01 to E-19):
 *   OUTCOMES = ["send", "defer", "skip", "needs_approval"]       (frozen)
 *   DEFER_REASONS = ["not_due", "quiet_hours"]                    (frozen)
 *   SKIP_REASONS = the closed list below, in this order            (frozen)
 *   decide(input: unknown): Decision; never throws.
 *
 * Input (plain data; instants are ISO 8601 strings with Z or an offset):
 *   { trigger_id, switches, settings?, candidate, consents, events, history, business,
 *     approval, now }
 *   candidate: { contact: { id, address, channel: "sms" | "email", timezone: string|null,
 *       erased_at: string|null }, subject: { entity (the registry trigger's entity), id,
 *       contact_id: string|null }, occurrence, started_at (<= now), due_at,
 *       latest_at: string|null, message: { template_id, template_approved,
 *       required_facts: string[], facts: {}, template_version (a non-empty string,
 *       required for a tier-4 send: ruling S4) }, offer_policy: { version_id, active }|null,
 *       run_approval: { trigger_id, run_id, state }|null }
 *   business: { name: string|null, timezone, quiet_hours: { start, end }|null,
 *       owner_alert_addresses: string[] }
 *   settings: { caps?: { [trigger_id]: { per_contact_per_day?, per_trigger_per_day?,
 *       max_sends_per_trigger? } }, lead_follow_up_max_sends?,
 *       cross_function_per_contact_per_day?, first_reply_window_minutes? }
 *   consents: see consent.test.ts; events: see stops.test.ts; history: see caps.test.ts
 *   approval: { id, kind: "tier4_send", state: "approved", idempotency_key, payload_hash,
 *       policy_version_id, expires_at } | null
 *
 * Output, exactly these keys:
 *   send:           { outcome, idempotency_key, audit }
 *   defer:          { outcome, reason, not_before, idempotency_key, audit }
 *   skip:           { outcome, reason, idempotency_key: string|null, audit }
 *   needs_approval: { outcome, idempotency_key, payload_hash, audit }
 *   audit: { trigger_id, function_number, switch_key, safety_path, consent_record_id,
 *            approval_id, stop, cap, fact, missing_facts, unbounded } (nulls where
 *            nothing applies, missing_facts [] unless the owner alert went with facts
 *            missing (ruling A2), unbounded false unless the owner alert was decided
 *            without a readable events or history list (ruling N4, round 3);
 *            no address, message text, fact value or other personal data anywhere in
 *            the decision)
 *
 * Precedence (the first that applies decides):
 *   invalid_input (not a plain object) > invalid_now > unknown_trigger (not a trigger of
 *   the 30) > not_outbound (owner_approval inbound_tool_tiers_apply: the engine never
 *   sends for an inbound trigger) > switch_off > invalid_input (any malformed part) >
 *   channel_not_allowed > invalid_timezone > invalid_quiet_hours > subject_mismatch >
 *   contact_erased > opted_out > opt_out_uncertain > address_unusable > not_owner_address /
 *   not_record_contact > no_consent > stopped > already_sent > max_sends_reached /
 *   attempt_limit_reached / cap_not_set / cap_reached (caps.ts order) > template_not_approved >
 *   run_not_approved > missing_fact > business_name_not_set > no_active_policy >
 *   recipient_timezone_unknown / quiet_hours_not_set > window_passed (now after
 *   latest_at) > timing: defer, no_send_window or window_passed > needs_approval > send.
 *
 * The owner alert (function 10's owner_alert; coordinator's ruling 1, 2026-11-16):
 *   - no daily cap blocks it and it needs no cap configured; it is bounded by its attempt
 *     limit (registry max_sends_per_trigger = 3: one alert and two retries per emergency,
 *     counted over non-cancelled history rows of owner_alert for the same subject). An
 *     attempt beyond the limit is skip attempt_limit_reached, audit.cap
 *     "max_sends_per_trigger". The candidate's occurrence names the attempt.
 *   - its quiet hours are not_applicable, so it reads no zone and no quiet hours: an
 *     unreadable zone or quiet-hours value does not hold it (invalid_timezone and
 *     invalid_quiet_hours apply only to triggers that read them).
 *   - opted_out for it comes only from an event of kind owner_console_opt_out for its own
 *     recipient address (ruling A4): no text, keyword or opt-out event silences it; a
 *     customer's STOP is about the customer, not the owner.
 *   - it still needs function 10's switch, an address in business.owner_alert_addresses
 *     and an approved template, and stops on owner_acknowledged for the same subject.
 *   - a missing or blank required fact does not block it (ruling A2): the decision lists
 *     the names in audit.missing_facts. It reads only what it needs (ruling A1); the
 *     rulings of round 2 are in decide_round2.test.ts, those of round 3 in
 *     decide_round3.test.ts.
 */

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

describe("decide: the interface", () => {
	it("lists the four outcomes, the defer reasons and the closed list of skip reasons, frozen", () => {
		expect([...OUTCOMES]).toEqual(["send", "defer", "skip", "needs_approval"]);
		expect([...DEFER_REASONS]).toEqual(["not_due", "quiet_hours"]);
		expect([...SKIP_REASONS]).toEqual([
			"invalid_input",
			"invalid_now",
			"unknown_trigger",
			"not_outbound",
			"switch_off",
			"channel_not_allowed",
			"invalid_timezone",
			"invalid_quiet_hours",
			"subject_mismatch",
			"contact_erased",
			"opted_out",
			"opt_out_uncertain",
			"address_unusable",
			"not_owner_address",
			"not_record_contact",
			"no_consent",
			"stopped",
			"already_sent",
			"max_sends_reached",
			"attempt_limit_reached",
			"cap_not_set",
			"cap_reached",
			"template_not_approved",
			"run_not_approved",
			"missing_fact",
			"business_name_not_set",
			"no_active_policy",
			"recipient_timezone_unknown",
			"quiet_hours_not_set",
			"no_send_window",
			"window_passed",
		]);
		for (const list of [OUTCOMES, DEFER_REASONS, SKIP_REASONS])
			expect(Object.isFrozen(list)).toBe(true);
	});

	it("returns exactly the specified keys for each outcome, with the full audit record", () => {
		const send = happyInput("missed_call");
		const deferred = withNow(
			happyInput("missed_call"),
			"2026-11-17T03:00:00.000Z",
		);
		const skipped = happyInput("missed_call");
		skipped.switches = {};
		const approval = happyInput("referral_after_job");
		for (const [input, outcome] of [
			[send, "send"],
			[deferred, "defer"],
			[skipped, "skip"],
			[approval, "needs_approval"],
		] as const) {
			const decision = decide(input) as unknown as Record<string, unknown>;
			expect(decision.outcome).toBe(outcome);
			expect(Object.keys(decision).sort(), outcome).toEqual(
				[...(DECISION_KEYS[outcome] ?? [])].sort(),
			);
			expect(Object.keys(decision.audit as object).sort(), outcome).toEqual(
				AUDIT_KEYS,
			);
		}
	});

	it("E-11: the audit of a send names the trigger, the function and switch that allowed it and the consent record", () => {
		expect(run(happyInput("missed_call"))).toEqual({
			outcome: "send",
			idempotency_key: keyOf(happyInput("missed_call")),
			audit: {
				trigger_id: "missed_call",
				function_number: 1,
				switch_key: fn(1).switch.key,
				safety_path: null,
				consent_record_id: "consent-1",
				approval_id: null,
				stop: null,
				cap: null,
				fact: null,
				missing_facts: [],
				unbounded: false,
			},
		});
	});

	it("E-11: no message text, address, fact value or business name appears anywhere in a decision", () => {
		const inputs: Obj[] = [];
		for (const id of outboundTriggerIds()) {
			const input = happyInput(id);
			at(input, "candidate", "message").facts = {
				first_name: "Robin Example",
				visit_time: "09:30 Tuesday",
			};
			at(input, "candidate", "message").required_facts = [
				"first_name",
				"visit_time",
			];
			inputs.push(input);
			const stopped = clone(input);
			stopped.events = [
				event("inbound_message", addMs(NOW, -minutes(5)), {
					address: PHONE_A,
					text: "the gate code is 4321",
				}),
			];
			inputs.push(stopped);
		}
		for (const input of inputs) {
			const text = JSON.stringify(decide(input));
			for (const secret of [
				PHONE_A,
				OWNER_PHONE,
				"5555550",
				"Robin Example",
				"09:30 Tuesday",
				"gate code",
				BUSINESS_NAME,
			])
				expect(text, `${input.trigger_id}: ${secret}`).not.toContain(secret);
		}
	});
});

describe("decide: fail closed on malformed input (never throws)", () => {
	it("skips anything that is not a plain object", () => {
		for (const input of [
			null,
			undefined,
			0,
			"send",
			true,
			[],
			[happyInput("missed_call")],
			new Map(),
			Object.create(happyInput("missed_call")),
		])
			expectSkip(input, "invalid_input");
	});

	it("skips when now is not a valid instant with a zone (a Date object is not plain data)", () => {
		for (const now of [
			"not a date",
			"",
			"2026-02-30T10:00:00Z",
			"2026-13-01T10:00:00Z",
			"2026-11-16T25:00:00Z",
			"2026-11-16T10:00:00",
			"2026-11-16",
			"16/11/2026 10:00",
			null,
			undefined,
			1_794_841_200_000,
			new Date(NOW),
			{ iso: NOW },
		]) {
			const input = happyInput("missed_call") as Record<string, unknown>;
			input.now = now;
			expectSkip(input, "invalid_now");
		}
		const offset = withNow(happyInput("missed_call"), NOW);
		offset.now = "2026-11-16T12:00:00-05:00";
		expect(run(offset).outcome).toBe("send");
	});

	it("skips a trigger that is not one of the 30's, prototype names included, naming no trigger in the audit", () => {
		for (const id of [
			"__proto__",
			"constructor",
			"toString",
			"valueOf",
			"",
			"invoice_due",
			"MISSED_CALL",
			null,
			3,
			["missed_call"],
		]) {
			const input = happyInput("missed_call") as Record<string, unknown>;
			input.trigger_id = id;
			const decision = run(input);
			expect(decision.reason, String(id)).toBe("unknown_trigger");
			expect(decision.audit.trigger_id).toBeNull();
		}
	});

	it("skips when any required part is missing or the wrong type", () => {
		const paths: string[][] = [
			["candidate"],
			["candidate", "contact"],
			["candidate", "contact", "id"],
			["candidate", "contact", "address"],
			["candidate", "contact", "channel"],
			["candidate", "subject"],
			["candidate", "subject", "entity"],
			["candidate", "subject", "id"],
			["candidate", "occurrence"],
			["candidate", "started_at"],
			["candidate", "due_at"],
			["candidate", "message"],
			["candidate", "message", "template_id"],
			["candidate", "message", "required_facts"],
			["candidate", "message", "facts"],
			["consents"],
			["events"],
			["history"],
			["business"],
			["business", "timezone"],
		];
		/** Parts that are strings in a valid input: a string there is not malformed by its type. */
		const STRING_PARTS = new Set([
			"candidate.contact.id",
			"candidate.contact.address",
			"candidate.contact.channel",
			"candidate.subject.entity",
			"candidate.subject.id",
			"candidate.occurrence",
			"candidate.message.template_id",
			"business.timezone",
		]);
		for (const path of paths) {
			for (const bad of [undefined, 42, "x", [1], null]) {
				if (typeof bad === "string" && STRING_PARTS.has(path.join(".")))
					continue;
				// consents is a list whose malformed members are simply no consent (consent.test.ts)
				if (Array.isArray(bad) && path.join(".") === "consents") continue;
				const input = happyInput("missed_call");
				const parent =
					path.length === 1 ? input : at(input, ...path.slice(0, -1));
				const last = path[path.length - 1] as string;
				if (bad === undefined) delete parent[last];
				else parent[last] = bad as Json;
				expectSkip(input, "invalid_input");
			}
		}
	});

	it("skips empty identifiers, an invalid or future start, and invalid due or latest instants", () => {
		const cases: Array<[string[], Json]> = [
			[["candidate", "contact", "id"], ""],
			[["candidate", "contact", "address"], ""],
			[["candidate", "subject", "id"], ""],
			[["candidate", "occurrence"], ""],
			[["candidate", "message", "template_id"], ""],
			[["candidate", "started_at"], "2026-02-30T10:00:00Z"],
			[["candidate", "started_at"], addMs(NOW, 1)],
			[["candidate", "due_at"], "soon"],
			[["candidate", "latest_at"], "later"],
			[["candidate", "message", "required_facts"], [1]],
			[["candidate", "contact", "timezone"], 5],
			[["candidate", "subject", "contact_id"], 5],
			[["business", "owner_alert_addresses"], "x"],
			[["business", "name"], 5],
		];
		for (const [path, value] of cases) {
			const input = happyInput("missed_call");
			at(input, ...path.slice(0, -1))[path[path.length - 1] as string] = value;
			expectSkip(input, "invalid_input");
		}
		const settings = happyInput("missed_call");
		settings.settings = "on";
		expectSkip(settings, "invalid_input");
	});

	it("skips malformed events or history rather than guess what they meant", () => {
		for (const events of [
			[null],
			[{ at: NOW }],
			[event("__proto__", NOW)],
			[event("constructor", NOW)],
			[event("reply", "nope")],
			[event("reply", NOW, { address: 5 })],
			[Object.create(event("reply", NOW)) as Json],
		]) {
			const input = happyInput("missed_call");
			input.events = events;
			expectSkip(input, "invalid_input");
		}
		for (const history of [
			[null],
			[historyRecord({ at: "nope" })],
			[historyRecord({ status: "delivered" })],
			[historyRecord({ idempotency_key: 5 })],
		]) {
			const input = happyInput("missed_call");
			input.history = history;
			expectSkip(input, "invalid_input");
		}
	});

	it("never throws on hostile objects (throwing getters, proxies)", () => {
		const getter = happyInput("missed_call");
		Object.defineProperty(at(getter, "candidate", "contact"), "address", {
			enumerable: true,
			get() {
				throw new Error("unreadable");
			},
		});
		const proxy = new Proxy(happyInput("missed_call"), {
			get() {
				throw new Error("trap");
			},
			ownKeys() {
				throw new Error("trap");
			},
			getOwnPropertyDescriptor() {
				throw new Error("trap");
			},
		});
		for (const input of [getter, proxy]) {
			expect(() => decide(input)).not.toThrow();
			expect(run(input).outcome).toBe("skip");
		}
	});
});

describe("decide: switches (E-01)", () => {
	it("E-01: a trigger whose switch is off, unset or unreadable sends nothing", () => {
		for (const switches of [
			{},
			{ [fn(1).switch.key]: false },
			{ [fn(1).switch.key]: "true" },
			null,
			"on",
			Object.create({ [fn(1).switch.key]: true }),
		]) {
			const input = happyInput("missed_call") as Record<string, unknown>;
			input.switches = switches;
			const decision = run(input);
			expect(decision.reason).toBe("switch_off");
			expect(decision.audit.trigger_id).toBe("missed_call");
			expect(decision.audit.switch_key).toBeNull();
		}
	});

	it("E-01: two triggers shared by several functions with only one switch on: each runs on its own owners' switches only", () => {
		const input = happyInput("review_after_completion");
		input.switches = { [fn(28).switch.key]: true, [fn(1).switch.key]: false };
		expect(run(input).audit).toMatchObject({
			function_number: 28,
			switch_key: fn(28).switch.key,
		});
		const rebook = happyInput("no_show_rebook");
		rebook.switches = { [fn(28).switch.key]: true };
		expectSkip(rebook, "switch_off");
		rebook.switches = { [fn(24).switch.key]: true };
		expect(run(rebook).audit.function_number).toBe(24);
	});

	it("E-01: a malformed candidate behind an off switch is reported as switch_off (the switch is read first)", () => {
		const input = happyInput("missed_call");
		input.switches = {};
		input.candidate = "garbage";
		expectSkip(input, "switch_off");
	});
});

describe("decide: the engine never sends for an inbound trigger (E-02, E-09)", () => {
	it("E-09: every inbound trigger, the emergency screen included, is not_outbound even with every switch on", () => {
		const all = Object.fromEntries(
			AUTOMATION_FUNCTIONS.map((f) => [f.switch.key, true]),
		);
		let checked = 0;
		for (const [id, { trigger }] of distinctTriggers()) {
			if (trigger.owner_approval !== "inbound_tool_tiers_apply") continue;
			checked++;
			const input = happyInput("missed_call");
			input.trigger_id = id;
			input.switches = all;
			expectSkip(input, "not_outbound");
		}
		expect(checked).toBe(8);
	});

	it("E-09: no call channel: a voice or unknown channel is refused, and a function texts or emails only where the registry says", () => {
		for (const channel of ["voice", "call", "SMS", "whatsapp", ""]) {
			const input = happyInput("review_after_completion");
			contactOf(input).channel = channel;
			expectSkip(input, "channel_not_allowed");
		}
		const missedByEmail = happyInput("missed_call");
		contactOf(missedByEmail).channel = "email";
		contactOf(missedByEmail).address = EMAIL_A;
		missedByEmail.consents = [
			consentRecord({
				address: EMAIL_A,
				channel: "email",
				purpose: "transactional",
			}),
		];
		expectSkip(missedByEmail, "channel_not_allowed");
		const reviewByEmail = happyInput("review_after_completion");
		contactOf(reviewByEmail).channel = "email";
		contactOf(reviewByEmail).address = EMAIL_A;
		reviewByEmail.consents = [
			consentRecord({ address: EMAIL_A, channel: "email" }),
		];
		expect(run(reviewByEmail).outcome).toBe("send");
	});
});

describe("decide: configuration it cannot read (invariant 11, E-19)", () => {
	it("E-19: a timezone that does not exist, the business's or the recipient's, sends nothing", () => {
		for (const tz of ["Mars/Olympus", "America/Nowhere", ""]) {
			const business = happyInput("missed_call");
			at(business, "business").timezone = tz;
			expectSkip(business, "invalid_timezone");
			const recipient = happyInput("missed_call");
			contactOf(recipient).timezone = tz;
			expectSkip(recipient, "invalid_timezone");
		}
	});

	it("E-19: malformed quiet hours send nothing", () => {
		for (const quiet of [
			{ start: "24:00", end: "08:00" },
			{ start: "9:00", end: "17:00" },
			"21:00-08:00",
			{ start: "21:00" },
			7,
		]) {
			const input = happyInput("missed_call");
			at(input, "business").quiet_hours = quiet as Json;
			expectSkip(input, "invalid_quiet_hours");
		}
	});

	it("skips a subject that is not the kind of record the trigger is about", () => {
		const input = happyInput("review_after_completion");
		subjectOf(input).entity = "lead";
		expectSkip(input, "subject_mismatch");
		subjectOf(input).entity = "Job";
		expectSkip(input, "subject_mismatch");
	});
});

describe("decide: consent and opt-out on every send (E-04, E-14, E-18)", () => {
	it("E-04: an erased contact gets nothing", () => {
		const erased = happyInput("missed_call");
		contactOf(erased).erased_at = "2026-10-01T00:00:00.000Z";
		expectSkip(erased, "contact_erased");
		const garbled = happyInput("missed_call");
		contactOf(garbled).erased_at = "yes";
		expectSkip(garbled, "contact_erased");
		const deleted = happyInput("missed_call");
		deleted.events = [event("contact_deleted", addMs(NOW, -hours(400)))];
		expectSkip(deleted, "contact_erased");
	});

	it("E-14: after STOP nothing is ever sent again, by any function, however long ago, in any case or script", () => {
		for (const stop of [
			event("stop_keyword", "2024-01-01T00:00:00.000Z", { address: PHONE_A }),
			event("opt_out", addMs(NOW, -hours(2)), { address: PHONE_A }),
			event("inbound_message", addMs(NOW, -hours(30)), {
				address: PHONE_A,
				text: "sToP!",
			}),
			event("inbound_message", addMs(NOW, -hours(30)), {
				address: PHONE_A,
				text: "\u{ff33}\u{ff34}\u{ff2f}\u{ff30}",
			}),
			event("inbound_message", addMs(NOW, -hours(30)), {
				address: PHONE_A,
				text: " Stop. ",
			}),
		])
			for (const id of outboundTriggerIds()) {
				const input = happyInput(id);
				/* Ruling A4: only the owner's act in the console silences the owner alert. */
				input.events = [
					id === "owner_alert"
						? event("owner_console_opt_out", String(stop.at), {
								address: OWNER_PHONE,
							})
						: clone(stop),
				];
				expectSkip(input, "opted_out");
			}
	});

	it("E-14: 'please don't stop sending' is an uncertain STOP: it holds every trigger, whether or not it stops on a reply (ruling S3)", () => {
		const text = event("inbound_message", addMs(NOW, -minutes(10)), {
			address: PHONE_A,
			text: "please don't stop sending",
		});
		const review = happyInput("review_after_completion");
		review.events = [text];
		expect(run(review)).toMatchObject({
			outcome: "skip",
			reason: "opt_out_uncertain",
			audit: { stop: null },
		});
		const status = happyInput("job_event_sendable");
		status.events = [text];
		expectSkip(status, "opt_out_uncertain");
	});

	it("E-04: a contact with two numbers: STOP from either number stops sends to both", () => {
		const input = happyInput("review_after_completion");
		input.events = [
			event("stop_keyword", addMs(NOW, -hours(2)), { address: PHONE_B }),
		];
		expectSkip(input, "opted_out");
	});

	it("E-14: after an opt-in, consent recorded before the STOP does not revive; consent recorded after it does", () => {
		const input = happyInput("review_after_completion");
		input.events = [
			event("stop_keyword", "2026-05-01T00:00:00.000Z", { address: PHONE_A }),
			event("opt_in", "2026-06-01T00:00:00.000Z", { address: PHONE_A }),
		];
		expectSkip(input, "no_consent");
		input.consents = [
			consentRecord({ recorded_at: "2026-06-02T00:00:00.000Z", id: "fresh" }),
		];
		expect(run(input)).toMatchObject({
			outcome: "send",
			audit: { consent_record_id: "fresh" },
		});
	});

	it("E-15: a bounced or invalid address gets nothing; the contact's other, consented number still can", () => {
		const input = happyInput("review_after_completion");
		input.events = [
			event("invalid_number_or_bounce", "2026-01-01T00:00:00.000Z", {
				address: PHONE_A,
			}),
		];
		expectSkip(input, "address_unusable");
		contactOf(input).address = PHONE_B;
		input.consents = [consentRecord({ address: PHONE_B })];
		expect(run(input).outcome).toBe("send");
	});

	it("E-04: service and transactional messages go only to the person the record is about", () => {
		for (const id of [
			"missed_call",
			"review_after_completion",
			"job_event_sendable",
		]) {
			const other = happyInput(id);
			subjectOf(other).contact_id = OTHER_CONTACT_ID;
			expectSkip(other, "not_record_contact");
			const none = happyInput(id);
			subjectOf(none).contact_id = null;
			expectSkip(none, "not_record_contact");
		}
	});

	it("E-04: a marketing send may have no contact on its subject (a campaign run), but never another contact's", () => {
		const run25 = happyInput("announcement_run");
		subjectOf(run25).contact_id = null;
		expect(run(run25).outcome).toBe("send");
		const other = happyInput("past_customer_inactive");
		subjectOf(other).contact_id = OTHER_CONTACT_ID;
		expectSkip(other, "not_record_contact");
	});

	it("E-08: the owner alert goes only to a configured owner address (the allowlist)", () => {
		const elsewhere = happyInput("owner_alert");
		contactOf(elsewhere).address = PHONE_A;
		expectSkip(elsewhere, "not_owner_address");
		const unconfigured = happyInput("owner_alert");
		at(unconfigured, "business").owner_alert_addresses = [];
		expectSkip(unconfigured, "not_owner_address");
		const absent = happyInput("owner_alert");
		delete at(absent, "business").owner_alert_addresses;
		expectSkip(absent, "not_owner_address");
	});

	it("E-04: no consent record, no send; a record for another number does not cover this one", () => {
		const none = happyInput("review_after_completion");
		none.consents = [];
		expectSkip(none, "no_consent");
		const otherNumber = happyInput("review_after_completion");
		otherNumber.consents = [consentRecord({ address: PHONE_B })];
		expectSkip(otherNumber, "no_consent");
	});

	it("E-18: a marketing send never rides on a service or transactional record", () => {
		for (const id of [
			"past_customer_inactive",
			"referral_after_job",
			"check_in_after_completion",
			"pre_season",
		]) {
			for (const purpose of ["service", "transactional"]) {
				const input = happyInput(id);
				input.consents = [consentRecord({ purpose })];
				expectSkip(input, "no_consent");
			}
		}
	});

	it("E-04: consent is checked at decision time: a record revoked or expired since queueing stops the send", () => {
		const revoked = happyInput("review_after_completion");
		revoked.consents = [consentRecord({ revoked_at: addMs(NOW, -minutes(1)) })];
		expectSkip(revoked, "no_consent");
		const expired = happyInput("review_after_completion");
		expired.consents = [consentRecord({ expires_at: addMs(NOW, -minutes(1)) })];
		expectSkip(expired, "no_consent");
		const future = happyInput("review_after_completion");
		future.consents = [consentRecord({ recorded_at: addMs(NOW, minutes(1)) })];
		expectSkip(future, "no_consent");
	});
});

describe("decide: stop conditions (registry)", () => {
	it("stops on an open complaint for the triggers that list it, whenever the complaint was opened", () => {
		const input = happyInput("review_after_completion");
		input.events = [event("complaint_open", "2025-01-01T00:00:00.000Z")];
		expect(run(input)).toMatchObject({
			outcome: "skip",
			reason: "stopped",
			audit: { stop: "complaint_open" },
		});
	});

	it("stops on a reply after the trigger started, not on one before it", () => {
		const after = happyInput("estimate_day_2_5_10");
		after.events = [event("reply", addMs(NOW, -minutes(30)))];
		expect(run(after)).toMatchObject({
			reason: "stopped",
			audit: { stop: "reply" },
		});
		const before = happyInput("estimate_day_2_5_10");
		before.events = [event("reply", addMs(NOW, -hours(2)))];
		expect(run(before).outcome).toBe("send");
	});

	it("stops the owner alert once the owner acknowledges this emergency", () => {
		const input = happyInput("owner_alert");
		input.events = [
			event("owner_acknowledged", addMs(NOW, -minutes(1)), {
				subject_id: SUBJECT_ID,
			}),
		];
		expect(run(input)).toMatchObject({
			reason: "stopped",
			audit: { stop: "owner_acknowledged" },
		});
	});
});

describe("decide: exactly once (E-07, E-20 re-check at claim)", () => {
	it("E-07: the decision carries the key of (trigger, contact, subject, occurrence)", () => {
		const input = happyInput("estimate_day_2_5_10");
		at(input, "candidate").occurrence = "day_5";
		expect(run(input).idempotency_key).toBe(keyOf(input));
	});

	it("E-07: a re-run sends nothing twice: a row with the same key, in any state, means already sent", () => {
		for (const status of [
			"queued",
			"pending_approval",
			"approved",
			"sent",
			"failed",
			"cancelled",
		]) {
			const input = happyInput("estimate_day_2_5_10");
			input.history = [
				historyRecord({
					idempotency_key: keyOf(input),
					trigger_id: "x_other",
					subject_id: "s",
					at: "2026-01-01T00:00:00.000Z",
					status,
				}),
			];
			expectSkip(input, "already_sent");
		}
	});

	it("E-07: the next occurrence of the same instance is a different message", () => {
		const input = happyInput("estimate_day_2_5_10");
		const day2 = { ...clone(input) };
		at(day2, "candidate").occurrence = "day_2";
		input.history = [
			historyRecord({
				idempotency_key: keyOf(day2),
				trigger_id: "estimate_day_2_5_10",
				subject_id: SUBJECT_ID,
				at: addMs(NOW, -hours(72)),
			}),
		];
		at(input, "candidate").occurrence = "day_5";
		expect(run(input).outcome).toBe("send");
	});

	it("E-07: 3 and 28 both on still send one review request per job: the key does not depend on the switch", () => {
		const by3 = happyInput("review_after_completion");
		by3.switches = { [fn(3).switch.key]: true };
		const by28 = happyInput("review_after_completion");
		by28.switches = { [fn(28).switch.key]: true };
		const k3 = run(by3).idempotency_key;
		expect(k3).toBe(run(by28).idempotency_key);
		by28.history = [
			historyRecord({
				idempotency_key: k3,
				trigger_id: "review_after_completion",
				subject_id: SUBJECT_ID,
			}),
		];
		expectSkip(by28, "already_sent");
	});

	it("E-20: deciding again at claim time with newer facts reflects them (a STOP since queueing)", () => {
		const queued = happyInput("missed_call");
		expect(run(queued).outcome).toBe("send");
		const claimed = clone(queued);
		claimed.events = [event("stop_keyword", NOW, { address: PHONE_A })];
		expectSkip(claimed, "opted_out");
	});
});

describe("decide: caps (E-08, E-13)", () => {
	it("E-08: a trigger with a cap not set sends nothing", () => {
		const input = happyInput("missed_call");
		input.settings = {};
		expect(run(input)).toMatchObject({
			reason: "cap_not_set",
			audit: { cap: "per_trigger_per_day" },
		});
		const noSettings = happyInput("missed_call");
		delete noSettings.settings;
		expectSkip(noSettings, "cap_not_set");
	});

	it("E-08: over the per-contact cap of the trigger sends nothing", () => {
		const input = happyInput("missed_call");
		input.history = [historyRecord({ at: addMs(NOW, -hours(3)) })];
		expect(run(input)).toMatchObject({
			reason: "cap_reached",
			audit: { cap: "per_contact_per_day" },
		});
	});

	it("E-13: one message per contact per day across all functions", () => {
		const input = happyInput("estimate_day_2_5_10");
		input.history = [
			historyRecord({
				trigger_id: "review_after_completion",
				subject_id: OTHER_SUBJECT_ID,
				at: addMs(NOW, -hours(3)),
			}),
		];
		expect(run(input)).toMatchObject({
			reason: "cap_reached",
			audit: { cap: "cross_function" },
		});
	});

	it("E-08: function 4's max sends (owner setting, default 1)", () => {
		const input = happyInput("new_lead_not_reached");
		input.history = [
			historyRecord({
				trigger_id: "new_lead_not_reached",
				subject_id: SUBJECT_ID,
				at: addMs(NOW, -hours(72)),
			}),
		];
		expect(run(input)).toMatchObject({
			reason: "max_sends_reached",
			audit: { cap: "max_sends_per_trigger" },
		});
		at(input, "settings").lead_follow_up_max_sends = 2;
		expect(run(input).outcome).toBe("send");
	});

	it("E-08: the owner alert stops after its alert and two retries", () => {
		const input = happyInput("owner_alert");
		input.history = [1, 2, 3].map((n) =>
			historyRecord({
				trigger_id: "owner_alert",
				contact_id: "owner",
				address: OWNER_PHONE,
				subject_id: SUBJECT_ID,
				at: addMs(NOW, -minutes(n * 10)),
				purpose: "owner_alert",
			}),
		);
		expect(run(input)).toMatchObject({
			outcome: "skip",
			reason: "attempt_limit_reached",
			audit: { cap: "max_sends_per_trigger" },
		});
		input.history = list(input, "history").slice(0, 2);
		expect(run(input).outcome).toBe("send");
	});
});

describe("decide: the owner alert is never blocked by a daily cap (ruling 1, invariant 7)", () => {
	const night = "2026-11-17T03:00:00.000Z";

	/** A history row for attempt n of the owner alert about `subject`. */
	function attemptRow(n: number, extra: Obj = {}, now = NOW): Obj {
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
			at: addMs(now, -minutes(5 * (6 - n))),
			status: "sent",
			purpose: "owner_alert",
			...extra,
		});
	}

	/** Attempt `n` of the alert about SUBJECT_ID, with attempts 1 to n-1 in history. */
	function attempt(n: number): Obj {
		const input = happyInput("owner_alert");
		at(input, "candidate").occurrence = `attempt_${n}`;
		input.history = Array.from({ length: n - 1 }, (_, i) => attemptRow(i + 1));
		return input;
	}

	it("needs no cap configured: no settings at all, empty settings or empty caps still send", () => {
		const none = happyInput("owner_alert");
		delete none.settings;
		expect(run(none).outcome).toBe("send");
		for (const settings of [{}, { caps: {} }, { caps: { owner_alert: {} } }]) {
			const input = happyInput("owner_alert");
			input.settings = settings;
			expect(run(input).outcome).toBe("send");
		}
	});

	it("the alert and each of its two retries send with no cap configured; the audit names no cap", () => {
		for (const n of [1, 2, 3]) {
			const input = attempt(n);
			delete input.settings;
			const decision = run(input);
			expect(decision, `attempt ${n}`).toMatchObject({
				outcome: "send",
				idempotency_key: keyOf(input),
				audit: {
					trigger_id: "owner_alert",
					function_number: 10,
					switch_key: fn(10).switch.key,
					cap: null,
				},
			});
		}
	});

	it("an attempt beyond the limit is a skip with its own reason, never a daily-cap reason", () => {
		for (const settings of [
			undefined,
			{},
			{ caps: { owner_alert: { per_trigger_per_day: 50 } } },
		]) {
			const input = attempt(4);
			if (settings === undefined) delete input.settings;
			else input.settings = settings;
			expect(run(input)).toMatchObject({
				outcome: "skip",
				reason: "attempt_limit_reached",
				idempotency_key: keyOf(input),
				audit: { trigger_id: "owner_alert", cap: "max_sends_per_trigger" },
			});
		}
		const fifth = attempt(5);
		expectSkip(fifth, "attempt_limit_reached");
	});

	it("the limit is per alert: other emergencies, cancelled attempts and other triggers do not use it up", () => {
		const input = attempt(1);
		input.history = [
			...[1, 2, 3].map((n) => attemptRow(n, { subject_id: OTHER_SUBJECT_ID })),
			...[1, 2, 3].map((n) =>
				attemptRow(n, {
					status: "cancelled",
					idempotency_key: `fu1:cancelled${n}`,
				}),
			),
			historyRecord({
				trigger_id: "missed_call",
				contact_id: OWNER_CONTACT_ID,
				address: OWNER_PHONE,
				at: addMs(NOW, -minutes(3)),
			}),
		];
		expect(run(input).outcome).toBe("send");
		input.history = [
			...list(input, "history"),
			attemptRow(2),
			attemptRow(3),
			attemptRow(4),
		];
		at(input, "candidate").occurrence = "attempt_5";
		expectSkip(input, "attempt_limit_reached");
	});

	it("a daily cap set low, zero or unreadable does not block it; nor does the owner's lower attempt setting", () => {
		for (const settings of [
			{
				caps: {
					owner_alert: { per_contact_per_day: 1, per_trigger_per_day: 1 },
				},
			},
			{
				caps: {
					owner_alert: { per_trigger_per_day: 0, max_sends_per_trigger: 1 },
				},
			},
			{ caps: { owner_alert: { per_contact_per_day: "x" } } },
			{ caps: "garbage", cross_function_per_contact_per_day: 0 },
			{ cross_function_per_contact_per_day: "x" },
		]) {
			const input = attempt(3);
			input.history = [
				...list(input, "history"),
				...[1, 2, 3].map((n) =>
					attemptRow(n, { subject_id: OTHER_SUBJECT_ID }),
				),
			];
			input.settings = settings;
			expect(run(input).outcome, JSON.stringify(settings)).toBe("send");
		}
	});

	it("an acknowledged alert stops its retries; an acknowledgment of another emergency does not", () => {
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
		const other = attempt(2);
		other.events = [
			event("owner_acknowledged", addMs(NOW, -minutes(1)), {
				subject_id: OTHER_SUBJECT_ID,
			}),
		];
		expect(run(other).outcome).toBe("send");
	});

	it("still needs an owner address, function 10's switch, an approved template and its facts", () => {
		const elsewhere = attempt(2);
		contactOf(elsewhere).address = PHONE_A;
		expectSkip(elsewhere, "not_owner_address");
		for (const switches of [
			{},
			{ [fn(10).switch.key]: false },
			{ [fn(10).switch.key]: "true" },
		]) {
			const off = attempt(1);
			off.switches = switches;
			expectSkip(off, "switch_off");
		}
		const unapproved = attempt(1);
		messageOf(unapproved).template_approved = false;
		expectSkip(unapproved, "template_not_approved");
		/* Ruling A2: a missing or blank fact never blocks the alert; it is listed instead. */
		const missing = attempt(1);
		messageOf(missing).required_facts = ["caller_number"];
		messageOf(missing).facts = { caller_number: " " };
		expect(run(missing)).toMatchObject({
			outcome: "send",
			audit: { fact: null, missing_facts: ["caller_number"] },
		});
		messageOf(missing).facts = { caller_number: "+15555550142" };
		expect(run(missing)).toMatchObject({
			outcome: "send",
			audit: { missing_facts: [] },
		});
	});

	it("a customer's STOP is not the owner's, and no text silences the alert: only the owner's console opt-out for that number does (ruling A4)", () => {
		for (const stop of [
			event("stop_keyword", addMs(NOW, -hours(2)), { address: PHONE_A }),
			event("opt_out", addMs(NOW, -hours(2)), { address: PHONE_B }),
			event("opt_out", addMs(NOW, -hours(2))),
			event("stop_keyword", addMs(NOW, -hours(2)), { address: null }),
			event("inbound_message", addMs(NOW, -hours(2)), {
				address: PHONE_A,
				text: "STOP",
			}),
			event("inbound_message", addMs(NOW, -hours(2)), {
				address: PHONE_B,
				text: "cancel",
			}),
		]) {
			const input = attempt(1);
			input.events = [stop];
			expect(run(input).outcome, JSON.stringify(stop)).toBe("send");
		}
		const own = attempt(1);
		own.events = [
			event("stop_keyword", addMs(NOW, -hours(2)), { address: OWNER_PHONE }),
		];
		expect(run(own).outcome).toBe("send");
		const ownText = attempt(1);
		ownText.events = [
			event("inbound_message", addMs(NOW, -hours(2)), {
				address: OWNER_PHONE,
				text: "Quit.",
			}),
		];
		expect(run(ownText).outcome).toBe("send");
		const fromConsole = attempt(1);
		fromConsole.events = [
			event("owner_console_opt_out", addMs(NOW, -hours(2)), {
				address: OWNER_PHONE,
			}),
		];
		expectSkip(fromConsole, "opted_out");
	});

	it("reads no zone and no quiet hours: unreadable ones do not hold it, at noon or at night", () => {
		for (const now of [NOW, night]) {
			for (const quiet of [
				{ start: "24:00", end: "08:00" },
				"21:00-08:00",
				7,
				null,
				{ start: "07:00", end: "07:00" },
			]) {
				const input = withNow(attempt(1), now);
				at(input, "business").quiet_hours = quiet as Json;
				expect(run(input).outcome, JSON.stringify(quiet)).toBe("send");
			}
			for (const tz of ["Mars/Olympus", "America/Nowhere", ""]) {
				const business = withNow(attempt(1), now);
				at(business, "business").timezone = tz;
				expect(run(business).outcome, tz).toBe("send");
				const recipient = withNow(attempt(1), now);
				contactOf(recipient).timezone = tz;
				expect(run(recipient).outcome, tz).toBe("send");
			}
		}
	});

	it("property: switch on, an owner address and attempts below the limit send whatever the caps, quiet hours, zones, other history and customer STOPs", () => {
		const random = seeded(1010);
		const NOWS = [
			NOW,
			night,
			"2026-03-08T07:30:00.000Z",
			"2026-07-01T04:00:00.000Z",
		];
		const SETTINGS: Json[] = [
			{},
			{ caps: {} },
			{
				caps: {
					owner_alert: { per_contact_per_day: 1, per_trigger_per_day: 1 },
				},
			},
			{
				caps: {
					owner_alert: { per_trigger_per_day: 0, max_sends_per_trigger: 1 },
				},
			},
			{ caps: { owner_alert: { per_contact_per_day: "x" } } },
			{ caps: "garbage" },
			{ cross_function_per_contact_per_day: 0 },
			{ cross_function_per_contact_per_day: 1 },
			{ cross_function_per_contact_per_day: "x" },
			{ lead_follow_up_max_sends: 0, first_reply_window_minutes: 10 },
		];
		const QUIETS: Json[] = [
			{ start: "21:00", end: "08:00" },
			{ start: "00:00", end: "23:59" },
			{ start: "07:00", end: "07:00" },
			{ start: "25:00", end: "06:00" },
			"21:00-08:00",
			7,
			null,
		];
		const BUSINESS_ZONES = [
			"America/Toronto",
			"Asia/Kolkata",
			"Mars/Olympus",
			"America/Nowhere",
			"",
		];
		const CONTACT_ZONES: Json[] = [
			"America/Toronto",
			"Asia/Kolkata",
			"Mars/Olympus",
			"",
			null,
		];
		const CUSTOMER = [PHONE_A, PHONE_B, null];
		const OTHER_TRIGGERS = outboundTriggerIds().filter(
			(id) => id !== "owner_alert",
		);
		for (let i = 0; i < 600; i++) {
			const now = pick(random, NOWS);
			const n = 1 + Math.floor(random() * 3);
			const input = withNow(happyInput("owner_alert"), now);
			at(input, "candidate").occurrence = `attempt_${n}`;
			if (random() < 0.5)
				input.switches = Object.fromEntries(
					AUTOMATION_FUNCTIONS.map((f) => [f.switch.key, true]),
				);
			if (random() < 0.1) delete input.settings;
			else input.settings = pick(random, SETTINGS);
			at(input, "business").quiet_hours = pick(random, QUIETS);
			at(input, "business").timezone = pick(random, BUSINESS_ZONES);
			at(input, "business").name = pick(random, [BUSINESS_NAME, null, "", " "]);
			if (random() < 0.5)
				at(input, "business").owner_alert_addresses = pick(random, [
					[OWNER_PHONE, "+15555550111"],
					["+15555550111", OWNER_PHONE],
				]);
			contactOf(input).timezone = pick(random, CONTACT_ZONES);
			const ago = () => addMs(now, -minutes(1 + Math.floor(random() * 3000)));
			const history: Json[] = Array.from({ length: n - 1 }, (_, k) =>
				attemptRow(
					k + 1,
					{ status: pick(random, ["sent", "failed", "queued"]) },
					now,
				),
			);
			for (let k = Math.floor(random() * 6); k > 0; k--)
				history.push(
					pick(random, [
						attemptRow(
							1 + Math.floor(random() * 3),
							{ subject_id: OTHER_SUBJECT_ID, at: ago() },
							now,
						),
						attemptRow(1 + Math.floor(random() * 5), {
							status: "cancelled",
							idempotency_key: `fu1:cancelled${k}`,
							at: ago(),
						}),
						historyRecord({
							trigger_id: pick(random, OTHER_TRIGGERS),
							contact_id: pick(random, [OWNER_CONTACT_ID, CONTACT_ID]),
							address: pick(random, [OWNER_PHONE, PHONE_A]),
							subject_id: pick(random, [SUBJECT_ID, OTHER_SUBJECT_ID]),
							at: ago(),
							purpose: pick(random, [
								"automation",
								"owner_alert",
								"conversation_reply",
							]),
						}),
					]),
				);
			input.history = history;
			const events: Json[] = [];
			for (let k = Math.floor(random() * 5); k > 0; k--)
				events.push(
					pick(random, [
						event("stop_keyword", ago(), { address: pick(random, CUSTOMER) }),
						event("opt_out", ago(), { address: pick(random, CUSTOMER) }),
						event("inbound_message", ago(), {
							address: pick(random, CUSTOMER),
							text: pick(random, [
								"STOP",
								"cancel",
								"Quit!",
								"UNSUBSCRIBE",
								"help",
								"thanks",
							]),
						}),
						event("opt_in", ago(), { address: pick(random, CUSTOMER) }),
						event("reply", ago(), { address: pick(random, CUSTOMER) }),
						event("complaint_open", ago()),
						event("booked", ago()),
						event("declined", ago()),
						event("invalid_number_or_bounce", ago(), {
							address: pick(random, [PHONE_A, PHONE_B]),
						}),
						event("owner_acknowledged", ago(), {
							subject_id: OTHER_SUBJECT_ID,
						}),
					]),
				);
			input.events = events;
			if (random() < 0.5)
				input.consents = [
					consentRecord({
						purpose: pick(random, ["transactional", "service", "marketing"]),
						address: pick(random, [PHONE_A, OWNER_PHONE]),
						status: pick(random, ["given", "declined"]),
					}),
				];
			if (random() < 0.3) input.approval = approvalFor(input);
			const decision = run(input);
			expect(
				decision.outcome,
				`${i}: ${decision.reason} ${JSON.stringify(input)}`,
			).toBe("send");
			expect(decision.idempotency_key).toBe(keyOf(input));
		}
	});
});

describe("decide: approvals, templates and facts (E-03, E-05, E-06, E-16)", () => {
	it("E-05: an outbound message goes only on an approved template", () => {
		for (const approved of [false, "true", 1, null]) {
			const input = happyInput("missed_call");
			messageOf(input).template_approved = approved;
			expectSkip(input, "template_not_approved");
		}
	});

	it("E-05: every campaign send needs the owner's approval of that run, for that trigger", () => {
		const runs: Array<Json> = [
			null,
			{ trigger_id: "past_customer_inactive", run_id: "run-1", state: "open" },
			{ trigger_id: "pre_season", run_id: "run-1", state: "approved" },
			{ trigger_id: "past_customer_inactive", run_id: "", state: "approved" },
			"approved",
		];
		for (const runApproval of runs) {
			const input = happyInput("past_customer_inactive");
			at(input, "candidate").run_approval = runApproval;
			expectSkip(input, "run_not_approved");
		}
		const inherited = happyInput("past_customer_inactive") as Record<
			string,
			unknown
		>;
		(inherited.candidate as Record<string, unknown>).run_approval =
			Object.create({
				trigger_id: "past_customer_inactive",
				run_id: "run-1",
				state: "approved",
			});
		expectSkip(inherited, "run_not_approved");
	});

	it("E-03: a fact the message needs that is missing or blank means no send, audited with the fact's name only", () => {
		for (const facts of [
			{},
			{ visit_time: null },
			{ visit_time: "" },
			{ visit_time: "   " },
		]) {
			const input = happyInput("reminder_before_visit");
			messageOf(input).required_facts = ["visit_time"];
			messageOf(input).facts = facts;
			expect(run(input)).toMatchObject({
				reason: "missing_fact",
				audit: { fact: "visit_time" },
			});
		}
		const inherited = happyInput("reminder_before_visit") as Record<
			string,
			unknown
		>;
		const message = (
			inherited.candidate as Record<string, Record<string, unknown>>
		).message as Record<string, unknown>;
		message.required_facts = ["visit_time"];
		message.facts = Object.create({ visit_time: "09:00" });
		expect(run(inherited).outcome).toBe("skip");
		const present = happyInput("reminder_before_visit");
		messageOf(present).required_facts = ["visit_time"];
		messageOf(present).facts = { visit_time: "09:00" };
		expect(run(present).outcome).toBe("send");
	});

	it("E-16: a customer message needs the business's name; the owner's own alert does not", () => {
		for (const name of [null, "", "  "]) {
			const input = happyInput("review_after_completion");
			at(input, "business").name = name;
			expectSkip(input, "business_name_not_set");
			const alert = happyInput("owner_alert");
			at(alert, "business").name = name;
			expect(run(alert).outcome).toBe("send");
		}
		const absent = happyInput("missed_call");
		delete at(absent, "business").name;
		expectSkip(absent, "business_name_not_set");
	});

	it("E-06: a tier-4 send without an active owner-approved policy version is not sent", () => {
		for (const policy of [
			null,
			{ version_id: "policy-v1", active: false },
			{ version_id: "", active: true },
			{ version_id: "policy-v1", active: "true" },
		]) {
			const input = happyInput("referral_after_job");
			at(input, "candidate").offer_policy = policy;
			expectSkip(input, "no_active_policy");
		}
	});

	it("E-06: a tier-4 send waits for the owner's approval of that send, and goes with it", () => {
		for (const id of ["referral_after_job", "repeat_customer_offer"]) {
			const input = happyInput(id);
			const waiting = run(input);
			expect(waiting).toEqual({
				outcome: "needs_approval",
				idempotency_key: keyOf(input),
				payload_hash: sendPayloadHash(input),
				audit: expect.objectContaining({ trigger_id: id, approval_id: null }),
			});
			input.approval = approvalFor(input);
			expect(run(input)).toMatchObject({
				outcome: "send",
				audit: { approval_id: "approval-1" },
			});
		}
	});

	it("E-06: an approval for a different payload, key or policy version, an expired one, or one not approved, is no approval", () => {
		const base = happyInput("referral_after_job");
		const variants: Obj[] = [
			{ payload_hash: stablePayloadHash({ template_id: "tpl_other" }) },
			{
				idempotency_key: expectedKey({
					trigger_id: "referral_after_job",
					contact_id: CONTACT_ID,
					subject_id: OTHER_SUBJECT_ID,
					occurrence: "first",
				}),
			},
			{ policy_version_id: "policy-v0" },
			{ expires_at: addMs(NOW, -1) },
			{ expires_at: NOW },
			{ expires_at: "tomorrow" },
			{ state: "open" },
			{ state: "declined" },
			{ state: "expired" },
			{ kind: "owner_action" },
			{ id: "" },
		];
		for (const variant of variants) {
			const input = clone(base);
			input.approval = approvalFor(input, variant);
			expect(run(input).outcome, JSON.stringify(variant)).toBe(
				"needs_approval",
			);
		}
		const changedFacts = clone(base);
		changedFacts.approval = approvalFor(changedFacts);
		messageOf(changedFacts).facts = { reward: "a different reward" };
		expect(run(changedFacts).outcome).toBe("needs_approval");
		const inherited = clone(base) as Record<string, unknown>;
		inherited.approval = Object.create(approvalFor(base));
		expect(run(inherited).outcome).toBe("needs_approval");
		for (const junk of ["approved", 1, [approvalFor(base)]]) {
			const input = clone(base) as Record<string, unknown>;
			input.approval = junk;
			expect(run(input).outcome).toBe("needs_approval");
		}
	});

	it("E-06: a tier-1 trigger does not wait for a per-send approval", () => {
		const input = happyInput("review_after_completion");
		input.approval = null;
		expect(run(input).outcome).toBe("send");
	});
});

describe("decide: quiet hours in the recipient's zone (E-19)", () => {
	const night = "2026-11-17T03:00:00.000Z";
	const morning = "2026-11-17T13:00:00.000Z";

	it("E-19: inside quiet hours a send is deferred to the end of them", () => {
		expect(
			run(withNow(happyInput("review_after_completion"), night)),
		).toMatchObject({
			outcome: "defer",
			reason: "quiet_hours",
			not_before: morning,
		});
	});

	it("E-19: across a daylight-saving change the deferral lands on local 08:00", () => {
		expect(
			run(
				withNow(
					happyInput("review_after_completion"),
					"2026-03-08T06:00:00.000Z",
				),
			).not_before,
		).toBe("2026-03-08T12:00:00.000Z");
		expect(
			run(
				withNow(
					happyInput("review_after_completion"),
					"2026-11-01T05:00:00.000Z",
				),
			).not_before,
		).toBe("2026-11-01T13:00:00.000Z");
	});

	it("E-19: a send not yet due is deferred to its due time, or to the end of quiet hours if that falls inside them", () => {
		const later = happyInput("review_after_completion");
		at(later, "candidate").due_at = addMs(NOW, hours(2));
		expect(run(later)).toMatchObject({
			outcome: "defer",
			reason: "not_due",
			not_before: "2026-11-16T19:00:00.000Z",
		});
		const lateNight = happyInput("review_after_completion");
		at(lateNight, "candidate").due_at = "2026-11-17T04:00:00.000Z";
		expect(run(lateNight)).toMatchObject({
			outcome: "defer",
			reason: "not_due",
			not_before: morning,
		});
	});

	it("E-19: the recipient's zone decides, not the business's", () => {
		const input = withNow(
			happyInput("review_after_completion"),
			"2026-11-16T15:00:00.000Z",
		);
		expect(run(input).outcome).toBe("send");
		contactOf(input).timezone = "America/Los_Angeles";
		expect(run(input)).toMatchObject({
			outcome: "defer",
			reason: "quiet_hours",
			not_before: "2026-11-16T16:00:00.000Z",
		});
	});

	it("E-19: recipient zone unknown: a service message uses the business zone; a marketing send does not go", () => {
		const service = withNow(
			happyInput("review_after_completion"),
			"2026-11-16T15:00:00.000Z",
		);
		contactOf(service).timezone = null;
		expect(run(service).outcome).toBe("send");
		delete contactOf(service).timezone;
		expect(run(service).outcome).toBe("send");
		for (const id of [
			"past_customer_inactive",
			"pre_season",
			"referral_after_job",
		]) {
			const marketing = happyInput(id);
			contactOf(marketing).timezone = null;
			expectSkip(marketing, "recipient_timezone_unknown");
		}
	});

	it("E-19: no quiet hours configured means no window to send in; quiet all day leaves no instant", () => {
		const unset = happyInput("review_after_completion");
		at(unset, "business").quiet_hours = null;
		expectSkip(unset, "quiet_hours_not_set");
		const always = happyInput("review_after_completion");
		at(always, "business").quiet_hours = { start: "07:00", end: "07:00" };
		expectSkip(always, "no_send_window");
	});

	it("E-19: a message with a latest useful time is skipped when that time has passed or the deferral would pass it", () => {
		const passed = happyInput("reminder_before_visit");
		at(passed, "candidate").latest_at = addMs(NOW, -minutes(1));
		expectSkip(passed, "window_passed");
		const tooLate = withNow(happyInput("reminder_before_visit"), night);
		at(tooLate, "candidate").latest_at = "2026-11-17T12:00:00.000Z";
		expectSkip(tooLate, "window_passed");
		const inTime = withNow(happyInput("reminder_before_visit"), night);
		at(inTime, "candidate").latest_at = "2026-11-17T14:00:00.000Z";
		expect(run(inTime)).toMatchObject({
			outcome: "defer",
			not_before: morning,
		});
		const exactly = happyInput("reminder_before_visit");
		at(exactly, "candidate").latest_at = NOW;
		expect(run(exactly).outcome).toBe("send");
	});

	it("E-19: quiet hours never delay the owner's emergency alert", () => {
		expect(run(withNow(happyInput("owner_alert"), night)).outcome).toBe("send");
	});

	it("E-19: the one exception: 16's direct first reply within the configured minutes goes at once", () => {
		const input = withNow(happyInput("first_reply_written"), night);
		at(input, "settings").first_reply_window_minutes = 10;
		at(input, "candidate").started_at = addMs(night, -minutes(2));
		at(input, "candidate").due_at = addMs(night, -minutes(2));
		expect(run(input).outcome).toBe("send");
		at(input, "candidate").started_at = addMs(night, -minutes(30));
		expect(run(input)).toMatchObject({
			outcome: "defer",
			reason: "quiet_hours",
			not_before: morning,
		});
	});

	it("E-19: without a configured window there is no exception, and no other trigger has it", () => {
		const unset = withNow(happyInput("first_reply_written"), night);
		at(unset, "candidate").started_at = addMs(night, -minutes(2));
		expect(run(unset).outcome).toBe("defer");
		const missed = withNow(happyInput("missed_call"), night);
		at(missed, "settings").first_reply_window_minutes = 10;
		at(missed, "candidate").started_at = addMs(night, -minutes(2));
		expect(run(missed)).toMatchObject({
			outcome: "defer",
			not_before: morning,
		});
	});
});

describe("decide: precedence", () => {
	it("opted out before no consent; no consent before a stop; a stop before already sent; already sent before caps", () => {
		const input = happyInput("estimate_day_2_5_10");
		input.events = [
			event("stop_keyword", addMs(NOW, -hours(2))),
			event("reply", addMs(NOW, -minutes(5))),
		];
		input.consents = [];
		input.history = [
			historyRecord({
				idempotency_key: keyOf(input),
				trigger_id: "estimate_day_2_5_10",
				subject_id: SUBJECT_ID,
			}),
		];
		input.settings = {};
		expectSkip(input, "opted_out");
		input.events = [event("reply", addMs(NOW, -minutes(5)))];
		expectSkip(input, "no_consent");
		input.consents = [consentRecord()];
		expectSkip(input, "stopped");
		input.events = [];
		expectSkip(input, "already_sent");
		input.history = [];
		expectSkip(input, "cap_not_set");
	});

	it("a tier-4 send in quiet hours is deferred first and asks for approval only when it could go", () => {
		const input = withNow(
			happyInput("referral_after_job"),
			"2026-11-17T03:00:00.000Z",
		);
		expect(run(input).outcome).toBe("defer");
	});
});

describe("decide: properties over generated input (seeded, no dependency)", () => {
	const ALL_KEYS = AUTOMATION_FUNCTIONS.map((f) => f.switch.key);
	const TRIGGERS = [...distinctTriggers().keys()];
	const INSTANTS = [
		NOW,
		addMs(NOW, -hours(1)),
		addMs(NOW, -hours(30)),
		addMs(NOW, hours(3)),
		"2026-11-17T03:00:00.000Z",
		"2026-03-08T06:00:00.000Z",
		"garbage",
		"2026-02-30T10:00:00Z",
		"",
	];
	const KINDS = [
		"reply",
		"stop_keyword",
		"opt_out",
		"opt_in",
		"inbound_message",
		"complaint_open",
		"booked",
		"declined",
		"owner_acknowledged",
		"invalid_number_or_bounce",
		"contact_deleted",
		"sequence_finished",
		"__proto__",
		"nope",
	];
	const TEXTS = [
		"STOP",
		"stop!",
		"please don't stop sending",
		"HELP",
		"thanks",
		"\u{ff33}\u{ff34}\u{ff2f}\u{ff30}",
		"",
	];
	const ZONES = [
		"America/Toronto",
		"America/Vancouver",
		"Asia/Kolkata",
		"Mars/Olympus",
		null,
	];

	function generate(random: () => number): Obj {
		const input = happyInput(pick(random, TRIGGERS));
		if (random() < 0.15)
			input.trigger_id = pick(random, [
				...TRIGGERS,
				"__proto__",
				"constructor",
				"nope",
			]);
		const switches: Obj = {};
		for (const key of ALL_KEYS)
			if (random() < 0.2)
				switches[key] = pick(random, [true, true, false, "true", 1]);
		if (random() < 0.5) input.switches = switches;
		if (random() < 0.1) input.now = pick(random, INSTANTS);
		else if (random() < 0.3)
			Object.assign(input, withNow(input, pick(random, INSTANTS.slice(0, 6))));
		if (random() < 0.4)
			input.consents = Array.from({ length: Math.floor(random() * 3) }, () =>
				consentRecord({
					purpose: pick(random, [
						"transactional",
						"service",
						"marketing",
						"other",
					]),
					status: pick(random, ["given", "given", "declined", "disclosed"]),
					address: pick(random, [PHONE_A, PHONE_B, OWNER_PHONE]),
					recorded_at: pick(random, INSTANTS),
					revoked_at: pick(random, [null, null, NOW]),
				}),
			);
		if (random() < 0.5)
			input.events = Array.from({ length: Math.floor(random() * 4) }, () =>
				event(pick(random, KINDS), pick(random, INSTANTS.slice(0, 6)), {
					address: pick(random, [PHONE_A, PHONE_B, OWNER_PHONE, null]),
					text: pick(random, TEXTS),
					subject_id: pick(random, [SUBJECT_ID, OTHER_SUBJECT_ID, null]),
				}),
			);
		if (random() < 0.4)
			input.history = Array.from({ length: Math.floor(random() * 4) }, () =>
				historyRecord({
					trigger_id: pick(random, TRIGGERS),
					status: pick(random, ["sent", "queued", "cancelled", "failed"]),
					at: pick(random, INSTANTS.slice(0, 5)),
					purpose: pick(random, [
						"automation",
						"owner_alert",
						"conversation_reply",
					]),
					idempotency_key:
						random() < 0.2 ? keyOf(input) : "fu1:ffffffffffffffff",
				}),
			);
		if (random() < 0.2) contactOf(input).timezone = pick(random, ZONES);
		if (random() < 0.1)
			at(input, "business").timezone = pick(random, [
				"America/Toronto",
				"Mars/Olympus",
				"",
			]);
		if (random() < 0.1)
			at(input, "business").quiet_hours = pick(random, [
				null,
				{ start: "07:00", end: "07:00" },
				{ start: "22:00", end: "06:00" },
				{ start: "25:00", end: "06:00" },
			]);
		if (random() < 0.2)
			input.approval = safeApproval(
				input,
				random() < 0.5 ? {} : { expires_at: NOW },
			);
		if (random() < 0.1)
			input.settings = pick(random, [
				{},
				{ caps: {} },
				{ cross_function_per_contact_per_day: 3 },
			]);
		if (random() < 0.1)
			contactOf(input).channel = pick(random, ["email", "voice"]);
		if (random() < 0.05)
			delete at(input, "candidate")[
				pick(random, ["contact", "subject", "message", "occurrence"])
			];
		return input;
	}

	/** An approval matching the input when it can be built; generated inputs may lack parts. */
	function safeApproval(input: Obj, overrides: Obj = {}): Json {
		try {
			return approvalFor(input, overrides);
		} catch {
			return null;
		}
	}

	const RUNS = 800;

	it("for any input the decision is one of the four outcomes with a listed reason, and never throws", () => {
		const random = seeded(2026_11_16);
		for (let i = 0; i < RUNS; i++) {
			const input = generate(random);
			let decision: Record<string, unknown> = {};
			expect(() => {
				decision = decide(input) as unknown as Record<string, unknown>;
			}).not.toThrow();
			const outcome = String(decision.outcome);
			expect(OUTCOMES as readonly string[]).toContain(outcome);
			expect(Object.keys(decision).sort()).toEqual(
				[...(DECISION_KEYS[outcome] ?? [])].sort(),
			);
			expect(Object.keys(decision.audit as object).sort()).toEqual(AUDIT_KEYS);
			if (outcome === "skip")
				expect(SKIP_REASONS as readonly string[]).toContain(decision.reason);
			if (outcome === "defer") {
				expect(DEFER_REASONS as readonly string[]).toContain(decision.reason);
				expect(Date.parse(String(decision.not_before))).toBeGreaterThan(
					Date.parse(String(input.now)),
				);
				expect(new Date(String(decision.not_before)).toISOString()).toBe(
					decision.not_before,
				);
			}
		}
		const garbage: unknown[] = [
			null,
			1,
			"x",
			[],
			{},
			{ now: NOW },
			{ trigger_id: "missed_call", now: NOW },
			{
				trigger_id: "missed_call",
				now: NOW,
				switches: { [fn(1).switch.key]: true },
			},
		];
		for (const input of garbage) expect(run(input).outcome).toBe("skip");
	});

	it("E-01: with every switch off no input yields a send", () => {
		const random = seeded(101);
		for (let i = 0; i < RUNS; i++) {
			const input = generate(random);
			input.switches =
				random() < 0.5
					? {}
					: Object.fromEntries(ALL_KEYS.map((k) => [k, false]));
			if (random() < 0.5) input.approval = safeApproval(input);
			expect(run(input).outcome).not.toBe("send");
		}
	});

	it("E-14: after a STOP no input yields a send", () => {
		const random = seeded(202);
		for (let i = 0; i < RUNS; i++) {
			const input = generate(random);
			input.switches = Object.fromEntries(ALL_KEYS.map((k) => [k, true]));
			const events = Array.isArray(input.events)
				? input.events.filter((e) => (e as Obj).kind !== "opt_in")
				: [];
			/* The owner alert is silenced only by the owner's console opt-out for its
			 * number (rulings 1 and A4); every other trigger by a STOP from either of the
			 * contact's numbers. */
			const owner = input.trigger_id === "owner_alert";
			if (owner)
				events.push(
					event("owner_console_opt_out", pick(random, INSTANTS.slice(0, 3)), {
						address: OWNER_PHONE,
					}),
				);
			else
				events.push(
					pick(random, [
						event("stop_keyword", pick(random, INSTANTS.slice(0, 3)), {
							address: pick(random, [PHONE_A, PHONE_B, OWNER_PHONE]),
						}),
						event("opt_out", addMs(NOW, -hours(400))),
						event("inbound_message", addMs(NOW, -hours(2)), {
							address: PHONE_A,
							text: pick(random, [
								"STOP",
								" stop. ",
								"\u{ff53}\u{ff54}\u{ff4f}\u{ff50}",
							]),
						}),
					]),
				);
			input.events = events;
			expect(run(input).outcome).not.toBe("send");
		}
	});

	it("E-04: without the required consent (and with no owner address configured) no input yields a send", () => {
		const random = seeded(303);
		for (let i = 0; i < RUNS; i++) {
			const input = generate(random);
			input.switches = Object.fromEntries(ALL_KEYS.map((k) => [k, true]));
			const basisPurpose =
				random() < 0.5
					? []
					: [consentRecord({ purpose: "transactional", address: PHONE_B })];
			input.consents = basisPurpose;
			at(input, "business").owner_alert_addresses = [];
			expect(run(input).outcome).not.toBe("send");
		}
	});

	it("E-18: with only service and transactional records, no marketing trigger yields a send", () => {
		const random = seeded(404);
		const marketing = TRIGGERS.filter((id) =>
			distinctTriggers()
				.get(id)
				?.owners.some((f) => f.consent.basis === "marketing"),
		);
		expect(marketing.length).toBeGreaterThan(8);
		for (let i = 0; i < RUNS / 2; i++) {
			const input = generate(random);
			input.trigger_id = pick(random, marketing);
			input.switches = Object.fromEntries(ALL_KEYS.map((k) => [k, true]));
			input.consents = [
				consentRecord({ purpose: "service" }),
				consentRecord({ purpose: "transactional", id: "c2" }),
			];
			expect(run(input).outcome).not.toBe("send");
		}
	});

	it("a decision is a pure function of its input: same input, same output, input not mutated", () => {
		const random = seeded(505);
		for (let i = 0; i < RUNS / 2; i++) {
			const input = deepFreeze(generate(random));
			const before = JSON.stringify(input);
			const first = decide(input);
			const second = decide(input);
			expect(second).toEqual(first);
			expect(JSON.stringify(input)).toBe(before);
		}
		expect(run(deepFreeze(happyInput("missed_call"))).outcome).toBe("send");
	});

	it("E-07: the key is the same however the input's keys are ordered", () => {
		const input = happyInput("estimate_day_2_5_10");
		const reversed = Object.fromEntries(Object.entries(input).reverse()) as Obj;
		const candidate = at(reversed, "candidate");
		reversed.candidate = Object.fromEntries(
			Object.entries(candidate).reverse(),
		) as Obj;
		expect(run(reversed)).toEqual(run(input));
		expect(run(input).idempotency_key).toBe(keyOf(input));
	});
});
