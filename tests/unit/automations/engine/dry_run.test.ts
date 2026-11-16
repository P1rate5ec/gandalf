import { describe, expect, it } from "vitest";
import { dryRun } from "../../../../src/domain/automations/engine/dry_run.js";
import {
	maskEmailField,
	maskPhoneField,
} from "../../../../src/domain/safety/mask_contact_data.js";
import {
	addMs,
	at,
	clone,
	consentRecord,
	deepFreeze,
	EMAIL_A,
	event,
	happyInput,
	hours,
	type Obj,
	PHONE_A,
	run,
} from "./fixtures.js";

/*
 * dry_run.ts (spec E-12, E-02, E-11):
 *   dryRun(inputs: unknown): {
 *     entries: Array<{ index: number; outcome: string; reason: string | null;
 *       trigger_id: string | null; function_number: number | null; switch_key: string | null;
 *       consent_record_id: string | null; recipient: string | null;
 *       channel: "sms" | "email" | null; not_before: string | null;
 *       idempotency_key: string | null }>;
 *     totals: { send: number; defer: number; skip: number; needs_approval: number };
 *     by_trigger: Array<{ trigger_id: string; send: number; defer: number; skip: number;
 *       needs_approval: number }>   sorted by trigger_id; inputs with no known trigger are
 *       counted in totals only }
 * One entry per input, in order, each exactly what decide() says for that input. The
 * recipient is masked: maskPhoneField(address) for sms, maskEmailField(address) for email,
 * null when the input has no usable address or channel. Not an array: no entries, all
 * totals zero. No side effects, nothing thrown.
 */

const ENTRY_KEYS = [
	"channel",
	"consent_record_id",
	"function_number",
	"idempotency_key",
	"index",
	"not_before",
	"reason",
	"recipient",
	"switch_key",
	"trigger_id",
];

function emailInput(): Obj {
	const input = happyInput("review_after_completion");
	at(input, "candidate", "contact").address = EMAIL_A;
	at(input, "candidate", "contact").channel = "email";
	input.consents = [consentRecord({ address: EMAIL_A, channel: "email" })];
	return input;
}

function candidates(): Obj[] {
	const send = happyInput("missed_call");
	const skipped = happyInput("review_after_completion");
	skipped.events = [
		event("stop_keyword", addMs(String(skipped.now), -hours(2)), {
			address: PHONE_A,
		}),
	];
	const deferred = happyInput("reminder_before_visit");
	deferred.now = "2026-11-17T03:00:00.000Z";
	at(deferred, "candidate").started_at = "2026-11-17T02:00:00.000Z";
	at(deferred, "candidate").due_at = "2026-11-17T02:00:00.000Z";
	const approval = happyInput("referral_after_job");
	return [send, skipped, deferred, approval, emailInput()];
}

describe("dry run: what would be sent to whom and why, and what is skipped and why (E-12)", () => {
	it("E-12: one entry per candidate, in order, each matching the decision for it", () => {
		const inputs = candidates();
		const report = dryRun(inputs);
		expect(report.entries).toHaveLength(inputs.length);
		inputs.forEach((input, index) => {
			const entry = report.entries[index];
			const decision = run(input);
			expect(Object.keys(entry ?? {}).sort()).toEqual(
				ENTRY_KEYS.concat("outcome").sort(),
			);
			expect(entry).toEqual({
				index,
				outcome: decision.outcome,
				reason: decision.reason ?? null,
				trigger_id: decision.audit.trigger_id,
				function_number: decision.audit.function_number,
				switch_key: decision.audit.switch_key,
				consent_record_id: decision.audit.consent_record_id,
				recipient: expect.any(String),
				channel: index === 4 ? "email" : "sms",
				not_before: decision.not_before ?? null,
				idempotency_key: decision.idempotency_key,
			});
		});
		expect(report.entries.map((e) => e.outcome)).toEqual([
			"send",
			"skip",
			"defer",
			"needs_approval",
			"send",
		]);
		expect(report.entries[1]?.reason).toBe("opted_out");
		expect(report.entries[2]?.not_before).toBe("2026-11-17T13:00:00.000Z");
	});

	it("E-12: counts outcomes in total and per trigger, sorted by trigger id", () => {
		const report = dryRun(candidates());
		expect(report.totals).toEqual({
			send: 2,
			defer: 1,
			skip: 1,
			needs_approval: 1,
		});
		expect(report.by_trigger).toEqual([
			{
				trigger_id: "missed_call",
				send: 1,
				defer: 0,
				skip: 0,
				needs_approval: 0,
			},
			{
				trigger_id: "referral_after_job",
				send: 0,
				defer: 0,
				skip: 0,
				needs_approval: 1,
			},
			{
				trigger_id: "reminder_before_visit",
				send: 0,
				defer: 1,
				skip: 0,
				needs_approval: 0,
			},
			{
				trigger_id: "review_after_completion",
				send: 1,
				defer: 0,
				skip: 1,
				needs_approval: 0,
			},
		]);
	});

	it("E-11: masks every number and email with the contact-data masking, and leaks no address, text or fact", () => {
		const inputs = candidates();
		const withText = happyInput("estimate_day_2_5_10");
		withText.events = [
			event("inbound_message", addMs(String(withText.now), -hours(0.5)), {
				text: "call me at the cottage",
			}),
		];
		at(withText, "candidate", "message").facts = {
			first_name: "Robin Example",
		};
		inputs.push(withText);
		const report = dryRun(inputs);
		expect(report.entries[0]?.recipient).toBe(maskPhoneField(PHONE_A));
		expect(report.entries[4]?.recipient).toBe(maskEmailField(EMAIL_A));
		const text = JSON.stringify(report);
		for (const secret of [
			PHONE_A,
			PHONE_A.slice(2),
			EMAIL_A,
			"cottage",
			"Robin Example",
			"5555550123",
		])
			expect(text, secret).not.toContain(secret);
	});

	it("E-02: lists only the candidates it is given and chooses no recipient of its own", () => {
		expect(dryRun([]).entries).toEqual([]);
		const report = dryRun([happyInput("missed_call")]);
		expect(report.entries).toHaveLength(1);
		expect(report.totals).toEqual({
			send: 1,
			defer: 0,
			skip: 0,
			needs_approval: 0,
		});
	});

	it("E-12: has no side effects: frozen input is unchanged and the same report comes back twice", () => {
		const inputs = deepFreeze(candidates());
		const before = JSON.stringify(inputs);
		const first = dryRun(inputs);
		const second = dryRun(inputs);
		expect(second).toEqual(first);
		expect(JSON.stringify(inputs)).toBe(before);
	});

	it("E-12: garbage is reported as skips with no recipient, and nothing throws", () => {
		const garbage: unknown[] = [
			null,
			4,
			"x",
			[],
			{ trigger_id: "missed_call" },
			clone(happyInput("missed_call")),
		];
		const unknown = happyInput("missed_call");
		unknown.trigger_id = "__proto__";
		garbage.push(unknown);
		const report = dryRun(garbage);
		expect(report.entries).toHaveLength(garbage.length);
		for (const [index, entry] of report.entries.entries()) {
			if (index === 5) continue;
			expect(entry.outcome, String(index)).toBe("skip");
			if (index < 5) expect(entry.recipient, String(index)).toBeNull();
		}
		expect(report.entries[6]?.trigger_id).toBeNull();
		expect(report.totals.skip).toBe(6);
		expect(report.by_trigger).toEqual([
			{
				trigger_id: "missed_call",
				send: 1,
				defer: 0,
				skip: 0,
				needs_approval: 0,
			},
		]);
		for (const inputs of [null, undefined, "x", 3, {}])
			expect(dryRun(inputs)).toEqual({
				entries: [],
				totals: { send: 0, defer: 0, skip: 0, needs_approval: 0 },
				by_trigger: [],
			});
	});
});
