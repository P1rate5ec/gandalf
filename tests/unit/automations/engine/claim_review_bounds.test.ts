import { describe, expect, it } from "vitest";
import { planClaim } from "../../../../src/domain/automations/engine/claim.js";
import {
	MAX_CLAIMS,
	OWN_ROW_IN_FLIGHT_STATUSES,
	OWN_ROW_RETRY_STATUSES,
	type OwnerTaskEffect,
} from "../../../../src/domain/automations/engine/claim_contract.js";
import { runClaim } from "../../../../src/domain/automations/engine/claim_run.js";
import {
	type ClaimObj,
	ClaimWorld,
	claimFor,
	dispositions,
	drain,
	EMAIL_A,
	keyOfCandidate,
	MAX_ATTEMPTS,
	OWNER_ALERT,
	OWNER_PHONE,
	ownerTasksOf,
	ownHistoryRow,
	PHONE_A,
	PHONE_B,
	PLAN_DEPS,
	planOf,
	referenceDecision,
	SAFE_ID_SHAPE,
	sendsOf,
	spyHasher,
} from "../../../support/claim_world.js";
import {
	addMs,
	at,
	event,
	hours,
	NOW,
	OTHER_SUBJECT_ID,
	outboundTriggerIds,
	SUBJECT_ID,
} from "./fixtures.js";

/*
 * Review round 2, rulings 5, 6 and 8 (findings CLM-5, CLM-6, CLM-8) and the owner-task
 * mutants of CLM-7 (R11, R19, R20, R39). Contract C5, C7, C8.
 *
 * Ruling 5: the queue row carries `claims` (times leased, this lease included; the lease
 * statement increments it, this unit only reads it). Past MAX_CLAIMS the planner answers
 * dead (claim_limit) with an owner task, for every trigger, before any transmission and
 * before the facts are read. The specification sets no number: MAX_CLAIMS is 5, the
 * coordinator's default. The sender is passed the row's own key on every transmission.
 *
 * Ruling 6: an own-key history row in state failed or cancelled does not make a claim
 * already_sent (C5: OWN_ROW_RETRY_STATUSES join the in-flight ones); sent, skipped and
 * dead still do (see the report: skipped and dead are kept blocking, fail closed).
 *
 * Ruling 8: the dedupe key carries the reason for customer triggers
 * (claim:<trigger>:subject:<id>:<reason>); the owner alert keeps one key per emergency
 * (claim:owner_alert:subject:<id>).
 *
 * Wrong implementations these cases kill:
 *   B1 re-claims without bound (the implementation at edcb2b5: CLM-5);
 *   B2 the claim bound checked after the facts are read, or not for the alert;
 *   B3 a failed or cancelled attempt under the row's key blocks the retry (CLM-6);
 *   B4 every own-key row dropped (a sent one included: the message goes twice);
 *   B5 one dedupe key for every task of a customer subject (CLM-8), or none per trigger
 *      (R39), or a key per reason for the owner alert;
 *   R20 a contact id that is not a safe id (an address) written into an owner task;
 *   R11 the catch-all forgets the owner alert's task;
 *   R19 a row whose due_at is not an instant is planned.
 */

const TRIGGER = "estimate_day_2_5_10";
const OPTIONS = { max_attempts: MAX_ATTEMPTS };

const plan = (claim: ClaimObj) => planOf(planClaim, claim);

function onlyTask(claim: ClaimObj): OwnerTaskEffect {
	const tasks = ownerTasksOf(plan(claim));
	expect(tasks).toHaveLength(1);
	return tasks[0] as OwnerTaskEffect;
}

describe("C7 (ruling 5): a row leased more than MAX_CLAIMS times is dead", () => {
	it("the bound is 5", () => {
		expect(MAX_CLAIMS).toBe(5);
	});

	/* Kills B1 for every trigger. */
	it.each(outboundTriggerIds())(
		"%s: at MAX_CLAIMS it is still planned; past it, dead with its owner task and nothing hashed",
		(id) => {
			const at = claimFor(id);
			at.row.claims = MAX_CLAIMS;
			expect(dispositions(plan(at))[0]?.kind).not.toBe("dead");

			const past = claimFor(id);
			past.row.claims = MAX_CLAIMS + 1;
			const spy = spyHasher();
			const result = planOf(planClaim, past, spy.deps);
			expect(spy.calls).toEqual([]);
			expect(sendsOf(result)).toEqual([]);
			expect(dispositions(result)).toEqual([
				{ kind: "dead", reason: "claim_limit" },
			]);
			expect(result.decision).toBeNull();
			const owner = id === OWNER_ALERT;
			expect(ownerTasksOf(result)).toEqual([
				expect.objectContaining({
					urgency: owner ? "urgent" : "normal",
					reason: owner ? "owner_alert_failed" : "dead_letter",
					detail: "claim_limit",
					trigger_id: id,
				}),
			]);
		},
	);

	it("the retry limit is read first: a row past both is dead for retry_limit", () => {
		const claim = claimFor(TRIGGER);
		claim.row.attempts = MAX_ATTEMPTS;
		claim.row.claims = MAX_CLAIMS + 3;
		expect(dispositions(plan(claim))).toEqual([
			{ kind: "dead", reason: "retry_limit" },
		]);
	});

	it.each([
		["zero (never leased)", 0],
		["negative", -1],
		["not an integer", 1.5],
		["text", "1"],
		["null", null],
		["absent", undefined],
		["not finite", Number.POSITIVE_INFINITY],
	] as const)("claims that is %s: row_invalid, nothing sent", (_, value) => {
		for (const id of [TRIGGER, OWNER_ALERT]) {
			const claim = claimFor(id) as unknown as {
				row: Record<string, unknown>;
			};
			if (value === undefined) delete claim.row.claims;
			else claim.row.claims = value;
			const result = planClaim(claim, PLAN_DEPS);
			expect(sendsOf(result)).toEqual([]);
			expect(dispositions(result)).toEqual([
				{ kind: "skip", reason: "row_invalid" },
			]);
			/* Re-frozen (review round 3, ruling 8, CLM-22): the customer row now raises claim_refused too (was 0 for it). */
			expect(ownerTasksOf(result)).toHaveLength(1);
		}
	});

	/* Kills B2: the bound needs no facts. */
	it("past MAX_CLAIMS the row is dead even when the facts cannot be read", async () => {
		for (const id of [TRIGGER, OWNER_ALERT]) {
			const world = new ClaimWorld(claimFor(id));
			world.queue.get("row-1").claims = MAX_CLAIMS;
			world.failReads = 1;
			const result = await runClaim(world.claim(), world.ports, OPTIONS);
			expect(result.status).toBe("dead");
			expect(world.queue.get("row-1")).toMatchObject({
				state: "dead",
				closed_reason: "claim_limit",
				claims: MAX_CLAIMS + 1,
			});
			expect(world.ownerTasks.raised).toHaveLength(1);
			expect(world.sender.calls).toEqual([]);
		}
	});

	/* Kills B1 through the ports: the review's measurement, 25 claims, now bounded. */
	it.each([
		["markSent keeps failing after the sender answered ok", "markSent", "ok"],
		[
			"markFailed keeps failing after the sender refused",
			"markFailed",
			"unavailable",
		],
	] as const)(
		"%s: at most MAX_CLAIMS transmissions, all under the row's key, then dead",
		async (_, op, step) => {
			for (const id of [TRIGGER, OWNER_ALERT]) {
				const claim = claimFor(id);
				const world = new ClaimWorld(claim);
				world.queue.failNext(op, 1000);
				world.sender.otherwise = step;
				await drain(world, (row) => runClaim(row, world.ports, OPTIONS), 25);
				expect(world.sender.calls).toHaveLength(MAX_CLAIMS);
				for (const call of world.sender.calls) {
					expect(call.idempotency_key).toBe(claim.row.idempotency_key);
					expect(call.payload_hash).toBe(world.sender.calls[0]?.payload_hash);
				}
				expect(world.queue.get("row-1")).toMatchObject({
					state: "dead",
					closed_reason: "claim_limit",
				});
				const letters = world.ownerTasks.raised.filter(
					(t) => t.detail === "claim_limit",
				);
				expect(letters).toHaveLength(1);
			}
		},
	);

	it("the runner passes the row's own key on a retry after a refusal (CLM-5)", async () => {
		const claim = claimFor(TRIGGER);
		const world = new ClaimWorld(claim);
		world.sender.script = ["unavailable", new Error("down")];
		await drain(world, (row) => runClaim(row, world.ports, OPTIONS));
		expect(world.sender.calls).toHaveLength(3);
		expect(new Set(world.sender.calls.map((c) => c.idempotency_key))).toEqual(
			new Set([claim.row.idempotency_key]),
		);
		expect(world.queue.get("row-1")).toMatchObject({
			state: "sent",
			attempts: 2,
			claims: 3,
		});
	});
});

describe("C5 (ruling 6): a failed or cancelled attempt under the row's key does not block the retry", () => {
	it("the retry statuses are failed and cancelled, apart from the in-flight ones", () => {
		expect([...OWN_ROW_RETRY_STATUSES].sort()).toEqual(["cancelled", "failed"]);
		for (const status of OWN_ROW_RETRY_STATUSES)
			expect(OWN_ROW_IN_FLIGHT_STATUSES as readonly string[]).not.toContain(
				status,
			);
	});

	/* Kills B3, for a customer and for the alert (a failed alert attempt must be retried). */
	it.each(OWN_ROW_RETRY_STATUSES)(
		"an own-key row in state %s: the claim is not already_sent, and is not counted against a cap",
		(status) => {
			for (const id of [TRIGGER, OWNER_ALERT, "missed_call"]) {
				const claim = claimFor(id);
				claim.facts.history = [
					ownHistoryRow(claim, "leased"),
					ownHistoryRow(claim, status),
				];
				const result = plan(claim);
				expect(sendsOf(result)).toHaveLength(1);
				expect(result.decision).toMatchObject({ outcome: "send" });
				expect(result.decision).toEqual(referenceDecision(claim));
			}
		},
	);

	/* Kills B4. */
	it.each(["sent", "skipped", "dead"])(
		"an own-key row in state %s still blocks, beside a failed one: already_sent",
		(status) => {
			for (const id of [TRIGGER, OWNER_ALERT]) {
				const claim = claimFor(id);
				claim.facts.history = [
					ownHistoryRow(claim, "failed"),
					ownHistoryRow(claim, status),
				];
				const result = plan(claim);
				expect(sendsOf(result)).toEqual([]);
				expect(dispositions(result)).toEqual([
					{ kind: "skip", reason: "already_sent" },
				]);
			}
		},
	);

	it("through the ports: the failed attempt is recorded under the row's key, and the retry goes", async () => {
		for (const id of [TRIGGER, OWNER_ALERT]) {
			const claim = claimFor(id);
			const world = new ClaimWorld(claim);
			world.sender.script = ["unavailable"];
			const first = await runClaim(world.claim(), world.ports, OPTIONS);
			expect(first.status).toBe("failed");
			/* What E-15 writes: the outbound record of the failed attempt, under the row's key. */
			world.facts.history.push(ownHistoryRow(claim, "failed"));
			const second = await runClaim(world.claim(), world.ports, OPTIONS);
			expect(second.status).toBe("sent");
			expect(world.sender.delivered.size).toBe(1);
			expect(world.sender.calls).toHaveLength(2);
		}
	});
});

describe("C8 (ruling 8): owner-task dedupe keys", () => {
	/* Kills B5 and R39. */
	it("a customer's dead letter and uncertain hold of one subject are two tasks, keyed with their reason", () => {
		const dead = claimFor(TRIGGER);
		dead.row.attempts = MAX_ATTEMPTS;
		const letter = onlyTask(dead);
		expect(letter.dedupe_key).toBe(
			`claim:${TRIGGER}:subject:${SUBJECT_ID}:dead_letter`,
		);

		const held = claimFor(TRIGGER);
		held.facts.events.push(
			event("inbound_message", addMs(NOW, -hours(2)), {
				id: "msg-1",
				address: PHONE_B,
				text: "can you stop by Friday?",
			}),
		);
		const hold = onlyTask(held);
		expect(hold.dedupe_key).toBe(
			`claim:${TRIGGER}:subject:${SUBJECT_ID}:opt_out_uncertain`,
		);
		expect(hold.dedupe_key).not.toBe(letter.dedupe_key);

		const limited = claimFor(TRIGGER);
		limited.row.claims = MAX_CLAIMS + 1;
		expect(onlyTask(limited).dedupe_key).toBe(letter.dedupe_key);
	});

	it("the owner alert keeps one key per emergency, whatever the reason, and two emergencies have two", () => {
		const keys = new Set<string>();
		const skipped = claimFor(OWNER_ALERT);
		skipped.facts.switches = {};
		keys.add(onlyTask(skipped).dedupe_key);
		const dead = claimFor(OWNER_ALERT);
		dead.row.attempts = MAX_ATTEMPTS;
		keys.add(onlyTask(dead).dedupe_key);
		const limited = claimFor(OWNER_ALERT);
		limited.row.claims = MAX_CLAIMS + 1;
		keys.add(onlyTask(limited).dedupe_key);
		const failure = sendsOf(plan(claimFor(OWNER_ALERT)))[0]?.on_failure;
		keys.add(String(failure?.dedupe_key));
		expect([...keys]).toEqual([`claim:${OWNER_ALERT}:subject:${SUBJECT_ID}`]);

		const other = claimFor(OWNER_ALERT);
		other.facts.switches = {};
		at(other.facts.candidate, "subject").id = OTHER_SUBJECT_ID;
		other.row.idempotency_key = keyOfCandidate(
			OWNER_ALERT,
			other.facts.candidate,
		);
		expect(onlyTask(other).dedupe_key).toBe(
			`claim:${OWNER_ALERT}:subject:${OTHER_SUBJECT_ID}`,
		);
	});
});

describe("owner tasks name safe ids only, and the catch-all still tells the owner (R20, R11, R19)", () => {
	/* Kills R20. */
	it.each([
		["a phone number", PHONE_A],
		["an email", EMAIL_A],
		["free text", "Pat Example, 12 Example Street"],
	] as const)(
		"a row whose contact_id is %s: the task's contact_id is null and the value is nowhere in it",
		(_, value) => {
			for (const id of [TRIGGER, OWNER_ALERT]) {
				const claim = claimFor(id);
				claim.row.contact_id = value;
				claim.row.attempts = MAX_ATTEMPTS;
				const task = onlyTask(claim);
				for (const field of [
					"contact_id",
					"subject_id",
					"trigger_id",
				] as const) {
					const v = task[field];
					if (v !== null) expect(v).toMatch(SAFE_ID_SHAPE);
				}
				expect(JSON.stringify(task)).not.toContain(value);
				expect(JSON.stringify(task)).not.toContain(OWNER_PHONE);
			}
		},
	);

	/* Kills R11: reachable through an accessor on the business name (the engine reads none for the alert). */
	it("an owner alert that falls into the catch-all still raises its urgent task", () => {
		const claim = claimFor(OWNER_ALERT);
		Object.defineProperty(claim.facts.business, "name", {
			enumerable: true,
			get() {
				throw new Error("unreadable");
			},
		});
		let result: ReturnType<typeof planClaim> | undefined;
		expect(() => {
			result = planClaim(claim, PLAN_DEPS);
		}).not.toThrow();
		if (result === undefined) throw new Error("no plan");
		expect(sendsOf(result)).toEqual([]);
		expect(dispositions(result)).toHaveLength(1);
		expect(ownerTasksOf(result)).toEqual([
			expect.objectContaining({
				urgency: "urgent",
				reason: "owner_alert_skipped",
				trigger_id: OWNER_ALERT,
			}),
		]);
	});

	/* Kills R19. */
	it.each([
		["text that is no instant", "soon"],
		["null", null],
		["absent", undefined],
		["a number", 1_763_312_400_000],
		["an instant without a zone", "2026-11-16T16:00:00"],
	] as const)("a row whose due_at is %s is row_invalid", (_, value) => {
		for (const id of [TRIGGER, OWNER_ALERT]) {
			const claim = claimFor(id) as unknown as {
				row: Record<string, unknown>;
			};
			if (value === undefined) delete claim.row.due_at;
			else claim.row.due_at = value;
			const result = planClaim(claim, PLAN_DEPS);
			expect(sendsOf(result)).toEqual([]);
			expect(dispositions(result)).toEqual([
				{ kind: "skip", reason: "row_invalid" },
			]);
			/* Re-frozen (review round 3, ruling 8, CLM-22): the customer row now raises claim_refused too (was 0 for it). */
			expect(ownerTasksOf(result)).toHaveLength(1);
		}
	});
});
