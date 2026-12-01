import { describe, expect, it } from "vitest";
import { AUTOMATION_FUNCTIONS } from "../../../../src/domain/automations/index.js";
import {
	addMs,
	approvalFor,
	at,
	basisOf,
	CONTACT_ID,
	clone,
	distinctTriggers,
	event,
	expectedKey,
	happyInput,
	historyRecord,
	hours,
	isOutbound,
	minutes,
	NOW,
	type Obj,
	OTHER_CONTACT_ID,
	OTHER_SUBJECT_ID,
	OWNER_CONTACT_ID,
	OWNER_PHONE,
	PHONE_A,
	PHONE_B,
	run,
	SUBJECT_ID,
	triggerEntries,
} from "./fixtures.js";

/*
 * Every one of the 30 functions and every one of its triggers, exercised by data taken
 * from the registry itself. A trigger added, removed or renamed in the registry fails the
 * counts below until it is covered here. Inbound triggers (owner_approval
 * inbound_tool_tiers_apply) are the call's own tools: the follow-up engine never sends for
 * them, so for those the proof is that every candidate is `not_outbound`.
 */

const ENTRIES = triggerEntries();
const DISTINCT = distinctTriggers();
const OUTBOUND = ENTRIES.filter((e) => isOutbound(e.trigger));
const INBOUND = ENTRIES.filter((e) => !isOutbound(e.trigger));
const NIGHT = "2026-11-17T03:00:00.000Z";
const MORNING = "2026-11-17T13:00:00.000Z";

const label = (e: { fn: { number: number }; trigger: { id: string } }) =>
	`function ${e.fn.number} ${e.trigger.id}`;

/** The happy input for this trigger with only this function's switch on. */
function input(e: {
	fn: { switch: { key: string } };
	trigger: { id: string };
}): Obj {
	const value = happyInput(e.trigger.id);
	value.switches = { [e.fn.switch.key]: true };
	return value;
}

function withNow(value: Obj, now: string): Obj {
	const copy = clone(value);
	copy.now = now;
	at(copy, "candidate").started_at = addMs(now, -hours(1));
	at(copy, "candidate").due_at = addMs(now, -hours(1));
	return copy;
}

describe("all 30: the registry's triggers, counted", () => {
	it("covers 30 functions, 39 (function, trigger) pairs, 33 distinct triggers: 25 outbound, 8 inbound", () => {
		expect(AUTOMATION_FUNCTIONS).toHaveLength(30);
		expect(ENTRIES).toHaveLength(39);
		expect(DISTINCT.size).toBe(33);
		expect(
			[...DISTINCT.values()].filter((o) => isOutbound(o.trigger)),
		).toHaveLength(25);
		expect(
			[...DISTINCT.values()].filter((o) => !isOutbound(o.trigger)),
		).toHaveLength(8);
		expect(OUTBOUND.length + INBOUND.length).toBe(ENTRIES.length);
	});

	it("names every trigger id, so a renamed trigger is noticed", () => {
		expect([...DISTINCT.keys()].sort()).toEqual(
			[
				"announcement_run",
				"booking_after_hours",
				"booking_on_call",
				"call_after_hours",
				"call_forwarded_busy_or_no_answer",
				"cancel_request_on_call",
				"check_in_after_completion",
				"cold_lead_30_60_90",
				"emergency_screen",
				"estimate_day_2_5_10",
				"first_reply_call",
				"first_reply_written",
				"hold_about_to_lapse",
				"hold_not_gone_ahead",
				"intake_on_call",
				"job_anniversary",
				"job_event_sendable",
				"lapsed_buyer",
				"missed_call",
				"new_lead_not_reached",
				"no_show_rebook",
				"owner_alert",
				"past_customer_inactive",
				"pre_season",
				"product_quote_day_2_5_10",
				"referral_after_job",
				"reminder_before_visit",
				"reminder_other_appointment_types",
				"repeat_customer_offer",
				"review_after_completion",
				"second_phase_mentioned",
				"warranty_check",
				"yearly_maintenance",
			].sort(),
		);
	});

	it("gives every function at least one trigger exercised below", () => {
		const covered = new Set(ENTRIES.map((e) => e.fn.number));
		expect([...covered].sort((a, b) => a - b)).toEqual(
			Array.from({ length: 30 }, (_, i) => i + 1),
		);
	});
});

describe("all 30: every outbound trigger decides from what it is given", () => {
	it("E-01..E-19: a satisfying candidate with its own function's switch on and the right consent is sent (tier 4: needs approval, then sent)", () => {
		for (const e of OUTBOUND) {
			const value = input(e);
			const decision = run(value);
			if (e.trigger.tier === 4) {
				expect(decision.outcome, label(e)).toBe("needs_approval");
				value.approval = approvalFor(value);
				expect(run(value).outcome, label(e)).toBe("send");
			} else
				expect(decision.outcome, `${label(e)} ${decision.reason}`).toBe("send");
			expect(decision.audit.trigger_id, label(e)).toBe(e.trigger.id);
			expect(decision.audit.function_number, label(e)).toBe(e.fn.number);
			expect(decision.audit.switch_key, label(e)).toBe(e.fn.switch.key);
		}
	});

	it("E-02: a function whose needs are missing from the schema is still decided from the supplied facts (the engine does not query)", () => {
		const stillMissing: string[] = [];
		for (const e of OUTBOUND) {
			const missing = e.fn.needs.filter((n) => n.state === "missing");
			if (missing.length === 0) continue;
			for (const n of missing)
				stillMissing.push(`${e.fn.number} ${n.value ?? n.field}`);
			const value = input(e);
			if (e.trigger.tier === 4) value.approval = approvalFor(value);
			expect(run(value).outcome, label(e)).toBe("send");
		}
		/* REG-GREEN: the registry no longer claims the engine's own tables missing, so only the
		 * entries still short of a field (1 and 26: an unanswered call; 16: a chat session) remain. */
		expect([...new Set(stillMissing)].sort()).toEqual([
			"1 not_answered",
			"16 a web chat session (phase 6)",
			"26 not_answered",
		]);
	});

	it("E-01: the same candidate with its switch off is not sent", () => {
		for (const e of OUTBOUND) {
			const value = input(e);
			value.switches = { [e.fn.switch.key]: false };
			expect(run(value).reason, label(e)).toBe("switch_off");
		}
	});

	it("E-01: with only one function's switch on, no trigger of another function is sent", () => {
		for (const f of AUTOMATION_FUNCTIONS) {
			for (const [id, { owners, trigger }] of DISTINCT) {
				if (!isOutbound(trigger)) continue;
				if (owners.some((o) => o.number === f.number)) continue;
				const value = happyInput(id);
				value.switches = { [f.switch.key]: true };
				expect(run(value).reason, `${f.number} -> ${id}`).toBe("switch_off");
			}
		}
	});

	it("E-04: the same candidate without its consent is not sent (owner alert: without a configured owner address)", () => {
		for (const e of OUTBOUND) {
			const value = input(e);
			if (basisOf(e.trigger.id) === "owner_internal") {
				at(value, "business").owner_alert_addresses = [];
				expect(run(value).reason, label(e)).toBe("not_owner_address");
			} else {
				value.consents = [];
				expect(run(value).reason, label(e)).toBe("no_consent");
			}
		}
	});

	it("E-14: the same candidate after a STOP is not sent (owner alert: after the owner's console opt-out, ruling A4)", () => {
		for (const e of OUTBOUND) {
			const value = input(e);
			const owner = basisOf(e.trigger.id) === "owner_internal";
			value.events = [
				event(
					owner ? "owner_console_opt_out" : "stop_keyword",
					addMs(NOW, -hours(48)),
					{ address: owner ? OWNER_PHONE : PHONE_A },
				),
			];
			if (e.trigger.tier === 4) value.approval = approvalFor(value);
			expect(run(value).reason, label(e)).toBe("opted_out");
		}
	});

	it("E-14: after a STOP from the contact's other number, nothing is sent to this one either", () => {
		for (const e of OUTBOUND) {
			if (basisOf(e.trigger.id) === "owner_internal") continue;
			const value = input(e);
			value.events = [
				event("inbound_message", addMs(NOW, -hours(48)), {
					address: PHONE_B,
					text: "Stop",
				}),
			];
			expect(run(value).reason, label(e)).toBe("opted_out");
		}
	});

	it("stops on an open complaint exactly the triggers the registry says stop on it", () => {
		let stopping = 0;
		for (const e of OUTBOUND) {
			const value = input(e);
			value.events = [event("complaint_open", addMs(NOW, -hours(200)))];
			if (e.trigger.tier === 4) value.approval = approvalFor(value);
			const decision = run(value);
			if (e.trigger.stop_conditions.includes("complaint_open")) {
				stopping++;
				expect(decision, label(e)).toMatchObject({
					outcome: "skip",
					reason: "stopped",
					audit: { stop: "complaint_open" },
				});
			} else expect(decision.outcome, label(e)).toBe("send");
		}
		expect(stopping).toBeGreaterThan(20);
	});

	it("stops on each of the trigger's own conditions recorded after it started", () => {
		const GLOBAL = [
			"stop_keyword",
			"opt_out",
			"invalid_number_or_bounce",
			"contact_deleted",
		];
		for (const e of OUTBOUND)
			for (const condition of e.trigger.stop_conditions) {
				if (GLOBAL.includes(condition)) continue;
				const value = input(e);
				value.events = [event(condition, addMs(NOW, -minutes(5)))];
				const decision = run(value);
				/* Rulings A1 and A3: the owner alert reads only events about its own
				 * number or this emergency, so a condition naming no subject is not its. */
				if (basisOf(e.trigger.id) === "owner_internal") {
					expect(decision.outcome, `${label(e)} ${condition}`).toBe("send");
					value.events = [
						event(condition, addMs(NOW, -minutes(5)), {
							subject_id: SUBJECT_ID,
						}),
					];
					expect(run(value).reason, `${label(e)} ${condition}`).toBe("stopped");
					continue;
				}
				expect(decision.reason, `${label(e)} ${condition}`).toBe("stopped");
			}
	});

	it("E-19: inside quiet hours the candidate is deferred to the end of them; the owner alert is never delayed; 16's direct reply goes at once", () => {
		for (const e of OUTBOUND) {
			const value = withNow(input(e), NIGHT);
			if (e.trigger.tier === 4)
				value.approval = approvalFor(value, {
					expires_at: addMs(NIGHT, hours(12)),
				});
			const decision = run(value);
			if (e.trigger.caps.quiet_hours === "not_applicable") {
				expect(decision.outcome, label(e)).toBe("send");
				continue;
			}
			expect(decision, label(e)).toMatchObject({
				outcome: "defer",
				reason: "quiet_hours",
				not_before: MORNING,
			});
			if (
				e.trigger.caps.quiet_hours === "recipient_local_except_direct_reply"
			) {
				at(value, "settings").first_reply_window_minutes = 10;
				at(value, "candidate").started_at = addMs(NIGHT, -minutes(3));
				expect(run(value).outcome, label(e)).toBe("send");
			}
		}
	});

	it("E-08: over the per-trigger daily cap the candidate is not sent; the owner alert has no daily cap (ruling 1)", () => {
		let alerts = 0;
		for (const e of OUTBOUND) {
			const value = input(e);
			const owner = basisOf(e.trigger.id) === "owner_internal";
			if (owner)
				value.settings = {
					caps: { [e.trigger.id]: { per_trigger_per_day: 1 } },
				};
			else at(value, "settings", "caps", e.trigger.id).per_trigger_per_day = 1;
			value.history = [
				historyRecord({
					trigger_id: e.trigger.id,
					contact_id: OTHER_CONTACT_ID,
					address: "+15555550199",
					subject_id: OTHER_SUBJECT_ID,
				}),
			];
			if (owner) {
				alerts++;
				expect(run(value).outcome, label(e)).toBe("send");
				continue;
			}
			expect(run(value), label(e)).toMatchObject({
				reason: "cap_reached",
				audit: { cap: "per_trigger_per_day" },
			});
		}
		expect(alerts).toBe(1);
	});

	it("E-08: over the per-contact daily cap of the trigger the candidate is not sent; the owner alert has none (ruling 1)", () => {
		for (const e of OUTBOUND) {
			const value = input(e);
			const owner = basisOf(e.trigger.id) === "owner_internal";
			const cap = e.trigger.caps.per_contact_per_day ?? 5;
			value.history = Array.from({ length: cap }, (_, i) =>
				historyRecord({
					trigger_id: e.trigger.id,
					contact_id: owner ? OWNER_CONTACT_ID : CONTACT_ID,
					address: owner ? OWNER_PHONE : PHONE_A,
					subject_id: `other-${i}`,
					purpose: owner ? "owner_alert" : "automation",
				}),
			);
			if (owner) {
				expect(run(value).outcome, label(e)).toBe("send");
				continue;
			}
			expect(run(value), label(e)).toMatchObject({
				reason: "cap_reached",
				audit: { cap: "per_contact_per_day" },
			});
		}
	});

	it("E-07: the candidate already sent (the same idempotency key) is not sent again", () => {
		for (const e of OUTBOUND) {
			const value = input(e);
			const contact = at(value, "candidate", "contact");
			const key = expectedKey({
				trigger_id: e.trigger.id,
				contact_id: String(contact.id),
				subject_id: String(at(value, "candidate", "subject").id),
				occurrence: String(at(value, "candidate").occurrence),
			});
			expect(run(value).idempotency_key, label(e)).toBe(key);
			value.history = [
				historyRecord({
					idempotency_key: key,
					trigger_id: e.trigger.id,
					at: "2026-01-01T00:00:00.000Z",
				}),
			];
			expect(run(value).reason, label(e)).toBe("already_sent");
		}
	});

	it("E-06: a tier-4 trigger with an approval for a different payload, or an expired approval, still needs approval", () => {
		const tier4 = OUTBOUND.filter((e) => e.trigger.tier === 4);
		expect(tier4.map((e) => e.trigger.id).sort()).toEqual([
			"referral_after_job",
			"repeat_customer_offer",
		]);
		for (const e of tier4) {
			const other = input(e);
			other.approval = approvalFor(other, { payload_hash: "0000000000000000" });
			expect(run(other).outcome, label(e)).toBe("needs_approval");
			const expired = input(e);
			expired.approval = approvalFor(expired, {
				expires_at: addMs(NOW, -minutes(1)),
			});
			expect(run(expired).outcome, label(e)).toBe("needs_approval");
		}
	});

	it("E-05: every campaign trigger needs the owner's approval of the run", () => {
		const campaigns = OUTBOUND.filter(
			(e) => e.trigger.owner_approval === "each_run",
		);
		expect(campaigns.length).toBeGreaterThan(5);
		for (const e of campaigns) {
			const value = input(e);
			at(value, "candidate").run_approval = null;
			expect(run(value).reason, label(e)).toBe("run_not_approved");
		}
	});

	it("E-19: every marketing trigger refuses a recipient whose time zone is unknown", () => {
		for (const e of OUTBOUND) {
			if (basisOf(e.trigger.id) !== "marketing") continue;
			const value = input(e);
			at(value, "candidate", "contact").timezone = null;
			expect(run(value).reason, label(e)).toBe("recipient_timezone_unknown");
		}
	});
});

describe("all 30: shared triggers (ruling 2026-11-16)", () => {
	it("runs a shared trigger under each owner's switch alone with one key, and names the lowest owner when several are on", () => {
		for (const [id, { owners }] of DISTINCT) {
			if (owners.length < 2) continue;
			const keys = new Set<string | null>();
			for (const owner of owners) {
				const value = happyInput(id);
				value.switches = { [owner.switch.key]: true };
				const decision = run(value);
				expect(decision.outcome, `${id} by ${owner.number}`).toBe("send");
				expect(decision.audit.function_number, `${id} by ${owner.number}`).toBe(
					owner.number,
				);
				keys.add(decision.idempotency_key);
			}
			expect(keys.size, id).toBe(1);
			const all = happyInput(id);
			all.switches = Object.fromEntries(
				owners.map((o) => [o.switch.key, true]),
			);
			expect(run(all).audit.function_number, id).toBe(owners[0]?.number);
		}
	});

	it("sends a shared trigger once even with all its owners on: the second decision sees the first send", () => {
		for (const [id, { owners }] of DISTINCT) {
			if (owners.length < 2) continue;
			const first = happyInput(id);
			first.switches = Object.fromEntries(
				owners.map((o) => [o.switch.key, true]),
			);
			const key = run(first).idempotency_key;
			const second = clone(first);
			second.switches = { [owners[owners.length - 1]?.switch.key ?? ""]: true };
			second.history = [
				historyRecord({
					idempotency_key: key,
					trigger_id: id,
					subject_id: OTHER_SUBJECT_ID,
					at: NOW,
				}),
			];
			expect(run(second).reason, id).toBe("already_sent");
		}
	});
});

describe("all 30: inbound triggers are not the engine's to send", () => {
	it("E-09: every inbound trigger of every function is not_outbound, whatever the switches", () => {
		expect(INBOUND.map((e) => e.trigger.id).sort()).toEqual(
			[
				"booking_after_hours",
				"booking_on_call",
				"call_after_hours",
				"call_forwarded_busy_or_no_answer",
				"cancel_request_on_call",
				"emergency_screen",
				"first_reply_call",
				"intake_on_call",
			].sort(),
		);
		for (const e of INBOUND) {
			for (const switches of [{}, { [e.fn.switch.key]: true }]) {
				const value = happyInput("missed_call");
				value.trigger_id = e.trigger.id;
				value.switches = switches;
				at(value, "candidate", "subject").entity = e.trigger.entity;
				expect(run(value).reason, label(e)).toBe("not_outbound");
			}
		}
	});
});
