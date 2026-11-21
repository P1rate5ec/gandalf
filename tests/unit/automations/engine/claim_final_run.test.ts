import { describe, expect, it } from "vitest";
import {
	PROVIDER_MESSAGE_ID_MAX_CHARS,
	SENDER_THREW_CODE,
} from "../../../../src/domain/automations/engine/claim_contract.js";
import { runClaim } from "../../../../src/domain/automations/engine/claim_run.js";
import {
	AnsweringSender,
	ClaimWorld,
	claimFor,
	drain,
	keyOfCandidate,
	MAX_ATTEMPTS,
	OWNER_ALERT,
	onFailureOf,
} from "../../../support/claim_world.js";
import { at, CONTACT_ID, type Obj, SUBJECT_ID } from "./fixtures.js";

/*
 * Review round 3 (the last round), ruling 7 of 2026-11-21 (finding CLM-19 a): contract
 * C13 as amended. A sender answer whose `ok` is true is a delivery, whatever its id. When
 * the id is not text of 1 to PROVIDER_MESSAGE_ID_MAX_CHARS characters the row is marked
 * sent with a null id, the result is "sent" with a null id, and the owner is told once
 * (normal for a customer, keyed by the row; the alert's own urgent task); it is never
 * transmitted again. A throw or a malformed answer is still a failed attempt, retried
 * under the same idempotency key.
 *
 * Wrong implementations these cases kill:
 *   G1 the round-2 runner: an ok answer without an id recorded as sender_threw and
 *      re-sent (three deliveries in three attempts);
 *   G2 recorded sent with a placeholder id, or with the over-long id as given;
 *   G3 sent silently (no task), or the task raised for every ok answer;
 *   G4 the customer's task urgent, keyed per subject, or naming the subject; the alert's
 *      task not its on_failure task;
 *   G5 a throw or a malformed answer (ok not exactly true) taken as a delivery.
 */

const OPTIONS = { max_attempts: MAX_ATTEMPTS };
const TRIGGER = "missed_call";

async function runWith(
	triggerId: string,
	answer: () => unknown,
	change: (claim: ReturnType<typeof claimFor>) => void = () => undefined,
) {
	const claim = claimFor(triggerId);
	change(claim);
	const world = new ClaimWorld(claim);
	const sender = new AnsweringSender(world.journal, answer);
	const results: Awaited<ReturnType<typeof runClaim>>[] = [];
	const rounds = await drain(world, async (row) => {
		results.push(await runClaim(row, world.portsWith(sender), OPTIONS));
	});
	return { claim, world, sender, results, rounds };
}

describe("C13 (ruling 7, CLM-19 a): an ok answer is a delivery, whatever its id", () => {
	const NO_ID = [
		["no value", { ok: true }],
		["a null value", { ok: true, value: null }],
		["no id", { ok: true, value: {} }],
		["a null id", { ok: true, value: { provider_message_id: null } }],
		["an empty id", { ok: true, value: { provider_message_id: "" } }],
		["a number for an id", { ok: true, value: { provider_message_id: 42 } }],
		[
			"an id one character too long",
			{
				ok: true,
				value: {
					provider_message_id: "m".repeat(PROVIDER_MESSAGE_ID_MAX_CHARS + 1),
				},
			},
		],
	] as const;

	/* Kills G1, G2, G3 and G4 for a customer. */
	it.each(NO_ID)(
		"a customer's ok with %s is sent once, with a null id and one normal task",
		async (_, answer) => {
			const { world, sender, results, rounds } = await runWith(
				TRIGGER,
				() => answer,
			);
			expect(rounds).toBe(1);
			expect(sender.calls).toHaveLength(1);
			expect(results.map((r) => [r.status, r.provider_message_id])).toEqual([
				["sent", null],
			]);
			const row = world.queue.get("row-1");
			expect([row.state, row.provider_message_id]).toEqual(["sent", null]);
			expect(world.ownerTasks.raised).toEqual([
				{
					kind: "owner_task",
					urgency: "normal",
					reason: "sent_without_message_id",
					detail: null,
					dedupe_key: `claim:${TRIGGER}:row:row-1:sent_without_message_id`,
					trigger_id: TRIGGER,
					contact_id: CONTACT_ID,
					subject_id: null,
				},
			]);
		},
	);

	/* Kills G1 to G4 for the owner alert. */
	it.each(NO_ID)(
		"the owner alert's ok with %s is sent once, with its own urgent task",
		async (_, answer) => {
			const { claim, world, sender, results } = await runWith(
				OWNER_ALERT,
				() => answer,
			);
			expect(sender.calls).toHaveLength(1);
			expect(results.map((r) => r.status)).toEqual(["sent"]);
			expect(world.queue.get("row-1").state).toBe("sent");
			const send = results[0]?.effects.find((e) => e.kind === "send");
			const onFailure = (send as { on_failure: object } | undefined)
				?.on_failure;
			expect(onFailure).toEqual(onFailureOf(claim));
			expect(world.ownerTasks.raised).toEqual([
				{ ...onFailure, reason: "sent_without_message_id", detail: null },
			]);
			expect(world.ownerTasks.raised[0]).toMatchObject({
				urgency: "urgent",
				dedupe_key: `claim:owner_alert:subject:${SUBJECT_ID}`,
			});
		},
	);

	/* Kills K4 in the runner (ruling 10): a phone-shaped row or contact id is named nowhere. */
	it("a customer row whose row and contact ids are digits only is keyed by its key's id", async () => {
		const PHONE_ID = "12025550123";
		const { claim, world } = await runWith(
			TRIGGER,
			() => ({ ok: true, value: {} }),
			(c) => {
				c.row.id = PHONE_ID;
				c.row.contact_id = PHONE_ID;
				at(c.facts.candidate, "contact").id = PHONE_ID;
				at(c.facts.candidate, "subject").contact_id = PHONE_ID;
				for (const consent of c.facts.consents as Obj[])
					if ("contact_id" in consent) consent.contact_id = PHONE_ID;
				c.row.idempotency_key = keyOfCandidate(TRIGGER, c.facts.candidate);
				c.facts.history = [];
			},
		);
		expect(world.ownerTasks.raised).toEqual([
			expect.objectContaining({
				reason: "sent_without_message_id",
				dedupe_key: `claim:${TRIGGER}:key:${claim.row.idempotency_key.slice(4)}:sent_without_message_id`,
				contact_id: null,
			}),
		]);
		expect(JSON.stringify(world.ownerTasks.raised)).not.toContain(PHONE_ID);
	});

	/* Kills G2 and G3: a usable id is recorded as given, and nobody is told. */
	it.each([
		["one character", "m"],
		["the longest allowed", "m".repeat(PROVIDER_MESSAGE_ID_MAX_CHARS)],
	] as const)(
		"an ok with an id of %s is recorded with it, and no task",
		async (_, id) => {
			for (const trigger of [TRIGGER, OWNER_ALERT]) {
				const { world, results } = await runWith(trigger, () => ({
					ok: true,
					value: { provider_message_id: id },
				}));
				expect(results.map((r) => r.provider_message_id)).toEqual([id]);
				expect(world.queue.get("row-1").provider_message_id).toBe(id);
				expect(world.ownerTasks.raised).toEqual([]);
			}
		},
	);
});

describe("C13 (ruling 7): a throw or a malformed answer is a failed attempt, as before", () => {
	/* Kills G5. */
	const MALFORMED: ReadonlyArray<readonly [string, () => unknown]> = [
		["ok as text", () => ({ ok: "true", value: { provider_message_id: "m" } })],
		["ok as 1", () => ({ ok: 1, value: { provider_message_id: "m" } })],
		["an empty answer", () => ({})],
		["no answer", () => undefined],
		["a null answer", () => null],
		[
			"a throw",
			() => {
				throw new Error("the line dropped");
			},
		],
	];
	it.each(MALFORMED)(
		"%s is retried under the same key to the limit",
		async (_, answer) => {
			const { claim, world, sender, results } = await runWith(TRIGGER, answer);
			expect(sender.calls).toHaveLength(MAX_ATTEMPTS);
			expect(new Set(sender.calls.map((c) => c.idempotency_key))).toEqual(
				new Set([claim.row.idempotency_key]),
			);
			expect(results.slice(0, MAX_ATTEMPTS).map((r) => r.error_code)).toEqual(
				Array.from({ length: MAX_ATTEMPTS }, () => SENDER_THREW_CODE),
			);
			expect(world.queue.get("row-1").state).toBe("dead");
			expect(world.ownerTasks.raised.map((t) => t.reason)).toEqual([
				"dead_letter",
			]);
		},
	);
});
