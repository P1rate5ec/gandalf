import { planClaim } from "./claim.js";
import {
	type ClaimEffect,
	type ClaimFacts,
	type ClaimPorts,
	type ClaimQueueRow,
	type ClaimRunOptions,
	type ClaimRunResult,
	type ClaimSkipReason,
	type OwnerTaskEffect,
	SEND_ERROR_CODES,
	SENDER_THREW_CODE,
	type SendEffect,
} from "./claim_contract.js";
import { hashClaimPayload } from "./claim_payload_hash.js";

/*
 * One claimed queue row, carried out through ports (spec E-20, E-21, E-26, E-27). The
 * runner decides nothing: planClaim says what is to be done and this file does it.
 *
 *   - The facts are read fresh, once, and the instant comes from the clock port.
 *   - Owner tasks are raised first, before any other effect, wherever they stand in the
 *     list: the owner is told even if the sender or the queue then fails.
 *   - A send is transmitted only under the row's own key and only when ports.hasher
 *     (the same hasher the planner was handed) gives the effect's hash for its payload;
 *     what is transmitted is that payload read back from the text that was hashed.
 *   - The row is marked sent only after the sender has answered ok. A refusal or a throw
 *     of the sender is one more failed attempt under the sender's error code (or
 *     SENDER_THREW_CODE; never the thrown text) and never makes this reject.
 *
 * What does make it reject: a port other than the sender failing (the facts reader, the
 * queue, the owner-task port, the clock). The row then keeps its lease and is claimed
 * again when the lease expires; nothing is marked sent that was not, and a message
 * already transmitted goes again under the same key, which the sender must treat as the
 * same message.
 */

function result(
	status: ClaimRunResult["status"],
	effects: readonly ClaimEffect[],
	error_code: string | null = null,
	provider_message_id: string | null = null,
): ClaimRunResult {
	return { status, effects, error_code, provider_message_id };
}

async function skip(
	row: ClaimQueueRow,
	reason: ClaimSkipReason,
	done: readonly ClaimEffect[],
	ports: ClaimPorts,
): Promise<ClaimRunResult> {
	await ports.queue.markSkipped(row.id, reason);
	return result("skipped", [...done, { kind: "skip", reason }]);
}

/** The sender's answer as a code: null for ok with a message id, else the error code. */
type Transmitted =
	| { ok: true; provider_message_id: string }
	| { ok: false; code: string };

async function transmit(
	effect: SendEffect,
	payload: SendEffect["payload"],
	ports: ClaimPorts,
): Promise<Transmitted> {
	try {
		const answer = await ports.sender.transmit({
			payload,
			payload_hash: effect.payload_hash,
			idempotency_key: effect.idempotency_key,
		});
		if (answer.ok === true) {
			const id = answer.value.provider_message_id;
			if (typeof id === "string") return { ok: true, provider_message_id: id };
		} else if (answer.ok === false) {
			const code = SEND_ERROR_CODES.find((c) => c === answer.error.code);
			if (code !== undefined) return { ok: false, code };
		}
	} catch {
		/* The thrown text may hold an address or the message: it is never recorded. */
	}
	return { ok: false, code: SENDER_THREW_CODE };
}

async function send(
	row: ClaimQueueRow,
	effect: SendEffect,
	done: readonly ClaimEffect[],
	ports: ClaimPorts,
): Promise<ClaimRunResult> {
	if (effect.idempotency_key !== row.idempotency_key)
		return skip(row, "row_mismatch", done, ports);
	const checked = hashClaimPayload(effect.payload, ports.hasher);
	if (!checked.ok) return skip(row, checked.reason, done, ports);
	if (checked.payload_hash !== effect.payload_hash)
		return skip(row, "payload_hash_mismatch", done, ports);

	const sent = await transmit(effect, checked.payload, ports);
	if (sent.ok) {
		await ports.queue.markSent(row.id, {
			idempotency_key: effect.idempotency_key,
			provider_message_id: sent.provider_message_id,
			payload_hash: effect.payload_hash,
		});
		return result("sent", [...done, effect], null, sent.provider_message_id);
	}
	const carried: ClaimEffect[] = [...done, effect];
	if (effect.on_failure !== null) {
		/* The owner alert that did not go is the owner's urgent task, before anything else. */
		const task: OwnerTaskEffect = { ...effect.on_failure, detail: sent.code };
		await ports.owner_tasks.raise(task);
		carried.push(task);
	}
	await ports.queue.markFailed(row.id, sent.code);
	return result("failed", carried, sent.code);
}

/**
 * Carries out a plan's effects for the row: every owner task first, then the one
 * disposition. A list without exactly one disposition is carried out as a skip.
 */
export async function applyClaimEffects(
	row: ClaimQueueRow,
	effects: readonly ClaimEffect[],
	ports: ClaimPorts,
): Promise<ClaimRunResult> {
	const done: OwnerTaskEffect[] = [];
	const dispositions: Exclude<ClaimEffect, OwnerTaskEffect>[] = [];
	for (const effect of effects) {
		if (effect.kind === "owner_task") done.push(effect);
		else dispositions.push(effect);
	}
	for (const task of done) await ports.owner_tasks.raise(task);

	const [only] = dispositions;
	if (only === undefined || dispositions.length !== 1)
		return skip(row, "invalid_input", done, ports);
	switch (only.kind) {
		case "send":
			return send(row, only, done, ports);
		case "reschedule":
			await ports.queue.reschedule(row.id, only.not_before);
			return result("rescheduled", [...done, only]);
		case "await_approval":
			await ports.queue.awaitApproval(row.id, {
				idempotency_key: only.idempotency_key,
				payload_hash: only.payload_hash,
				payload_sha256: only.payload_sha256,
			});
			return result("awaiting_approval", [...done, only]);
		case "skip":
			await ports.queue.markSkipped(row.id, only.reason);
			return result("skipped", [...done, only]);
		case "dead":
			await ports.queue.markDead(row.id, only.reason);
			return result("dead", [...done, only]);
		default: {
			const unreachable: never = only;
			return unreachable;
		}
	}
}

/**
 * Reads the facts fresh, plans and applies. When the facts cannot be read nothing is
 * transmitted: a row at its retry limit is still closed as dead (that needs no facts);
 * otherwise the owner tasks of the refusal are raised (the owner alert's urgent task)
 * and the reader's error is thrown on, so the row keeps its lease and is tried again.
 */
export async function runClaim(
	row: ClaimQueueRow,
	ports: ClaimPorts,
	options: ClaimRunOptions,
): Promise<ClaimRunResult> {
	const now = ports.clock.now().toISOString();
	const retry = { max_attempts: options.max_attempts };
	const deps = { hash: ports.hasher };
	let facts: ClaimFacts;
	try {
		facts = await ports.facts.read(row);
	} catch (error) {
		const plan = planClaim({ now, row, facts: undefined, retry }, deps);
		if (plan.effects.some((effect) => effect.kind === "dead"))
			return applyClaimEffects(row, plan.effects, ports);
		for (const effect of plan.effects)
			if (effect.kind === "owner_task") await ports.owner_tasks.raise(effect);
		throw error;
	}
	const plan = planClaim({ now, row, facts, retry }, deps);
	return applyClaimEffects(row, plan.effects, ports);
}
