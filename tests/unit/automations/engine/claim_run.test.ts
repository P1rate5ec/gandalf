import { describe, expect, it } from "vitest";
import { DisabledMessageSender } from "../../../../src/adapters/messaging/disabled.js";
import type {
	MessageSendError,
	OutboundMessage,
} from "../../../../src/adapters/messaging/port.js";
import {
	CLAIM_CHANNELS,
	type ClaimChannel,
	type ClaimEffect,
	type ClaimRunResult,
	type ClaimSendErrorCode,
	claimEffectSchema,
	type OwnerTaskEffect,
	SEND_ERROR_CODES,
	SENDER_THREW_CODE,
	type SendEffect,
} from "../../../../src/domain/automations/engine/claim_contract.js";
import {
	applyClaimEffects,
	runClaim,
} from "../../../../src/domain/automations/engine/claim_run.js";
import {
	approvalOf,
	atInstant,
	type ClaimObj,
	ClaimWorld,
	canonicalJson,
	claimFor,
	EMAIL_A,
	MAX_ATTEMPTS,
	MessagingPortSender,
	MORNING,
	NIGHT,
	OWNER_ALERT,
	OWNER_PHONE,
	otherHasher,
	PHONE_A,
	PHONE_B,
	refPayload,
	refSha,
} from "../../../support/claim_world.js";
import {
	addMs,
	CONTACT_ID,
	event,
	hours,
	type Json,
	minutes,
	NOW,
	type Obj,
	SUBJECT_ID,
} from "./fixtures.js";

/*
 * runClaim: one claimed row, carried out through ports (a facts reader, the queue, the
 * sender, the owner-task port, a clock). It reads the facts fresh, takes the instant from
 * the clock, plans (planClaim) and applies the plan's effects; applyClaimEffects applies
 * a given list. Everything here runs on a manual clock and in-memory fakes that write one
 * journal, so the ORDER of what happened is asserted, not timed.
 *
 * Rulings, for the coordinator to confirm:
 *   R1 owner tasks are raised first, before any other effect is applied, wherever they
 *      stand in the list: the owner is told even if the sender or the queue then fails;
 *   R2 a row is marked sent only after the sender has answered ok; a refusal or a throw
 *      of the sender never marks it sent, is never swallowed (the row gets one more
 *      failed attempt with the sender's error code, or SENDER_THREW_CODE; never the
 *      thrown text) and does not make runClaim reject;
 *   R3 the runner transmits effect.payload itself under effect.idempotency_key, after
 *      checking once more that ports.hasher gives effect.payload_hash for the payload's
 *      canonical form (claimPayloadHash(payload, ports.hasher)) and that the key is the
 *      row's; otherwise nothing is transmitted and the row is skipped. The same
 *      ports.hasher is handed to the planner (ruling B), so a hash is never trusted
 *      across algorithms;
 *   R4 a failed transmission of the owner alert raises the urgent owner task at once
 *      ("or the urgent-task fallback"); a failed customer message raises none until the
 *      row is dead;
 *   R5 retries are bounded by options.max_attempts and end in `dead` plus an owner task;
 *   R6 a crash between "sent" and "marked sent" leaves the row leased; the next claim
 *      transmits again under the SAME key and payload hash, which the sender treats as
 *      a no-op (the port's contract: same key, same message, never delivered twice);
 *   R7 if the facts cannot be read, nothing is transmitted; for the owner alert the
 *      urgent owner task is still raised.
 *
 * Wrong implementations these cases must kill:
 *   M1 marks sent before the sender returns (or without awaiting it);
 *   M2 sends twice on a re-claim (a new key per attempt, or no check of a finished row);
 *   M3 swallows a sender error (reports sent, or leaves the row leased with no record);
 *   M4 skips the owner task when the sender throws, or raises it only after sending;
 *   M5 transmits a payload other than the one hashed;
 *   M6 decides at not_before from what it read when it deferred;
 *   M7 retries without bound.
 */

const TRIGGER = "estimate_day_2_5_10";
const TIER4 = "referral_after_job";
const OPTIONS = { max_attempts: MAX_ATTEMPTS };

function worldFor(claim: ClaimObj): ClaimWorld {
	return new ClaimWorld(claim);
}

async function runOnce(world: ClaimWorld): Promise<ClaimRunResult> {
	return runClaim(world.claim(), world.ports, OPTIONS);
}

function expectWellFormed(result: ClaimRunResult): void {
	for (const effect of result.effects)
		expect(claimEffectSchema.safeParse(effect).success).toBe(true);
}

function sendEffectOf(claim: ClaimObj): SendEffect {
	const payload = refPayload(claim) as unknown as SendEffect["payload"];
	return {
		kind: "send",
		payload,
		payload_hash: refSha(payload as unknown as Json),
		idempotency_key: claim.row.idempotency_key,
		approval_id: null,
		on_failure: null,
	};
}

function urgentTask(): OwnerTaskEffect {
	return {
		kind: "owner_task",
		urgency: "urgent",
		reason: "owner_alert_skipped",
		detail: "switch_off",
		dedupe_key: "owner_alert:test",
		trigger_id: OWNER_ALERT,
		contact_id: "owner",
		subject_id: SUBJECT_ID,
	};
}

describe("the ports speak the existing vocabularies (compile-time)", () => {
	it("the claim channels and send error codes are the messaging port's, both ways", () => {
		const channelOut: OutboundMessage["channel"] = "sms" as ClaimChannel;
		const channelIn: ClaimChannel = "sms" as OutboundMessage["channel"];
		const codeOut: MessageSendError["code"] = "rejected" as ClaimSendErrorCode;
		const codeIn: ClaimSendErrorCode = "rejected" as MessageSendError["code"];
		expect([channelOut, channelIn, codeOut, codeIn]).toEqual([
			"sms",
			"sms",
			"rejected",
			"rejected",
		]);
		expect([...CLAIM_CHANNELS].sort()).toEqual(["email", "sms"]);
		expect([...SEND_ERROR_CODES].sort()).toEqual([
			"not_configured",
			"rejected",
			"unavailable",
		]);
	});
});

describe("runClaim: a send", () => {
	it("reads fresh, transmits exactly the payload hashed under the row's key, then marks the row sent", async () => {
		const claim = claimFor(TRIGGER);
		const world = worldFor(claim);
		const result = await runOnce(world);

		expect(result.status).toBe("sent");
		expect(result.error_code).toBeNull();
		expect(result.provider_message_id).toBe(
			`fake:${claim.row.idempotency_key}`,
		);
		expectWellFormed(result);
		expect(world.reads).toBe(1);
		expect(world.sender.calls).toEqual([
			{
				payload: refPayload(claim),
				payload_hash: refSha(refPayload(claim)),
				idempotency_key: claim.row.idempotency_key,
			},
		]);
		const row = world.queue.get("row-1");
		expect(row).toMatchObject({
			state: "sent",
			attempts: 0,
			provider_message_id: `fake:${claim.row.idempotency_key}`,
			sent_payload_hash: refSha(refPayload(claim)),
		});
		expect(world.ownerTasks.raised).toEqual([]);
	});

	/* Kills M1. The fake sender answers three microtask turns after it is called. */
	it("the row is marked sent only after the sender has answered", async () => {
		const world = worldFor(claimFor(TRIGGER));
		await runOnce(world);
		const read = world.index("facts.read");
		const start = world.index("sender.transmit:start");
		const end = world.index("sender.transmit:end");
		const marked = world.index("queue.markSent");
		expect(read).toBeGreaterThanOrEqual(0);
		expect(start).toBeGreaterThan(read);
		expect(end).toBeGreaterThan(start);
		expect(marked).toBeGreaterThan(end);
		expect(world.journal.filter((e) => e.startsWith("queue.mark"))).toEqual([
			"queue.markSent",
		]);
	});

	it("the instant comes from the clock port, not from the facts or the wall clock", async () => {
		const claim = claimFor(TRIGGER);
		const world = worldFor(claim);
		world.clock.set(new Date(NIGHT));
		const result = await runOnce(world);
		expect(result.status).toBe("rescheduled");
		expect(world.sender.calls).toEqual([]);
		expect(world.queue.get("row-1")).toMatchObject({
			state: "queued",
			due_at: MORNING,
		});
	});

	it("an email candidate is transmitted on the email channel (nothing assumes sms)", async () => {
		const claim = claimFor("review_after_completion", { channel: "email" });
		const world = worldFor(claim);
		const result = await runOnce(world);
		expect(result.status).toBe("sent");
		expect(world.sender.calls[0]?.payload.to).toEqual({
			address: EMAIL_A,
			channel: "email",
		});
	});
});

describe("runClaim: a sender failure is never a send and never swallowed (R2)", () => {
	/* Kills M3. */
	it.each(SEND_ERROR_CODES)(
		"the sender refuses with %s: one more failed attempt, the code recorded, not sent",
		async (code) => {
			const world = worldFor(claimFor(TRIGGER));
			world.sender.script = [code];
			const result = await runOnce(world);
			expect(result.status).toBe("failed");
			expect(result.error_code).toBe(code);
			expect(result.provider_message_id).toBeNull();
			expect(world.sender.calls).toHaveLength(1);
			expect(world.sender.delivered.size).toBe(0);
			expect(world.journal).not.toContain("queue.markSent");
			expect(world.journal).toContain("queue.markFailed");
			expect(world.queue.get("row-1")).toMatchObject({
				state: "queued",
				attempts: 1,
				last_error_code: code,
			});
			expect(world.ownerTasks.raised).toEqual([]);
		},
	);

	it("the sender throws: runClaim does not reject, the row is not sent, and the thrown text is not recorded", async () => {
		const world = worldFor(claimFor(TRIGGER));
		world.sender.script = [
			new Error(`connect ECONNRESET while texting ${PHONE_A}: hello Pat`),
		];
		const result = await runOnce(world);
		expect(result.status).toBe("failed");
		expect(result.error_code).toBe(SENDER_THREW_CODE);
		expect(world.journal).not.toContain("queue.markSent");
		const row = world.queue.get("row-1");
		expect(row).toMatchObject({
			state: "queued",
			attempts: 1,
			last_error_code: SENDER_THREW_CODE,
		});
		expect(JSON.stringify([result, row.last_error_code])).not.toContain(
			"ECONNRESET",
		);
	});

	it("the disabled sender (the only sender in src/) sends nothing: not_configured, the row not sent", async () => {
		const claim = claimFor(TRIGGER);
		const world = worldFor(claim);
		const sender = new MessagingPortSender(new DisabledMessageSender());
		const result = await runClaim(
			world.claim(),
			world.portsWith(sender),
			OPTIONS,
		);
		expect(result.status).toBe("failed");
		expect(result.error_code).toBe("not_configured");
		expect(sender.asked).toHaveLength(1);
		expect(sender.asked[0]).toMatchObject({
			channel: "sms",
			to: PHONE_A,
			idempotency_key: claim.row.idempotency_key,
		});
		expect(world.queue.get("row-1")).toMatchObject({
			state: "queued",
			attempts: 1,
			last_error_code: "not_configured",
		});
	});
});

describe("runClaim: exactly once across crashes and duplicate claims (E-07, R6)", () => {
	/* Kills M2 (a new key or hash per attempt would deliver twice). */
	it("a crash between sent and marked sent: the re-claim transmits under the same key, a no-op at the sender", async () => {
		const claim = claimFor(TRIGGER);
		const world = worldFor(claim);
		world.queue.failNext("markSent");
		await runOnce(world).catch(() => undefined);
		expect(world.sender.delivered.size).toBe(1);
		expect(world.queue.get("row-1").state).toBe("leased");

		world.queue.expireLeases();
		world.clock.advance(minutes(10));
		const second = await runOnce(world);
		expect(second.status).toBe("sent");
		expect(world.sender.calls).toHaveLength(2);
		expect(world.sender.calls[1]).toEqual(world.sender.calls[0]);
		expect(world.sender.calls[1]?.idempotency_key).toBe(
			claim.row.idempotency_key,
		);
		expect(world.sender.delivered.size).toBe(1);
		expect(world.queue.get("row-1").state).toBe("sent");
		expect(world.queue.claim()).toBeNull();
	});

	/* Kills M2 (no check of a finished row). */
	it("a second worker running the same row after it was marked sent transmits nothing", async () => {
		const world = worldFor(claimFor(TRIGGER));
		const held = world.claim();
		const first = await runClaim(held, world.ports, OPTIONS);
		expect(first.status).toBe("sent");
		const again = await runClaim(held, world.ports, OPTIONS);
		expect(again.status).toBe("skipped");
		expect(world.sender.calls).toHaveLength(1);
		expect(world.sender.delivered.size).toBe(1);
		expect(world.queue.get("row-1").state).toBe("sent");
		expect(world.reads).toBe(2);
	});

	it("two workers running the same leased row at once deliver one message", async () => {
		const claim = claimFor(TRIGGER);
		const world = worldFor(claim);
		const held = world.claim();
		await Promise.all([
			runClaim(held, world.ports, OPTIONS),
			runClaim(held, world.ports, OPTIONS),
		]);
		expect(world.sender.delivered.size).toBe(1);
		for (const call of world.sender.calls)
			expect(call.idempotency_key).toBe(claim.row.idempotency_key);
		expect(world.queue.get("row-1").state).toBe("sent");
	});
});

describe("runClaim: retries are bounded and end in dead plus an owner task (R5)", () => {
	/* Kills M7. */
	it("a sender that never works is tried max_attempts times; the row then dies and the owner is told once", async () => {
		const world = worldFor(claimFor(TRIGGER));
		world.sender.otherwise = "unavailable";
		let rounds = 0;
		for (
			let row = world.queue.claim();
			row !== null;
			row = world.queue.claim()
		) {
			rounds += 1;
			expect(rounds).toBeLessThanOrEqual(MAX_ATTEMPTS + 2);
			await runClaim(row, world.ports, OPTIONS);
			world.clock.advance(minutes(1));
		}
		expect(world.sender.calls).toHaveLength(MAX_ATTEMPTS);
		expect(world.sender.delivered.size).toBe(0);
		expect(world.queue.get("row-1")).toMatchObject({
			state: "dead",
			closed_reason: "retry_limit",
		});
		expect(world.ownerTasks.raised).toHaveLength(1);
		expect(world.ownerTasks.raised[0]).toMatchObject({
			reason: "dead_letter",
			trigger_id: TRIGGER,
			contact_id: CONTACT_ID,
		});
		expect(world.journal).not.toContain("queue.markSent");
	});

	it("a row already at its limit is dead without another transmission", async () => {
		const claim = claimFor(TRIGGER);
		claim.row.attempts = MAX_ATTEMPTS;
		const world = worldFor(claim);
		const result = await runOnce(world);
		expect(result.status).toBe("dead");
		expect(world.sender.calls).toEqual([]);
		expect(world.queue.get("row-1").state).toBe("dead");
		expect(world.ownerTasks.raised).toHaveLength(1);
	});

	it("a sender that recovers on the last attempt sends once", async () => {
		const world = worldFor(claimFor(TRIGGER));
		world.sender.script = ["unavailable", new Error("down"), "ok"];
		for (let row = world.queue.claim(); row !== null; row = world.queue.claim())
			await runClaim(row, world.ports, OPTIONS);
		expect(world.sender.calls).toHaveLength(3);
		expect(world.sender.delivered.size).toBe(1);
		expect(world.queue.get("row-1")).toMatchObject({
			state: "sent",
			attempts: 2,
		});
		expect(world.ownerTasks.raised).toEqual([]);
	});
});

describe("runClaim: the owner alert (E-26, R1, R4, R7)", () => {
	it("a skipped alert: the urgent task is raised before the row is closed, and nothing is transmitted", async () => {
		const claim = claimFor(OWNER_ALERT);
		claim.facts.switches = {};
		const world = worldFor(claim);
		const result = await runOnce(world);
		expect(result.status).toBe("skipped");
		expect(world.sender.calls).toEqual([]);
		expect(world.ownerTasks.raised).toHaveLength(1);
		expect(world.ownerTasks.raised[0]).toMatchObject({
			urgency: "urgent",
			reason: "owner_alert_skipped",
			detail: "switch_off",
		});
		expect(world.index("owner_tasks.raise")).toBeGreaterThanOrEqual(0);
		expect(world.index("owner_tasks.raise")).toBeLessThan(
			world.index("queue.markSkipped"),
		);
		expect(world.queue.get("row-1")).toMatchObject({
			state: "skipped",
			closed_reason: "switch_off",
		});
	});

	it("a skipped alert's task is raised even when closing the row then fails", async () => {
		const claim = claimFor(OWNER_ALERT);
		claim.facts.business.owner_alert_addresses = [];
		const world = worldFor(claim);
		world.queue.failNext("markSkipped");
		await runOnce(world).catch(() => undefined);
		expect(world.ownerTasks.raised).toHaveLength(1);
		expect(world.ownerTasks.raised[0]?.urgency).toBe("urgent");
	});

	/* Kills M4. */
	it.each([
		["throws", new Error("provider down"), SENDER_THREW_CODE],
		["answers unavailable", "unavailable", "unavailable"],
		["answers not_configured", "not_configured", "not_configured"],
	] as const)(
		"the alert's sender %s: the urgent task is raised at once, the row is not sent",
		async (_, step, code) => {
			const world = worldFor(claimFor(OWNER_ALERT));
			world.sender.script = [step];
			const result = await runOnce(world);
			expect(result.status).toBe("failed");
			expect(result.error_code).toBe(code);
			expect(world.journal).not.toContain("queue.markSent");
			expect(world.queue.get("row-1")).toMatchObject({
				state: "queued",
				attempts: 1,
			});
			expect(world.ownerTasks.raised).toHaveLength(1);
			expect(world.ownerTasks.raised[0]).toMatchObject({
				urgency: "urgent",
				reason: "owner_alert_failed",
				detail: code,
				trigger_id: OWNER_ALERT,
				subject_id: SUBJECT_ID,
			});
			expect(result.effects).toContainEqual(world.ownerTasks.raised[0]);
			expectWellFormed(result);
			expect(JSON.stringify(world.ownerTasks.raised)).not.toContain(
				OWNER_PHONE,
			);
		},
	);

	it("an alert that can never be sent ends dead, with urgent tasks of one dedupe key all the way", async () => {
		const world = worldFor(claimFor(OWNER_ALERT));
		world.sender.otherwise = "unavailable";
		let rounds = 0;
		for (
			let row = world.queue.claim();
			row !== null;
			row = world.queue.claim()
		) {
			rounds += 1;
			expect(rounds).toBeLessThanOrEqual(MAX_ATTEMPTS + 2);
			await runClaim(row, world.ports, OPTIONS);
		}
		expect(world.sender.calls).toHaveLength(MAX_ATTEMPTS);
		expect(world.queue.get("row-1").state).toBe("dead");
		const raised = world.ownerTasks.raised;
		expect(raised.length).toBeGreaterThanOrEqual(MAX_ATTEMPTS + 1);
		expect(new Set(raised.map((t) => t.urgency))).toEqual(new Set(["urgent"]));
		expect(new Set(raised.map((t) => t.dedupe_key)).size).toBe(1);
	});

	it("when the facts cannot be read, nothing is transmitted and the alert's urgent task is still raised", async () => {
		const world = worldFor(claimFor(OWNER_ALERT));
		world.failReads = 1;
		await runOnce(world).catch(() => undefined);
		expect(world.sender.calls).toEqual([]);
		expect(world.journal).not.toContain("queue.markSent");
		expect(world.queue.get("row-1").state).not.toBe("sent");
		expect(world.ownerTasks.raised).toHaveLength(1);
		expect(world.ownerTasks.raised[0]).toMatchObject({
			urgency: "urgent",
			trigger_id: OWNER_ALERT,
		});

		const customer = worldFor(claimFor(TRIGGER));
		customer.failReads = 1;
		await runOnce(customer).catch(() => undefined);
		expect(customer.sender.calls).toEqual([]);
		expect(customer.queue.get("row-1").state).not.toBe("sent");
	});

	it("an uncertain opt-out hold raises its owner task through the port and closes the row", async () => {
		const claim = claimFor(TRIGGER);
		claim.facts.events.push(
			event("inbound_message", addMs(NOW, -hours(20)), {
				id: "msg-1",
				address: PHONE_B,
				text: "please cancel it",
			}),
		);
		const world = worldFor(claim);
		const result = await runOnce(world);
		expect(result.status).toBe("skipped");
		expect(world.sender.calls).toEqual([]);
		expect(world.ownerTasks.raised).toHaveLength(1);
		expect(world.ownerTasks.raised[0]?.reason).toBe("opt_out_uncertain");
		expect(world.queue.get("row-1")).toMatchObject({
			state: "skipped",
			closed_reason: "opt_out_uncertain",
		});
	});
});

describe("applyClaimEffects: order and refusal (R1, R3)", () => {
	/* Kills M4: wherever the task stands in the list, it is raised before the send. */
	it.each(["task listed first", "task listed last"] as const)(
		"the owner task is raised before the transmission and survives the sender throwing (%s)",
		async (order) => {
			const claim = claimFor(OWNER_ALERT);
			const world = worldFor(claim);
			world.sender.script = [new Error("provider down")];
			const effects: ClaimEffect[] =
				order === "task listed first"
					? [urgentTask(), sendEffectOf(claim)]
					: [sendEffectOf(claim), urgentTask()];
			const result = await applyClaimEffects(
				world.claim(),
				effects,
				world.ports,
			);
			expect(result.status).toBe("failed");
			expect(world.ownerTasks.raised[0]).toEqual(urgentTask());
			expect(world.index("owner_tasks.raise")).toBeGreaterThanOrEqual(0);
			expect(world.index("owner_tasks.raise")).toBeLessThan(
				world.index("sender.transmit:start"),
			);
			expect(world.journal).not.toContain("queue.markSent");
		},
	);

	it("the owner task is raised before a skip is written, and survives that write failing", async () => {
		const world = worldFor(claimFor(OWNER_ALERT));
		world.queue.failNext("markSkipped");
		await applyClaimEffects(
			world.claim(),
			[{ kind: "skip", reason: "switch_off" }, urgentTask()],
			world.ports,
		).catch(() => undefined);
		expect(world.ownerTasks.raised).toEqual([urgentTask()]);
	});

	/* Kills M5. */
	it.each([
		[
			"the address",
			(e: SendEffect) => {
				e.payload.to.address = PHONE_B;
			},
		],
		[
			"the channel",
			(e: SendEffect) => {
				e.payload.to.channel = "email";
			},
		],
		[
			"the sender",
			(e: SendEffect) => {
				e.payload.sender = "Another Business";
			},
		],
		[
			"the template version",
			(e: SendEffect) => {
				e.payload.template_version = "tv-9";
			},
		],
		[
			"the message",
			(e: SendEffect) => {
				(e.payload.message as Obj).facts = { amount_minor: 1 };
			},
		],
		[
			"the hash",
			(e: SendEffect) => {
				e.payload_hash = refSha({ other: true });
			},
		],
		[
			"the hash's case",
			(e: SendEffect) => {
				e.payload_hash = e.payload_hash.toUpperCase();
			},
		],
	] as const)(
		"a send whose payload is not the one hashed (%s differs) is not transmitted",
		async (_, tamper) => {
			const claim = claimFor(TRIGGER);
			const world = worldFor(claim);
			const effect = sendEffectOf(claim);
			tamper(effect);
			const result = await applyClaimEffects(
				world.claim(),
				[effect],
				world.ports,
			);
			expect(world.sender.calls).toEqual([]);
			expect(result.status).toBe("skipped");
			expect(world.journal).not.toContain("queue.markSent");
			expect(world.queue.get("row-1")).toMatchObject({
				state: "skipped",
				closed_reason: "payload_hash_mismatch",
			});
		},
	);

	it("a send under a key that is not the row's is not transmitted", async () => {
		const claim = claimFor(TRIGGER);
		const world = worldFor(claim);
		const effect = sendEffectOf(claim);
		effect.idempotency_key = "fu1:00000000000000dd";
		const result = await applyClaimEffects(
			world.claim(),
			[effect],
			world.ports,
		);
		expect(world.sender.calls).toEqual([]);
		expect(result.status).toBe("skipped");
		expect(world.queue.get("row-1").state).toBe("skipped");
	});

	it("an untampered send effect is transmitted as it is", async () => {
		const claim = claimFor(TRIGGER);
		const world = worldFor(claim);
		const effect = sendEffectOf(claim);
		const result = await applyClaimEffects(
			world.claim(),
			[effect],
			world.ports,
		);
		expect(result.status).toBe("sent");
		expect(world.sender.calls).toEqual([
			{
				payload: effect.payload,
				payload_hash: effect.payload_hash,
				idempotency_key: effect.idempotency_key,
			},
		]);
	});

	it.each([
		[
			{ kind: "reschedule", not_before: MORNING, reason: "quiet_hours" },
			"rescheduled",
			"queued",
		],
		[{ kind: "skip", reason: "no_consent" }, "skipped", "skipped"],
		[{ kind: "dead", reason: "retry_limit" }, "dead", "dead"],
		[
			{
				kind: "await_approval",
				idempotency_key: "fu1:00000000000000ee",
				payload_hash: "0123456789abcdef",
				payload_sha256: refSha({ any: 1 }),
			},
			"awaiting_approval",
			"pending_approval",
		],
	] as const)(
		"each other effect is one queue write and no transmission: %j",
		async (effect, status, state) => {
			const world = worldFor(claimFor(TRIGGER));
			const result = await applyClaimEffects(
				world.claim(),
				[effect as ClaimEffect],
				world.ports,
			);
			expect(result.status).toBe(status);
			expect(world.sender.calls).toEqual([]);
			expect(world.queue.get("row-1").state).toBe(state);
			expect(world.journal.filter((e) => e.startsWith("queue."))).toHaveLength(
				2,
			);
		},
	);
});

describe("E-21 at not_before: decided again with what arrived in between (M6)", () => {
	async function deferAtNight(world: ClaimWorld): Promise<void> {
		const deferred = await runOnce(world);
		expect(deferred.status).toBe("rescheduled");
		expect(deferred.effects).toEqual([
			{ kind: "reschedule", not_before: MORNING, reason: "quiet_hours" },
		]);
		expect(world.sender.calls).toEqual([]);
		expect(world.queue.get("row-1")).toMatchObject({
			state: "queued",
			due_at: MORNING,
		});
		/* Not due before its time. */
		world.clock.set(new Date(addMs(MORNING, -minutes(1))));
		expect(world.queue.claim()).toBeNull();
	}

	it("nothing arrived: the message goes at not_before", async () => {
		const world = worldFor(atInstant(claimFor(TRIGGER), NIGHT));
		await deferAtNight(world);
		world.clock.set(new Date(MORNING));
		const result = await runOnce(world);
		expect(result.status).toBe("sent");
		expect(world.sender.delivered.size).toBe(1);
		expect(world.reads).toBe(2);
	});

	it.each([
		[
			"a STOP from the contact's other number",
			"opted_out",
			(w: ClaimWorld) => {
				w.facts.events.push(
					event("inbound_message", addMs(NIGHT, hours(2)), {
						address: PHONE_B,
						text: "STOP",
					}),
				);
			},
		],
		[
			"an opt-out recorded for the contact",
			"opted_out",
			(w: ClaimWorld) => {
				w.facts.events.push(
					event("opt_out", addMs(NIGHT, hours(2)), { contact_id: CONTACT_ID }),
				);
			},
		],
		[
			"a reply",
			"stopped",
			(w: ClaimWorld) => {
				w.facts.events.push(
					event("reply", addMs(NIGHT, hours(2)), { address: PHONE_A }),
				);
			},
		],
		[
			"the consent revoked",
			"no_consent",
			(w: ClaimWorld) => {
				for (const record of w.facts.consents as Obj[])
					record.revoked_at = addMs(NIGHT, hours(2));
			},
		],
		[
			"the switch turned off",
			"switch_off",
			(w: ClaimWorld) => {
				w.facts.switches = {};
			},
		],
		[
			"the contact erased",
			"contact_erased",
			(w: ClaimWorld) => {
				(w.facts.candidate.contact as Obj).erased_at = addMs(NIGHT, hours(2));
			},
		],
	] as const)(
		"%s arrived while it waited: it is not sent at not_before",
		async (_, reason, arrive) => {
			const world = worldFor(atInstant(claimFor(TRIGGER), NIGHT));
			await deferAtNight(world);
			arrive(world);
			world.clock.set(new Date(MORNING));
			const result = await runOnce(world);
			expect(result.status).toBe("skipped");
			expect(result.effects).toContainEqual({ kind: "skip", reason });
			expect(world.sender.calls).toEqual([]);
			expect(world.queue.get("row-1")).toMatchObject({
				state: "skipped",
				closed_reason: reason,
			});
			expect(world.reads).toBe(2);
		},
	);

	it("a message not yet due waits for its due time, then goes", async () => {
		const claim = claimFor(TRIGGER);
		const due = addMs(NOW, hours(2));
		claim.facts.candidate.due_at = due;
		const world = worldFor(claim);
		const early = await runOnce(world);
		expect(early.status).toBe("rescheduled");
		expect(world.queue.get("row-1").due_at).toBe(due);
		world.clock.set(new Date(due));
		const result = await runOnce(world);
		expect(result.status).toBe("sent");
	});
});

describe("runClaim: a tier-4 send waits for its approval", () => {
	it("no approval: the row waits, nothing is transmitted; approved: exactly the approved payload goes", async () => {
		const claim = claimFor(TIER4);
		const world = worldFor(claim);
		const waiting = await runOnce(world);
		expect(waiting.status).toBe("awaiting_approval");
		expect(world.sender.calls).toEqual([]);
		expect(world.queue.get("row-1").state).toBe("pending_approval");

		const approval = approvalOf(claim);
		world.facts.approval = approval;
		world.queue.release("row-1");
		const result = await runOnce(world);
		expect(result.status).toBe("sent");
		expect(world.sender.calls).toHaveLength(1);
		expect(world.sender.calls[0]?.payload_hash).toBe(approval.payload_sha256);
		expect(refSha(world.sender.calls[0]?.payload as unknown as Json)).toBe(
			approval.payload_sha256,
		);
	});

	it("an approval of another payload: nothing is transmitted", async () => {
		const claim = claimFor(TIER4);
		claim.facts.approval = approvalOf(claim, {
			payload_sha256: refSha({ another: "payload" }),
		});
		const world = worldFor(claim);
		const result = await runOnce(world);
		expect(result.status).toBe("skipped");
		expect(world.sender.calls).toEqual([]);
		expect(world.queue.get("row-1").closed_reason).toBe(
			"payload_hash_mismatch",
		);
	});
});

/*
 * Ruling B: the runner takes its hasher from its ports, hands that same hasher to the
 * planner and checks a send's hash with it once more. Wrong implementations these cases
 * must kill: a runner that plans with one hasher and checks with another (or with one of
 * its own); a runner that transmits on a hash made under another algorithm; a runner
 * that lets a broken hasher throw, or sends without a hash.
 */
describe("E-27, ruling B: the runner hashes with ports.hasher, and with nothing else", () => {
	it("plans and checks with the hasher of its ports: what is transmitted and recorded carries that hasher's hash", async () => {
		const claim = claimFor(TRIGGER);
		const world = worldFor(claim);
		const asked: unknown[] = [];
		const ports = {
			...world.ports,
			hasher: (canonical: string) => {
				asked.push(canonical);
				return otherHasher(canonical);
			},
		};
		const result = await runClaim(world.claim(), ports, OPTIONS);
		const expected = otherHasher(canonicalJson(refPayload(claim)));
		expect(result.status).toBe("sent");
		expect(world.sender.calls).toHaveLength(1);
		expect(world.sender.calls[0]?.payload_hash).toBe(expected);
		expect(world.queue.get("row-1")).toMatchObject({
			state: "sent",
			sent_payload_hash: expected,
		});
		expect(asked.length).toBeGreaterThanOrEqual(1);
		for (const text of asked)
			expect(text).toBe(canonicalJson(refPayload(claim)));
	});

	it("an effect hashed under another algorithm than the ports' is not transmitted", async () => {
		const claim = claimFor(TRIGGER);
		const world = worldFor(claim);
		/* A well-formed send, hashed with SHA-256; these ports hash otherwise. */
		const effect = sendEffectOf(claim);
		const result = await applyClaimEffects(world.claim(), [effect], {
			...world.ports,
			hasher: otherHasher,
		});
		expect(world.sender.calls).toEqual([]);
		expect(result.status).toBe("skipped");
		expect(world.journal).not.toContain("queue.markSent");
		expect(world.queue.get("row-1")).toMatchObject({
			state: "skipped",
			closed_reason: "payload_hash_mismatch",
		});
	});

	it("tier 4: an approval made under SHA-256 approves nothing for a runner whose ports hash otherwise", async () => {
		const claim = claimFor(TIER4);
		claim.facts.approval = approvalOf(claim);
		const world = worldFor(claim);
		const result = await runClaim(
			world.claim(),
			{ ...world.ports, hasher: otherHasher },
			OPTIONS,
		);
		expect(world.sender.calls).toEqual([]);
		expect(result.status).toBe("skipped");
		expect(world.queue.get("row-1").closed_reason).toBe(
			"payload_hash_mismatch",
		);
	});

	it.each([
		[
			"throws",
			(): string => {
				throw new Error("no hash today");
			},
		],
		["answers junk", (): string => "not a hash"],
		["answers nothing", (): string => undefined as unknown as string],
	] as const)(
		/*
		 * Rewritten for ruling 4 of review round 2 (C12): the row was closed as skipped
		 * (hash_unavailable); a hasher fault is now one more failed attempt, retried.
		 */
		"a hasher that %s: nothing is transmitted, the row is failed and retried, runClaim does not reject",
		async (_, hasher) => {
			for (const id of [TRIGGER, OWNER_ALERT]) {
				const world = worldFor(claimFor(id));
				const ports = { ...world.ports, hasher };
				const result = await runClaim(world.claim(), ports, OPTIONS);
				expect(world.sender.calls).toEqual([]);
				expect(result.status).toBe("failed");
				expect(result.error_code).toBe("hash_unavailable");
				expect(world.queue.get("row-1")).toMatchObject({
					state: "queued",
					attempts: 1,
					last_error_code: "hash_unavailable",
					closed_reason: null,
				});
				/* The owner alert that could not be sent is still the owner's urgent task. */
				expect(world.ownerTasks.raised).toHaveLength(
					id === OWNER_ALERT ? 1 : 0,
				);
			}

			/* The same for a given, well-formed effect: checked with the broken hasher, never sent. */
			const claim = claimFor(TRIGGER);
			const world = worldFor(claim);
			const result = await applyClaimEffects(
				world.claim(),
				[sendEffectOf(claim)],
				{ ...world.ports, hasher },
			);
			expect(world.sender.calls).toEqual([]);
			expect(result.status).toBe("failed");
			expect(world.journal).not.toContain("queue.markSent");
			expect(world.queue.get("row-1")).toMatchObject({
				state: "queued",
				attempts: 1,
				last_error_code: "hash_unavailable",
			});
		},
	);
});
