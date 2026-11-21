import { describe, expect, it } from "vitest";
import { planClaim } from "../../../../src/domain/automations/engine/claim.js";
import {
	type ClaimPlan,
	claimEffectSchema,
	claimSendPayloadSchema,
	UNUSABLE_DATA_SKIP_REASONS,
} from "../../../../src/domain/automations/engine/claim_contract.js";
import { claimPayloadHash } from "../../../../src/domain/automations/engine/claim_payload_hash.js";
import {
	approvalOf,
	atInstant,
	type ClaimObj,
	canonicalJson,
	claimFor,
	dispositions,
	EMAIL_A,
	EMAIL_OTHER,
	holdReplaces,
	isOwnerAlertTrigger,
	longTextHeld,
	MAX_ATTEMPTS,
	NIGHT,
	needsPerSend,
	OWNER_PHONE,
	onFailureOf,
	ownerTasksOf,
	PHONE_A,
	PHONE_B,
	PHONE_C,
	PLAN_DEPS,
	referenceDecision,
	refHasher,
	refPayload,
	refSha,
	sendsOf,
	spyHasher,
	unattributedHoldKeys,
} from "../../../support/claim_world.js";
import {
	addMs,
	at,
	CONTACT_ID,
	distinctTriggers,
	hours,
	type Json,
	type Loose,
	minutes,
	type Obj,
	OTHER_CONTACT_ID,
	OTHER_SUBJECT_ID,
	OWNER_CONTACT_ID,
	pick,
	SUBJECT_ID,
	seeded,
} from "./fixtures.js";

/*
 * A hostile sweep of the planner: a few thousand seeded random claims.
 *   - planClaim never throws and always returns a well-formed plan: every effect passes
 *     the contract's schema and exactly one of them is not an owner task;
 *   - it never returns a send when any stop condition holds. The oracle is decide()
 *     itself, asked with the reference engine input (tests/support/claim_world.ts
 *     engineInputOf: events scoped to the contact, own in-flight rows out of history):
 *     a send is allowed only where decide() says send, the row is below its retry limit,
 *     the row's address is the candidate's, no over-long inbound text holds the contact
 *     (ruling A; claim_world.ts longTextHeld) and a per-send approval carries the SHA-256;
 *   - the hasher it is handed is called on nothing but the canonical form of the payload
 *     of the plan it returns, and not at all where the plan names no payload;
 *   - for claims in normal form the plan is exactly what the rules give, in both
 *     directions (so a planner that never sends fails too);
 *   - with junk dropped anywhere into the claim, only the one-way rule is asserted: no
 *     send unless decide() says send for the reference input (or the reference cannot
 *     even be read).
 * Seeded and deterministic; the loop bound is the only limit.
 *
 * RE-FROZEN 2026-11-21 by review round 3 (rulings 1, 2, 8 and 9): the reference engine
 * input (claim_world.ts engineInputOf) now leaves unattributed events out and counts one
 * message once (C3, C14); a claim the engine would let go is the skip opt_out_uncertain
 * when an unattributed opt-out-relevant event stands un-cleared, with exactly the tasks
 * claim_world.ts unattributedHoldKeys names (nothing hashed); and a customer's skip for
 * unusable data raises its one claim_refused task (C15). Every other expectation is as it
 * was.
 */

const RUNS = 3000;
const TRIGGERS = [...distinctTriggers().keys()];
const PER_SEND = TRIGGERS.filter(
	(id) =>
		distinctTriggers().get(id)?.trigger.owner_approval !==
			"inbound_tool_tiers_apply" && needsPerSend(id),
);
const STATUSES = [
	"queued",
	"leased",
	"pending_approval",
	"approved",
	"sent",
	"failed",
	"dead",
	"cancelled",
	"skipped",
] as const;
const EVENT_KINDS = [
	"stop_keyword",
	"opt_out",
	"owner_console_opt_out",
	"opt_in",
	"owner_cleared_opt_out",
	"inbound_message",
	"reply",
	"inbound_contact",
	"complaint_open",
	"invalid_number_or_bounce",
	"contact_deleted",
	"owner_acknowledged",
	"sequence_finished",
	"booked",
	"declined",
	"appointment_cancelled",
	"job_cancelled",
	"owner_marked_lost",
] as const;
const TEXTS = [
	"STOP",
	" stop. ",
	"unsubscribe",
	"HELP",
	"hello there, thanks",
	"can you stop by Friday?",
	"please cancel it",
	"when does the job end and how long will the crew be on site that day",
	/* Ruling A: longer than the bound, with a keyword only beyond it. */
	`${"thanks for the estimate ".repeat(200)}STOP`,
];

/** As fixtures' pick, for lists that hold `undefined` on purpose (a field left out). */
function choose<T>(random: () => number, items: readonly T[]): T {
	return items[Math.floor(random() * items.length)] as T;
}

function compact(value: Record<string, Json | undefined>): Obj {
	const out: Obj = {};
	for (const [key, item] of Object.entries(value))
		if (item !== undefined) out[key] = item;
	return out;
}

function randomEvent(random: () => number, now: string): Obj {
	const kind = pick(random, EVENT_KINDS);
	const inbound =
		kind === "inbound_message" ||
		kind === "reply" ||
		kind === "inbound_contact";
	return compact({
		kind,
		at: addMs(
			now,
			pick(random, [
				-hours(30),
				-hours(2),
				-minutes(10),
				-minutes(1),
				hours(1),
			]),
		),
		contact_id: choose(random, [
			undefined,
			undefined,
			CONTACT_ID,
			OTHER_CONTACT_ID,
			OWNER_CONTACT_ID,
		]),
		address: choose(random, [
			undefined,
			PHONE_A,
			PHONE_B,
			EMAIL_A,
			PHONE_C,
			EMAIL_OTHER,
			OWNER_PHONE,
		]),
		subject_id: choose(random, [
			undefined,
			undefined,
			SUBJECT_ID,
			OTHER_SUBJECT_ID,
		]),
		text: inbound ? pick(random, TEXTS) : undefined,
		id: random() < 0.4 ? pick(random, ["m1", "m2"]) : undefined,
		clears_event_id:
			kind === "owner_cleared_opt_out" ? pick(random, ["m1", "m2"]) : undefined,
	});
}

function randomHistory(random: () => number, claim: ClaimObj): Obj {
	return {
		idempotency_key: pick(random, [
			claim.row.idempotency_key,
			"fu1:00000000000000a1",
			"fu1:00000000000000a2",
			"fu1:00000000000000a3",
		]),
		trigger_id: pick(random, [
			claim.row.trigger_id,
			claim.row.trigger_id,
			"missed_call",
			"owner_alert",
			"keyword_answer",
		]),
		contact_id: pick(random, [CONTACT_ID, OTHER_CONTACT_ID, OWNER_CONTACT_ID]),
		subject_id: pick(random, [SUBJECT_ID, OTHER_SUBJECT_ID]),
		address: pick(random, [PHONE_A, PHONE_B, PHONE_C, EMAIL_A, OWNER_PHONE]),
		at: addMs(claim.now, pick(random, [-hours(30), -hours(2), -minutes(5)])),
		status: pick(random, STATUSES),
	};
}

/** A claim in normal form, changed at random in the ways the world changes between enqueue and claim. */
function generate(random: () => number): ClaimObj {
	/* The owner alert and the tier-4 triggers are few among the 33: weigh them up. */
	const roll = random();
	const id =
		roll < 0.12
			? "owner_alert"
			: roll < 0.24
				? pick(random, PER_SEND)
				: pick(random, TRIGGERS);
	const claim = claimFor(id, { channel: random() < 0.2 ? "email" : "sms" });
	if (random() < 0.3) atInstant(claim, NIGHT);
	const { facts } = claim;
	const candidate = facts.candidate;
	const contact = at(candidate, "contact");
	const message = at(candidate, "message");

	if (random() < 0.12) facts.switches = {};
	if (random() < 0.5)
		for (let i = Math.floor(random() * 4); i >= 0; i--)
			facts.events.push(randomEvent(random, claim.now));
	/* Ruling A: an over-long inbound text, the contact's or another's, at times cleared by name. */
	if (random() < 0.1) {
		const address = pick<Json>(random, [
			contact.address ?? null,
			contact.address ?? null,
			PHONE_B,
			PHONE_C,
		]);
		facts.events.push(
			compact({
				kind: pick(random, ["inbound_message", "reply", "inbound_contact"]),
				at: addMs(claim.now, -hours(3)),
				address,
				text: pick(random, [
					"a".repeat(4001),
					`${"thanks for the estimate ".repeat(200)}STOP`,
					`STOP${" ".repeat(5000)}`,
				]),
				id: random() < 0.6 ? "long-1" : undefined,
			}),
		);
		if (random() < 0.3)
			facts.events.push({
				kind: "owner_cleared_opt_out",
				at: addMs(claim.now, -hours(1)),
				address,
				clears_event_id: "long-1",
			});
	}
	if (random() < 0.4)
		for (let i = Math.floor(random() * 3); i >= 0; i--)
			facts.history.push(randomHistory(random, claim));
	const consentRoll = random();
	if (consentRoll < 0.08) facts.consents = [];
	else if (consentRoll < 0.14)
		for (const record of facts.consents as Obj[])
			record.revoked_at = addMs(claim.now, -minutes(3));
	else if (consentRoll < 0.2)
		for (const record of facts.consents as Obj[]) record.address = PHONE_B;
	if (random() < 0.05) contact.erased_at = addMs(claim.now, -minutes(3));
	if (random() < 0.05) contact.timezone = null;
	if (random() < 0.05) facts.business.name = null;
	if (random() < 0.05) message.template_approved = false;
	if (random() < 0.1) candidate.due_at = addMs(claim.now, hours(2));
	if (random() < 0.05) candidate.latest_at = addMs(claim.now, -minutes(1));
	if (random() < 0.05) facts.business.owner_alert_addresses = [PHONE_C];
	if (random() < 0.15) claim.row.attempts = Math.floor(random() * 5);
	if (random() < 0.08) claim.row.address = PHONE_C;
	if (needsPerSend(id)) {
		const roll = random();
		if (roll < 0.6) facts.approval = approvalOf(claim);
		else if (roll < 0.75)
			facts.approval = approvalOf(claim, {
				payload_sha256: refSha({ another: "payload" }),
			});
		else if (roll < 0.85)
			facts.approval = approvalOf(claim, { payload_hash: "0000000000000000" });
	}
	return claim;
}

function shaOk(claim: ClaimObj): boolean {
	if (!needsPerSend(claim.row.trigger_id)) return true;
	const approval = claim.facts.approval;
	return (
		approval !== null &&
		typeof approval === "object" &&
		!Array.isArray(approval) &&
		approval.payload_sha256 === refSha(refPayload(claim))
	);
}

function expectWellFormed(result: ClaimPlan): void {
	expect(Array.isArray(result.effects)).toBe(true);
	for (const effect of result.effects) {
		const parsed = claimEffectSchema.safeParse(effect);
		expect(parsed.success, JSON.stringify(effect)).toBe(true);
	}
	expect(dispositions(result)).toHaveLength(1);
	expect(sendsOf(result).length).toBeLessThanOrEqual(1);
}

describe("hostile sweep: claims in normal form", () => {
	it("the plan is exactly what the rules give, and never a send where decide() does not say send", () => {
		const random = seeded(2_026_112_101);
		const seen = {
			send: 0,
			reschedule: 0,
			await_approval: 0,
			skip: 0,
			dead: 0,
			/* Ruling 4 of review round 2 (C12): a fault is a disposition of its own. */
			failed: 0,
		};
		let tasks = 0;
		let heldCount = 0;
		for (let i = 0; i < RUNS; i++) {
			const claim = generate(random);
			const label = `run ${i} ${claim.row.trigger_id}`;
			const reference: Loose = referenceDecision(claim);
			const spy = spyHasher();
			const result = planClaim(structuredClone(claim), spy.deps);
			expectWellFormed(result);
			const only = dispositions(result)[0];
			if (only === undefined) throw new Error(label);
			if (only.kind !== "owner_task") seen[only.kind] += 1;
			tasks += ownerTasksOf(result).length;

			const owner = isOwnerAlertTrigger(claim.row.trigger_id);
			const sameAddress =
				claim.row.address === at(claim.facts.candidate, "contact").address;
			const held = longTextHeld(claim) && holdReplaces(reference);
			/* Round 3, ruling 2 b: the unattributed hold, for what the engine would let go. */
			const unattributed = unattributedHoldKeys(claim);
			const heldUnattributed =
				!held &&
				unattributed.length > 0 &&
				["send", "defer", "needs_approval"].includes(String(reference.outcome));
			const maySend =
				reference.outcome === "send" &&
				claim.row.attempts < MAX_ATTEMPTS &&
				sameAddress &&
				!held &&
				!heldUnattributed &&
				shaOk(claim);
			const hashed =
				claim.row.attempts < MAX_ATTEMPTS &&
				sameAddress &&
				!held &&
				!heldUnattributed &&
				(reference.outcome === "send" ||
					reference.outcome === "needs_approval");
			if (hashed) expect(spy.calls.length, label).toBeGreaterThanOrEqual(1);
			else expect(spy.calls, label).toEqual([]);
			for (const call of spy.calls)
				expect(call, label).toBe(canonicalJson(refPayload(claim)));

			/* The oracle, one way: never a send unless every condition allows it. */
			expect(sendsOf(result).length, label).toBe(maySend ? 1 : 0);

			if (claim.row.attempts >= MAX_ATTEMPTS) {
				expect(only, label).toEqual({ kind: "dead", reason: "retry_limit" });
				expect(ownerTasksOf(result), label).toHaveLength(1);
				continue;
			}
			if (!sameAddress) {
				expect(only.kind, label).toBe("skip");
				if (owner) expect(ownerTasksOf(result), label).toHaveLength(1);
				continue;
			}
			expect(result.decision, label).toEqual(reference);
			let expectTask = false;
			let unattributedTasks = 0;
			if (held) {
				heldCount += 1;
				expect(only, label).toEqual({
					kind: "skip",
					reason: "opt_out_uncertain",
				});
				expectTask = true;
			} else if (heldUnattributed) {
				heldCount += 1;
				expect(only, label).toEqual({
					kind: "skip",
					reason: "opt_out_uncertain",
				});
				expect(
					ownerTasksOf(result)
						.map((t) => t.dedupe_key)
						.sort(),
					label,
				).toEqual([...unattributed].sort());
				unattributedTasks = unattributed.length;
			} else if (reference.outcome === "send" && !shaOk(claim)) {
				expect(only, label).toEqual({
					kind: "skip",
					reason: "payload_hash_mismatch",
				});
			} else if (reference.outcome === "send") {
				expect(only, label).toEqual({
					kind: "send",
					payload: refPayload(claim),
					payload_hash: refSha(refPayload(claim)),
					idempotency_key: claim.row.idempotency_key,
					approval_id: reference.audit.approval_id,
					on_failure: onFailureOf(claim),
				});
			} else if (reference.outcome === "defer") {
				expect(only, label).toEqual({
					kind: "reschedule",
					not_before: reference.not_before,
					reason: reference.reason,
				});
			} else if (reference.outcome === "needs_approval") {
				expect(only, label).toEqual({
					kind: "await_approval",
					idempotency_key: reference.idempotency_key,
					payload_hash: reference.payload_hash,
					payload_sha256: refSha(refPayload(claim)),
				});
			} else {
				expect(only, label).toEqual({ kind: "skip", reason: reference.reason });
				expectTask =
					owner ||
					reference.reason === "opt_out_uncertain" ||
					(UNUSABLE_DATA_SKIP_REASONS as readonly string[]).includes(
						String(reference.reason),
					);
			}
			expect(ownerTasksOf(result).length, label).toBe(
				expectTask ? 1 : unattributedTasks,
			);
			if (owner && sendsOf(result).length === 1)
				expect(result.decision?.audit.unbounded, label).toBe(false);
		}
		/* The sweep is not vacuous: every kind of disposition was reached, often. */
		expect(seen.send).toBeGreaterThan(200);
		expect(seen.skip).toBeGreaterThan(500);
		expect(seen.reschedule).toBeGreaterThan(50);
		expect(seen.await_approval).toBeGreaterThan(10);
		expect(PER_SEND.length).toBeGreaterThanOrEqual(2);
		expect(seen.dead).toBeGreaterThan(20);
		expect(tasks).toBeGreaterThan(50);
		expect(heldCount).toBeGreaterThan(20);
	});
});

function throwing(key: string): object {
	return Object.defineProperty(
		{ kind: "reply", at: "2026-11-16T16:00:00.000Z" },
		key,
		{
			enumerable: true,
			configurable: true,
			get() {
				throw new Error("unreadable");
			},
		},
	);
}

function junk(random: () => number): unknown {
	const deep: unknown[] = [];
	let cursor = deep;
	for (let i = 0; i < 200; i++) {
		const next: unknown[] = [];
		cursor.push(next);
		cursor = next;
	}
	return pick<() => unknown>(random, [
		() => null,
		() => undefined,
		() => true,
		() => 0,
		() => -1,
		() => 1.5,
		() => Number.NaN,
		() => Number.POSITIVE_INFINITY,
		() => "",
		() => "x",
		() => "STOP",
		() => "x".repeat(50_000),
		() => PHONE_C,
		() => [],
		() => [null],
		() => [[], {}],
		() => ({}),
		() => ({ a: 1 }),
		() => JSON.parse('{"__proto__": {"address": "x"}, "constructor": 1}'),
		() => deep,
		() =>
			throwing(pick(random, ["address", "kind", "id", "contact_id", "status"])),
		() => Object.create({ inherited: true }),
		() => new Date(0),
		() => Symbol("junk"),
		() => () => "function",
	])();
}

/** Every (container, key) pair of the claim, so junk can be dropped anywhere. */
function slots(root: unknown): Array<[Record<string, unknown>, string]> {
	const found: Array<[Record<string, unknown>, string]> = [];
	const walk = (node: unknown, depth: number): void => {
		if (node === null || typeof node !== "object" || depth > 6) return;
		for (const key of Object.keys(node)) {
			found.push([node as Record<string, unknown>, key]);
			/* An accessor (junk dropped in an earlier hit) is a slot, never walked into. */
			const own = Object.getOwnPropertyDescriptor(node, key);
			if (own !== undefined && "value" in own) walk(own.value, depth + 1);
		}
	};
	walk(root, 0);
	return found;
}

describe("hostile sweep: junk anywhere in the claim", () => {
	it("never throws, always a well-formed plan, and never a send unless decide() says send", () => {
		const random = seeded(2_026_112_102);
		let sends = 0;
		for (let i = 0; i < RUNS; i++) {
			const claim = generate(random) as unknown as Record<string, unknown>;
			const hits = 1 + Math.floor(random() * 3);
			for (let h = 0; h < hits; h++) {
				const [container, key] = pick(random, slots(claim));
				if (random() < 0.2) delete container[key];
				else
					Object.defineProperty(container, key, {
						value: junk(random),
						writable: true,
						enumerable: true,
						configurable: true,
					});
			}
			const label = `run ${i}`;
			let result: ClaimPlan | undefined;
			const spy = spyHasher();
			expect(() => {
				result = planClaim(claim, spy.deps);
			}, label).not.toThrow();
			if (result === undefined) throw new Error(label);
			expectWellFormed(result);
			/* Whatever the junk, the hasher is handed a canonical payload text and nothing else. */
			for (const call of spy.calls) {
				expect(typeof call, label).toBe("string");
				const parsed: unknown = JSON.parse(call as string);
				expect(claimSendPayloadSchema.safeParse(parsed).success, label).toBe(
					true,
				);
				expect(canonicalJson(parsed as Json), label).toBe(call);
			}
			if (sendsOf(result).length === 0) continue;
			sends += 1;
			for (const call of spy.calls)
				expect(call, label).toBe(
					canonicalJson(sendsOf(result)[0]?.payload as unknown as Json),
				);
			let held: boolean | undefined;
			try {
				held = longTextHeld(claim as unknown as ClaimObj);
			} catch {
				held = undefined;
			}
			expect(held, label).not.toBe(true);
			/* Round 3, ruling 2 b: no send while an unattributed opt-out stands. */
			let unattributed: string[] | undefined;
			try {
				unattributed = unattributedHoldKeys(claim as unknown as ClaimObj);
			} catch {
				unattributed = undefined;
			}
			expect(unattributed ?? [], label).toEqual([]);
			let reference: Loose | undefined;
			try {
				reference = referenceDecision(claim as unknown as ClaimObj);
			} catch {
				reference = undefined;
			}
			expect(reference?.outcome, label).toBe("send");
			const send = sendsOf(result)[0];
			expect(send?.payload_hash, label).toBe(
				claimPayloadHash(send?.payload, refHasher),
			);
			expect(send?.idempotency_key, label).toBe(
				(claim.row as Obj | undefined)?.idempotency_key,
			);
		}
		/* Junk in a part nothing reads leaves a send a send: the sweep is not vacuous. */
		expect(sends).toBeGreaterThan(5);
	});

	it.each([
		["nothing", undefined],
		["null", null],
		["a number", 7],
		["text", "claim"],
		["a list", []],
		["an empty object", {}],
		["a row alone", { row: { id: "row-1" } }],
		["a function", () => 1],
	] as const)("a claim that is %s is one skip and no send", (_, input) => {
		const result = planClaim(input, PLAN_DEPS);
		expectWellFormed(result);
		expect(dispositions(result)[0]?.kind).toBe("skip");
		expect(result.decision).toBeNull();
	});

	it("a claim behind throwing getters and proxies is one skip and no send", () => {
		const getter = claimFor("missed_call");
		Object.defineProperty(getter, "facts", {
			enumerable: true,
			get() {
				throw new Error("unreadable");
			},
		});
		const proxy = new Proxy(claimFor("missed_call"), {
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
			let result: ClaimPlan | undefined;
			expect(() => {
				result = planClaim(input, PLAN_DEPS);
			}).not.toThrow();
			if (result === undefined) throw new Error("no plan");
			expectWellFormed(result);
			expect(sendsOf(result)).toEqual([]);
		}
	});
});
