import { describe, expect, it } from "vitest";
import { planClaim } from "../../../../src/domain/automations/engine/claim.js";
import {
	type ClaimPlan,
	UNATTRIBUTED_EVENT_KEY_PREFIX,
} from "../../../../src/domain/automations/engine/claim_contract.js";
import {
	approvalOf,
	atInstant,
	type ClaimObj,
	claimFor,
	dispositions,
	EMAIL_A,
	EMAIL_OTHER,
	NIGHT,
	OWNER_ALERT,
	ownerTasksOf,
	PHONE_A,
	PHONE_B,
	PHONE_C,
	PLAN_DEPS,
	SAFE_ID_SHAPE,
	sendsOf,
} from "../../../support/claim_world.js";
import {
	addMs,
	CONTACT_ID,
	hours,
	type Json,
	minutes,
	type Obj,
	OTHER_CONTACT_ID,
	pick,
	seeded,
} from "./fixtures.js";

/*
 * Review round 3 (the last round), rulings 1 and 2: property checks over a large seeded
 * space of claims, with this file's own generator and its own oracle of the three classes
 * (an address pool whose normal forms are written out by hand, not computed by the code
 * under test). For every customer claim:
 *   (i)   no send to a contact with an ATTRIBUTED definite opt-out not cleared by a later
 *         attributed opt-in for the same address;
 *   (ii)  no send, deferral or approval request while a kept UNATTRIBUTED opt-out-relevant
 *         event (not an opt_in) stands un-cleared by the owner's clearing by id;
 *   (iii) an unattributed event never produces opted_out, stopped, contact_erased,
 *         address_unusable or no_consent that the claim without it would not have
 *         produced; and the decision is exactly the decision without them (ruling 2 b);
 *   (iv)  the distinct owner-task keys of a plan are at most the unattributed events plus
 *         one per row, and the event-keyed ones are exactly the standing events' ids;
 *   and no task names an address or a word of the events.
 * For the owner alert: the plan with unattributed events is the plan without them.
 *
 * Wrong implementations this kills (each also killed by a named case elsewhere):
 * U1, U2, U3, U4, U5, U6, U7 of claim_final_scope.test.ts and
 * claim_final_clearing.test.ts, and U9 (the alert held).
 */

const RUNS = 5000;
/** pick, for pools that hold undefined (fixtures' pick refuses it). */
const choose = <T>(random: () => number, items: readonly T[]): T =>
	items[Math.floor(random() * items.length) % items.length] as T;
const NOW_AGO = (ms: number, now: string) => addMs(now, -ms);

/** The pool: [text, its normal form or null, whose it is]. Written out, not computed. */
const ADDRESSES: ReadonlyArray<readonly [Json | undefined, string | null]> = [
	[PHONE_A, PHONE_A],
	[PHONE_B, PHONE_B],
	[EMAIL_A, EMAIL_A],
	["+1 (202) 555-0188", PHONE_B],
	[" PAT.EXAMPLE@EXAMPLE.COM ", EMAIL_A],
	["2025550123", null],
	["+12025550188 ", null],
	["﻿+12025550123", null],
	["Pat Example <pat.example@example.com>", null],
	[PHONE_C, PHONE_C],
	[EMAIL_OTHER, EMAIL_OTHER],
	["+1 202 555 0177", PHONE_C],
	["2025550177", null],
	["Sam Other <sam.other@example.com>", null],
	[undefined, null],
	[null, null],
	["", null],
];
const MINE: ReadonlySet<string> = new Set([PHONE_A, PHONE_B, EMAIL_A]);
const CONTACTS: ReadonlyArray<Json | undefined> = [
	undefined,
	undefined,
	null,
	"",
	CONTACT_ID,
	OTHER_CONTACT_ID,
];
const IDS: ReadonlyArray<string | undefined> = [
	"e1",
	"e2",
	"e3",
	"12025550199",
	undefined,
];
/** [kind, text or undefined, holds when unattributed, a definite STOP when attributed]. */
const KINDS: ReadonlyArray<
	readonly [string, string | undefined, boolean, boolean]
> = [
	["stop_keyword", undefined, true, true],
	["opt_out", undefined, true, true],
	["owner_console_opt_out", undefined, true, true],
	["inbound_message", "STOP", true, true],
	["reply", "can you stop by friday", true, false],
	["inbound_contact", "a".repeat(4001), true, false],
	["reply", "thanks, see you", false, false],
	["inbound_message", "HELP", false, false],
	["opt_in", undefined, false, false],
	["owner_cleared_opt_out", undefined, false, false],
	["contact_deleted", undefined, false, false],
	["invalid_number_or_bounce", undefined, false, false],
	["complaint_open", undefined, false, false],
];

interface Made {
	readonly item: Obj;
	readonly normal: string | null;
	readonly cls: "attributed" | "another" | "unattributed";
	readonly holds: boolean;
	readonly definite: boolean;
}

function makeEvent(random: () => number, now: string): Made {
	const [address, normal] = choose(random, ADDRESSES);
	const contactId = choose(random, CONTACTS);
	const [kind, text, holds, definite] = pick(random, KINDS);
	const id = choose(random, IDS);
	const item: Obj = {
		kind,
		at: NOW_AGO(pick(random, [hours(3), hours(2), hours(1), minutes(10)]), now),
	};
	if (address !== undefined) item.address = address;
	if (contactId !== undefined) item.contact_id = contactId;
	if (text !== undefined) item.text = text;
	if (id !== undefined) item.id = id;
	if (kind === "owner_cleared_opt_out")
		item.clears_event_id = pick(random, ["e1", "e2", "e3", "12025550199"]);
	const cls =
		contactId === CONTACT_ID || (normal !== null && MINE.has(normal))
			? "attributed"
			: normal !== null
				? "another"
				: "unattributed";
	return { item, normal, cls, holds, definite };
}

function generate(random: () => number): { claim: ClaimObj; events: Made[] } {
	const roll = random();
	const claim =
		roll < 0.1
			? claimFor(OWNER_ALERT)
			: roll < 0.2
				? claimFor("review_after_completion", { channel: "email" })
				: roll < 0.3
					? claimFor("referral_after_job")
					: claimFor(pick(random, ["missed_call", "estimate_day_2_5_10"]));
	if (claim.row.trigger_id === "referral_after_job" && random() < 0.6)
		claim.facts.approval = approvalOf(claim);
	if (random() < 0.2) atInstant(claim, NIGHT);
	const events: Made[] = [];
	for (let n = Math.floor(random() * 6); n > 0; n--)
		events.push(makeEvent(random, claim.now));
	claim.facts.events.push(...events.map((e) => e.item));
	return { claim, events };
}

const run = (claim: ClaimObj): ClaimPlan =>
	planClaim(structuredClone(claim), PLAN_DEPS);
const safeKeyId = (id: Json | undefined): id is string =>
	typeof id === "string" && SAFE_ID_SHAPE.test(id) && !/^[0-9]+$/.test(id);
const DEFINITE_REFUSALS: readonly string[] = [
	"opted_out",
	"stopped",
	"contact_erased",
	"address_unusable",
	"no_consent",
];

describe("rulings 1 and 2: properties over a seeded space", () => {
	it(`${RUNS} claims: (i) to (iv), and the alert untouched`, () => {
		const random = seeded(2_026_112_103);
		const reached = { held: 0, attributedStop: 0, sends: 0, alert: 0 };
		for (let i = 0; i < RUNS; i++) {
			const { claim, events } = generate(random);
			const label = `run ${i} ${claim.row.trigger_id}`;
			const result = run(claim);
			const without = structuredClone(claim);
			without.facts.events = events
				.filter((e) => e.cls !== "unattributed")
				.map((e) => e.item);
			const base = run(without);
			const only = dispositions(result)[0];
			const kind = only?.kind ?? "none";

			if (claim.row.trigger_id === OWNER_ALERT) {
				reached.alert += 1;
				expect(result, label).toEqual(base);
				continue;
			}
			const clearedIds = new Set(
				events
					.filter((e) => e.item.kind === "owner_cleared_opt_out")
					.map((e) => e.item.clears_event_id),
			);
			const standing = events.filter(
				(e) =>
					e.cls === "unattributed" &&
					e.holds &&
					!(typeof e.item.id === "string" && clearedIds.has(e.item.id)),
			);
			const attributedStop = events.some(
				(s) =>
					s.cls === "attributed" &&
					s.definite &&
					!events.some(
						(o) =>
							o.cls === "attributed" &&
							o.item.kind === "opt_in" &&
							(o.normal ?? o.item.address ?? null) ===
								(s.normal ?? s.item.address ?? null) &&
							Date.parse(String(o.item.at)) > Date.parse(String(s.item.at)),
					),
			);
			if (attributedStop) reached.attributedStop += 1;
			if (sendsOf(result).length > 0) reached.sends += 1;

			/* (i) */
			expect(attributedStop && sendsOf(result).length > 0, label).toBe(false);
			/* (ii) */
			expect(
				standing.length > 0 &&
					["send", "reschedule", "await_approval"].includes(kind),
				label,
			).toBe(false);
			/* (iii): decided without them; no definite refusal of their making. */
			expect(result.decision, label).toEqual(base.decision);
			const reason = only?.kind === "skip" ? only.reason : "";
			const baseReason =
				dispositions(base)[0]?.kind === "skip"
					? (dispositions(base)[0] as { reason: string }).reason
					: "";
			expect(
				DEFINITE_REFUSALS.includes(reason) ? baseReason : reason,
				label,
			).toBe(reason);
			/* (iv) */
			const keys = new Set(ownerTasksOf(result).map((t) => t.dedupe_key));
			const unattributed = events.filter((e) => e.cls === "unattributed");
			expect(keys.size, label).toBeLessThanOrEqual(unattributed.length + 1);
			const heldHere =
				standing.length > 0 &&
				["send", "reschedule", "await_approval"].includes(
					dispositions(base)[0]?.kind ?? "none",
				);
			if (heldHere) reached.held += 1;
			const expectedEventKeys = heldHere
				? standing
						.map((e) => e.item.id)
						.filter(safeKeyId)
						.map((id) => `${UNATTRIBUTED_EVENT_KEY_PREFIX}${id}`)
				: [];
			expect(
				[...keys]
					.filter((k) => k.startsWith(UNATTRIBUTED_EVENT_KEY_PREFIX))
					.sort(),
				label,
			).toEqual([...new Set(expectedEventKeys)].sort());
			expect(heldHere ? kind : "skip", label).toBe("skip");
			const words = JSON.stringify(ownerTasksOf(result));
			for (const leak of ["2025550", "@", "stop by", "Pat", "Sam", "\u00a0"])
				expect(words, label).not.toContain(leak);
		}
		/* Not vacuous. */
		expect(reached.held).toBeGreaterThan(300);
		expect(reached.attributedStop).toBeGreaterThan(300);
		expect(reached.sends).toBeGreaterThan(300);
		expect(reached.alert).toBeGreaterThan(200);
	});

	it("one set of stranger events over many claims: the event-keyed tasks never outnumber the events", () => {
		const random = seeded(2_026_112_104);
		const shared: Obj[] = [
			{
				kind: "stop_keyword",
				at: NOW_AGO(hours(2), claimFor("missed_call").now),
				id: "e1",
				address: "2025550177",
			},
			{
				kind: "reply",
				at: NOW_AGO(hours(2), claimFor("missed_call").now),
				id: "e2",
				text: "please cancel it",
			},
		];
		const keys = new Set<string>();
		for (let i = 0; i < 500; i++) {
			const { claim } = generate(random);
			/* The generator's variety of triggers, hours and approvals; only the shared events. */
			claim.facts.events = structuredClone(shared);
			for (const task of ownerTasksOf(run(claim)))
				if (task.dedupe_key.startsWith(UNATTRIBUTED_EVENT_KEY_PREFIX))
					keys.add(task.dedupe_key);
		}
		expect([...keys].sort()).toEqual([
			`${UNATTRIBUTED_EVENT_KEY_PREFIX}e1`,
			`${UNATTRIBUTED_EVENT_KEY_PREFIX}e2`,
		]);
	});
});
