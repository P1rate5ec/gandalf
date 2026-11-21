import { describe, expect, it } from "vitest";
import { planClaim } from "../../../../src/domain/automations/engine/claim.js";
import {
	CLAIM_FAULT_CODES,
	CLAIM_SKIP_REASONS,
	type ClaimEffect,
	type ClaimPorts,
	claimEffectSchema,
	SENDER_THREW_CODE,
	type SendEffect,
} from "../../../../src/domain/automations/engine/claim_contract.js";
import {
	applyClaimEffects,
	runClaim,
} from "../../../../src/domain/automations/engine/claim_run.js";
import {
	AnsweringSender,
	approvalOf,
	type ClaimObj,
	ClaimWorld,
	claimFor,
	dispositions,
	drain,
	MAX_ATTEMPTS,
	OWNER_ALERT,
	OWNER_PHONE,
	otherHasher,
	ownerTasksOf,
	PHONE_A,
	PLAN_DEPS,
	planOf,
	refHasher,
	scriptedHasher,
	sendsOf,
	spyHasher,
} from "../../../support/claim_world.js";
import { CONTACT_ID, SUBJECT_ID } from "./fixtures.js";

/*
 * Review round 2, rulings 4 and 2 (findings CLM-4, CLM-2) and the runner's surviving
 * mutants (CLM-7: R72, R75, R76, R77, R79, R80, R82). Contract C12 and C13.
 *
 * Ruling 4: a fault that may be transient (the hasher missing, throwing or answering
 * malformed; the facts reader rejecting, or handing back an unreadable or absent list
 * the trigger needs) is the disposition { kind: "failed", fault } with a code of
 * CLAIM_FAULT_CODES. The runner carries it out with markFailed: the attempt counts, the
 * row returns to the queue, and at the retry limit it is dead with its owner task. The
 * owner alert raises its urgent task (owner_alert_failed, detail the fault) on EVERY
 * fault, the first included. Refusals on the merits stay terminal skips.
 *
 * Ruling 2: when the runner's own check refuses an owner alert, the urgent task is
 * raised BEFORE the row is written; a hasher that throws on its second call (the
 * runner's) yields exactly one task and no transmission.
 *
 * Reconciliation of the two rulings (stated in the report): ruling 2 names
 * hash_unavailable among the runner's refusals with owner_alert_skipped; ruling 4 makes
 * hash_unavailable a fault. Here the fault is carried out as every fault is (markFailed,
 * task owner_alert_failed, detail hash_unavailable) and the two refusals on the merits
 * (payload_hash_mismatch, row_mismatch) as skips with owner_alert_skipped.
 *
 * Wrong implementations these cases kill:
 *   F1 a fault closed as a terminal skip (the implementation at edcb2b5: CLM-4);
 *   F2 the facts reader's rejection thrown on, or closing the row (R77);
 *   F3 a row at its retry limit not closed as dead when the facts cannot be read (R76);
 *   F4 the alert's urgent task raised only at the dead letter, not on the first fault;
 *   F5 the runner's own refusal of an alert closes the row with no task (CLM-2, R87);
 *   F6 the runner's refusal recorded under another reason (R82);
 *   R75 the row marked failed before the owner is told of a failed alert;
 *   R79 the sender's own error code recorded as given;
 *   R80 a list of two dispositions: the first is carried out;
 *   R72 the hasher handed a text that is not a send payload.
 */

const TRIGGER = "estimate_day_2_5_10";
const TIER4 = "referral_after_job";
const OPTIONS = { max_attempts: MAX_ATTEMPTS };

const throwing = (): string => {
	throw new Error("no hash today");
};

function sendOf(claim: ClaimObj): SendEffect {
	const [send] = sendsOf(planOf(planClaim, claim));
	if (send === undefined) throw new Error("the fixture must plan a send");
	return send;
}

function wellFormed(effects: readonly ClaimEffect[]): void {
	for (const effect of effects)
		expect(claimEffectSchema.safeParse(effect).success).toBe(true);
}

describe("C12: the fault codes are a closed list, never skip reasons", () => {
	it("hash_unavailable and facts_incomplete are faults, and no fault is a skip reason", () => {
		expect([...CLAIM_FAULT_CODES].sort()).toEqual([
			"facts_incomplete",
			"hash_unavailable",
		]);
		for (const code of CLAIM_FAULT_CODES)
			expect(CLAIM_SKIP_REASONS as readonly string[]).not.toContain(code);
		expect(
			claimEffectSchema.safeParse({ kind: "skip", reason: "hash_unavailable" })
				.success,
		).toBe(false);
		expect(
			claimEffectSchema.safeParse({ kind: "failed", fault: "sender_threw" })
				.success,
		).toBe(false);
	});
});

describe("C12 in the planner: a fault is `failed`, retried; the alert's task is raised on the first", () => {
	const FAULTS = [
		[
			"the facts are absent",
			"facts_incomplete",
			(c: Record<string, unknown>) => {
				c.facts = undefined;
			},
		],
		[
			"the facts are not a record",
			"facts_incomplete",
			(c: Record<string, unknown>) => {
				c.facts = "unreadable";
			},
		],
		[
			"the events are null",
			"facts_incomplete",
			(c: Record<string, unknown>) => {
				(c.facts as Record<string, unknown>).events = null;
			},
		],
		[
			"the history is absent",
			"facts_incomplete",
			(c: Record<string, unknown>) => {
				delete (c.facts as Record<string, unknown>).history;
			},
		],
		[
			"the history is not a list",
			"facts_incomplete",
			(c: Record<string, unknown>) => {
				(c.facts as Record<string, unknown>).history = { length: 0 };
			},
		],
	] as const;

	/* Kills F1 and F4. */
	it.each(FAULTS)("%s: the fault %s", (_, fault, change) => {
		for (const id of [TRIGGER, OWNER_ALERT]) {
			const claim = claimFor(id) as unknown as Record<string, unknown>;
			change(claim);
			const result = planClaim(claim, PLAN_DEPS);
			expect(sendsOf(result)).toEqual([]);
			expect(dispositions(result)).toEqual([{ kind: "failed", fault }]);
			expect(result.decision).toBeNull();
			wellFormed(result.effects);
			const tasks = ownerTasksOf(result);
			if (id === OWNER_ALERT) {
				expect(tasks).toHaveLength(1);
				expect(tasks[0]).toMatchObject({
					urgency: "urgent",
					reason: "owner_alert_failed",
					detail: fault,
					trigger_id: OWNER_ALERT,
				});
				expect(JSON.stringify(tasks)).not.toContain(OWNER_PHONE);
			} else expect(tasks).toEqual([]);
		}
	});

	it("a tier-4 message waiting for approval with a broken hasher is the fault, not a request without its hash", () => {
		const result = planOf(planClaim, claimFor(TIER4), { hash: throwing });
		expect(dispositions(result)).toEqual([
			{ kind: "failed", fault: "hash_unavailable" },
		]);
		const approved = claimFor(TIER4);
		approved.facts.approval = approvalOf(approved);
		expect(
			dispositions(planOf(planClaim, approved, { hash: throwing })),
		).toEqual([{ kind: "failed", fault: "hash_unavailable" }]);
	});

	it("the alert's fault task carries the emergency's one dedupe key (C8)", () => {
		const fault = ownerTasksOf(
			planOf(planClaim, claimFor(OWNER_ALERT), { hash: throwing }),
		)[0];
		const skipped = claimFor(OWNER_ALERT);
		skipped.facts.switches = {};
		const skip = ownerTasksOf(planOf(planClaim, skipped))[0];
		const dead = claimFor(OWNER_ALERT);
		dead.row.attempts = MAX_ATTEMPTS;
		const letter = ownerTasksOf(planOf(planClaim, dead))[0];
		expect(fault?.dedupe_key).toBeDefined();
		expect(fault?.dedupe_key).toBe(skip?.dedupe_key);
		expect(fault?.dedupe_key).toBe(letter?.dedupe_key);
		expect(fault?.subject_id).toBe(SUBJECT_ID);
	});

	/* Refusals on the merits stay skips. */
	it.each([
		[
			"the switch is off",
			(c: ClaimObj) => {
				c.facts.switches = {};
			},
			"switch_off",
		],
		[
			"the row is another candidate's",
			(c: ClaimObj) => {
				c.row.idempotency_key = "fu1:00000000000000f2";
			},
			"row_mismatch",
		],
		[
			"the address changed",
			(c: ClaimObj) => {
				c.row.address = "+12025550177";
			},
			"address_changed",
		],
	] as const)("%s: a terminal skip, never a fault", (_, change, reason) => {
		const claim = claimFor(TRIGGER);
		change(claim);
		expect(dispositions(planOf(planClaim, claim))).toEqual([
			{ kind: "skip", reason },
		]);
	});
});

describe("C12 in the runner: a fault is one more failed attempt, and the row is retried", () => {
	/* Kills F1 at the runner, and F2 (R77). */
	it("the facts reader rejects (a customer row): the row is failed, not closed, and runClaim resolves", async () => {
		const world = new ClaimWorld(claimFor(TRIGGER));
		world.failReads = 1;
		const result = await runClaim(world.claim(), world.ports, OPTIONS);
		expect(result).toMatchObject({
			status: "failed",
			error_code: "facts_incomplete",
			provider_message_id: null,
		});
		expect(result.effects).toContainEqual({
			kind: "failed",
			fault: "facts_incomplete",
		});
		wellFormed(result.effects);
		expect(world.sender.calls).toEqual([]);
		expect(world.ownerTasks.raised).toEqual([]);
		expect(world.queue.get("row-1")).toMatchObject({
			state: "queued",
			attempts: 1,
			last_error_code: "facts_incomplete",
			closed_reason: null,
		});
		expect(world.journal.filter((e) => e.startsWith("queue.mark"))).toEqual([
			"queue.markFailed",
		]);
		/* The next claim reads afresh and sends. */
		const again = await runClaim(world.claim(), world.ports, OPTIONS);
		expect(again.status).toBe("sent");
		expect(world.queue.get("row-1")).toMatchObject({
			state: "sent",
			attempts: 1,
		});
	});

	it("the facts reader rejects for the owner alert: the urgent task is raised before the row is written", async () => {
		const world = new ClaimWorld(claimFor(OWNER_ALERT));
		world.failReads = 1;
		const result = await runClaim(world.claim(), world.ports, OPTIONS);
		expect(result.status).toBe("failed");
		expect(result.error_code).toBe("facts_incomplete");
		expect(world.ownerTasks.raised).toHaveLength(1);
		expect(world.ownerTasks.raised[0]).toMatchObject({
			urgency: "urgent",
			reason: "owner_alert_failed",
			detail: "facts_incomplete",
			trigger_id: OWNER_ALERT,
		});
		expect(world.index("owner_tasks.raise")).toBeGreaterThanOrEqual(0);
		expect(world.index("owner_tasks.raise")).toBeLessThan(
			world.index("queue.markFailed"),
		);
		expect(world.queue.get("row-1")).toMatchObject({
			state: "queued",
			attempts: 1,
		});
	});

	/* Kills F1 and F3: a fault that lasts ends in a dead letter, with the owner told. */
	it.each([
		[
			"the facts reader always rejects",
			(w: ClaimWorld) => {
				w.failReads = 99;
			},
			(w: ClaimWorld) => w.ports,
		],
		[
			"the hasher always throws",
			() => undefined,
			(w: ClaimWorld): ClaimPorts => ({ ...w.ports, hasher: throwing }),
		],
	] as const)(
		"%s: max_attempts failed attempts, then dead with one dead-letter task, and nothing transmitted",
		async (_, arrange, portsOf) => {
			const world = new ClaimWorld(claimFor(TRIGGER));
			arrange(world);
			const ports = portsOf(world);
			const rounds = await drain(world, (row) => runClaim(row, ports, OPTIONS));
			expect(rounds).toBe(MAX_ATTEMPTS + 1);
			expect(world.sender.calls).toEqual([]);
			expect(world.queue.get("row-1")).toMatchObject({
				state: "dead",
				closed_reason: "retry_limit",
				attempts: MAX_ATTEMPTS,
			});
			expect(world.ownerTasks.raised).toHaveLength(1);
			expect(world.ownerTasks.raised[0]).toMatchObject({
				reason: "dead_letter",
				detail: "retry_limit",
				trigger_id: TRIGGER,
				contact_id: CONTACT_ID,
			});
		},
	);

	it("an owner alert whose faults last: an urgent task on every fault, then the dead letter's", async () => {
		const world = new ClaimWorld(claimFor(OWNER_ALERT));
		world.failReads = 99;
		await drain(world, (row) => runClaim(row, world.ports, OPTIONS));
		expect(world.sender.calls).toEqual([]);
		expect(world.queue.get("row-1").state).toBe("dead");
		const raised = world.ownerTasks.raised;
		expect(raised).toHaveLength(MAX_ATTEMPTS + 1);
		expect(new Set(raised.map((t) => t.urgency))).toEqual(new Set(["urgent"]));
		expect(raised.slice(0, MAX_ATTEMPTS).map((t) => t.detail)).toEqual(
			Array(MAX_ATTEMPTS).fill("facts_incomplete"),
		);
		expect(raised[MAX_ATTEMPTS]).toMatchObject({
			reason: "owner_alert_failed",
			detail: "retry_limit",
		});
	});

	/* Kills F3 (R76). */
	it("a row at its retry limit is dead even when the facts cannot be read", async () => {
		for (const id of [TRIGGER, OWNER_ALERT]) {
			const claim = claimFor(id);
			claim.row.attempts = MAX_ATTEMPTS;
			const world = new ClaimWorld(claim);
			world.failReads = 1;
			const result = await runClaim(world.claim(), world.ports, OPTIONS);
			expect(result.status).toBe("dead");
			expect(world.queue.get("row-1")).toMatchObject({
				state: "dead",
				closed_reason: "retry_limit",
			});
			expect(world.ownerTasks.raised).toHaveLength(1);
			expect(world.journal).not.toContain("queue.markFailed");
		}
	});
});

describe("C13 (ruling 2): the runner's own check of a send", () => {
	/* Kills F5 and F6: the hasher works for the planner and throws for the runner. */
	it("an owner alert whose hasher throws on its second call: exactly one urgent task, before the row is written, and no transmission", async () => {
		const world = new ClaimWorld(claimFor(OWNER_ALERT));
		const hasher = scriptedHasher({ throwOn: [2] });
		const result = await runClaim(
			world.claim(),
			{ ...world.ports, hasher: hasher.hash },
			OPTIONS,
		);
		expect(hasher.calls()).toBe(2);
		expect(world.sender.calls).toEqual([]);
		expect(result.status).toBe("failed");
		expect(result.error_code).toBe("hash_unavailable");
		expect(world.ownerTasks.raised).toHaveLength(1);
		expect(world.ownerTasks.raised[0]).toMatchObject({
			kind: "owner_task",
			urgency: "urgent",
			reason: "owner_alert_failed",
			detail: "hash_unavailable",
			trigger_id: OWNER_ALERT,
			subject_id: SUBJECT_ID,
		});
		expect(result.effects).toContainEqual(world.ownerTasks.raised[0]);
		expect(world.index("owner_tasks.raise")).toBeLessThan(
			world.index("queue.markFailed"),
		);
		expect(world.queue.get("row-1")).toMatchObject({
			state: "queued",
			attempts: 1,
			last_error_code: "hash_unavailable",
		});
		wellFormed(result.effects);
	});

	it("an owner alert whose hasher answers otherwise on its second call: the skip payload_hash_mismatch, its urgent task first", async () => {
		const world = new ClaimWorld(claimFor(OWNER_ALERT));
		const hasher = scriptedHasher({ switchAt: 2, after: otherHasher });
		const result = await runClaim(
			world.claim(),
			{ ...world.ports, hasher: hasher.hash },
			OPTIONS,
		);
		expect(world.sender.calls).toEqual([]);
		expect(result.status).toBe("skipped");
		expect(world.ownerTasks.raised).toHaveLength(1);
		expect(world.ownerTasks.raised[0]).toMatchObject({
			urgency: "urgent",
			reason: "owner_alert_skipped",
			detail: "payload_hash_mismatch",
			trigger_id: OWNER_ALERT,
			subject_id: SUBJECT_ID,
		});
		expect(world.index("owner_tasks.raise")).toBeLessThan(
			world.index("queue.markSkipped"),
		);
		expect(world.queue.get("row-1")).toMatchObject({
			state: "skipped",
			closed_reason: "payload_hash_mismatch",
		});
	});

	it("an owner alert's send under a key that is not the row's: the skip row_mismatch, its urgent task first", async () => {
		const claim = claimFor(OWNER_ALERT);
		const world = new ClaimWorld(claim);
		const effect = {
			...sendOf(claim),
			idempotency_key: "fu1:00000000000000dd",
		};
		const result = await applyClaimEffects(
			world.claim(),
			[effect],
			world.ports,
		);
		expect(world.sender.calls).toEqual([]);
		expect(result.status).toBe("skipped");
		expect(world.ownerTasks.raised).toHaveLength(1);
		expect(world.ownerTasks.raised[0]).toMatchObject({
			urgency: "urgent",
			reason: "owner_alert_skipped",
			detail: "row_mismatch",
		});
		expect(world.index("owner_tasks.raise")).toBeLessThan(
			world.index("queue.markSkipped"),
		);
		expect(world.queue.get("row-1").closed_reason).toBe("row_mismatch");
	});

	it("the alert's task is raised even when writing the row then fails", async () => {
		const world = new ClaimWorld(claimFor(OWNER_ALERT));
		world.queue.failNext("markFailed");
		const hasher = scriptedHasher({ throwOn: [2] });
		await expect(
			runClaim(world.claim(), { ...world.ports, hasher: hasher.hash }, OPTIONS),
		).rejects.toThrow();
		expect(world.ownerTasks.raised).toHaveLength(1);
		expect(world.sender.calls).toEqual([]);
	});

	it("a customer message whose hasher throws on its second call: the fault, no task, no transmission", async () => {
		const world = new ClaimWorld(claimFor(TRIGGER));
		const hasher = scriptedHasher({ throwOn: [2] });
		const result = await runClaim(
			world.claim(),
			{ ...world.ports, hasher: hasher.hash },
			OPTIONS,
		);
		expect(result.status).toBe("failed");
		expect(result.error_code).toBe("hash_unavailable");
		expect(world.sender.calls).toEqual([]);
		expect(world.ownerTasks.raised).toEqual([]);
		expect(world.queue.get("row-1")).toMatchObject({
			state: "queued",
			attempts: 1,
			last_error_code: "hash_unavailable",
		});
	});

	/* Kills R72: the hasher never sees a text that is not a send payload. */
	it.each([
		[
			"an extra member",
			(e: SendEffect) => ({
				...e,
				payload: { ...e.payload, bcc: "x@example.com" },
			}),
		],
		[
			"an empty address",
			(e: SendEffect) => ({
				...e,
				payload: { ...e.payload, to: { ...e.payload.to, address: "" } },
			}),
		],
		[
			"an unknown channel",
			(e: SendEffect) => ({
				...e,
				payload: { ...e.payload, to: { ...e.payload.to, channel: "fax" } },
			}),
		],
	] as const)(
		"a send whose payload has %s is not transmitted and the hasher is not asked",
		async (_, tamper) => {
			for (const id of [TRIGGER, OWNER_ALERT]) {
				const claim = claimFor(id);
				const world = new ClaimWorld(claim);
				const spy = spyHasher();
				const effect = tamper(sendOf(claim)) as unknown as ClaimEffect;
				const result = await applyClaimEffects(world.claim(), [effect], {
					...world.ports,
					hasher: spy.deps.hash,
				});
				expect(spy.calls).toEqual([]);
				expect(world.sender.calls).toEqual([]);
				expect(result.status).toBe("skipped");
				expect(world.queue.get("row-1")).toMatchObject({
					state: "skipped",
					closed_reason: "invalid_input",
				});
				/* C13: every refusal of the alert is the owner's urgent task, before the write. */
				if (id === OWNER_ALERT) {
					expect(world.ownerTasks.raised).toEqual([
						expect.objectContaining({
							urgency: "urgent",
							reason: "owner_alert_skipped",
							detail: "invalid_input",
						}),
					]);
					expect(world.index("owner_tasks.raise")).toBeLessThan(
						world.index("queue.markSkipped"),
					);
				} else expect(world.ownerTasks.raised).toEqual([]);
			}
		},
	);
});

describe("the runner's surviving mutants (CLM-7)", () => {
	/* Kills R75. */
	it("a failed alert: the owner is told before the row is marked failed, and still told when that write fails", async () => {
		const world = new ClaimWorld(claimFor(OWNER_ALERT));
		world.sender.script = ["unavailable"];
		await runClaim(world.claim(), world.ports, OPTIONS);
		expect(world.index("owner_tasks.raise")).toBeGreaterThan(
			world.index("sender.transmit:start"),
		);
		expect(world.index("owner_tasks.raise")).toBeLessThan(
			world.index("queue.markFailed"),
		);

		const failing = new ClaimWorld(claimFor(OWNER_ALERT));
		failing.sender.script = [new Error("provider down")];
		failing.queue.failNext("markFailed");
		await expect(
			runClaim(failing.claim(), failing.ports, OPTIONS),
		).rejects.toThrow();
		expect(failing.ownerTasks.raised).toHaveLength(1);
		expect(failing.ownerTasks.raised[0]).toMatchObject({
			reason: "owner_alert_failed",
			detail: SENDER_THREW_CODE,
		});
	});

	/* Kills R79. */
	it.each([
		[
			"an unknown code holding a number",
			{ code: `carrier_${PHONE_A}`, message: "x" },
		],
		["a numeric code", { code: 42, message: "x" }],
		["no error at all", undefined],
	] as const)(
		"a sender refusing with %s is recorded as sender_threw, never as given",
		async (_, error) => {
			for (const id of [TRIGGER, OWNER_ALERT]) {
				const world = new ClaimWorld(claimFor(id));
				const sender = new AnsweringSender(world.journal, () => ({
					ok: false,
					error,
				}));
				const result = await runClaim(
					world.claim(),
					world.portsWith(sender),
					OPTIONS,
				);
				expect(sender.calls).toHaveLength(1);
				expect(result.status).toBe("failed");
				expect(result.error_code).toBe(SENDER_THREW_CODE);
				expect(world.queue.get("row-1").last_error_code).toBe(
					SENDER_THREW_CODE,
				);
				/* The send effect in result.effects carries the address by design (CLM-14). */
				const recorded = JSON.stringify([
					result.error_code,
					world.queue.get("row-1").last_error_code,
					world.ownerTasks.raised,
				]);
				expect(recorded).not.toContain("carrier_");
				expect(recorded).not.toContain(PHONE_A);
				expect(JSON.stringify(result)).not.toContain("carrier_");
			}
		},
	);

	/* Kills R80. */
	it.each([
		["two sends", (s: SendEffect): ClaimEffect[] => [s, s]],
		[
			"a send and a skip",
			(s: SendEffect): ClaimEffect[] => [
				s,
				{ kind: "skip", reason: "switch_off" },
			],
		],
		[
			"a skip and a send",
			(s: SendEffect): ClaimEffect[] => [
				{ kind: "skip", reason: "switch_off" },
				s,
			],
		],
		[
			"a dead letter and a fault",
			(): ClaimEffect[] => [
				{ kind: "dead", reason: "retry_limit" },
				{ kind: "failed", fault: "hash_unavailable" },
			],
		],
		["nothing", (): ClaimEffect[] => []],
	] as const)(
		"a list holding %s is carried out as the skip invalid_input, nothing transmitted",
		async (_, effects) => {
			const claim = claimFor(TRIGGER);
			const world = new ClaimWorld(claim);
			const result = await applyClaimEffects(
				world.claim(),
				effects(sendOf(claim)),
				world.ports,
			);
			expect(world.sender.calls).toEqual([]);
			expect(result.status).toBe("skipped");
			expect(world.queue.get("row-1")).toMatchObject({
				state: "skipped",
				closed_reason: "invalid_input",
				attempts: 0,
			});
		},
	);

	it("a `failed` effect given to applyClaimEffects is one markFailed and no transmission", async () => {
		const world = new ClaimWorld(claimFor(TRIGGER));
		const result = await applyClaimEffects(
			world.claim(),
			[{ kind: "failed", fault: "facts_incomplete" }],
			world.ports,
		);
		expect(result.status).toBe("failed");
		expect(result.error_code).toBe("facts_incomplete");
		expect(world.sender.calls).toEqual([]);
		expect(world.journal.filter((e) => e.startsWith("queue."))).toEqual([
			"queue.claim:row-1",
			"queue.markFailed",
		]);
	});

	it("the hasher the runner checks with is the ports' own: refHasher in, refHasher out", async () => {
		const world = new ClaimWorld(claimFor(TRIGGER));
		const hasher = scriptedHasher({ inner: refHasher });
		const result = await runClaim(
			world.claim(),
			{ ...world.ports, hasher: hasher.hash },
			OPTIONS,
		);
		expect(result.status).toBe("sent");
		expect(hasher.calls()).toBeGreaterThanOrEqual(2);
	});
});
