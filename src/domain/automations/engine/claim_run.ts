import { planClaim } from "./claim.js";
import { aboutOf, readShell } from "./claim_candidate.js";
import {
	type ClaimEffect,
	type ClaimFacts,
	type ClaimPorts,
	type ClaimQueueRow,
	type ClaimRunOptions,
	type ClaimRunResult,
	type FailedEffect,
	type OwnerTaskEffect,
	PROVIDER_MESSAGE_ID_MAX_CHARS,
	SEND_ERROR_CODES,
	SENDER_THREW_CODE,
	type SendEffect,
	type SkipEffect,
} from "./claim_contract.js";
import { type Refusal, sentWithoutIdTask } from "./claim_effects.js";
import { hashClaimPayload } from "./claim_payload_hash.js";

/*
 * One claimed queue row, carried out through ports (spec E-20, E-21, E-26, E-27). The
 * runner decides nothing: planClaim says what is to be done and this file does it.
 *
 *   - The facts are read fresh, once, and the instant comes from the clock port. A facts
 *     reader that rejects is planned as facts that are absent: the fault facts_incomplete
 *     (C12), carried out by markFailed (or, at a limit, the dead letter); the reader's
 *     error is dropped, never recorded.
 *   - Owner tasks are raised first, before any other effect, wherever they stand in the
 *     list: the owner is told even if the sender or the queue then fails.
 *   - A fault (`failed`) is one more failed attempt: markFailed with its fault code.
 *   - A send is checked once more (C13), in this order: the key is the row's (else the
 *     skip row_mismatch); the payload is of the contract's shape (else the skip
 *     invalid_input, the hasher not asked); ports.hasher (the same hasher the planner
 *     was handed) answers a well-formed hash (else the fault hash_unavailable); it is the
 *     effect's hash (else the skip payload_hash_mismatch). For the owner alert (a send
 *     with on_failure) every one of these refusals raises its urgent task before the row
 *     is written. What is transmitted is the payload read back from the text hashed, and
 *     always under the row's own key.
 *   - The row is marked sent only after the sender has answered ok (`ok` exactly true).
 *     That is a delivery whatever its message id: an id that is not text of 1 to
 *     PROVIDER_MESSAGE_ID_MAX_CHARS characters is recorded as null, and the owner is told
 *     once, before the row is written (C13, ruling 7: never transmitted again). A
 *     refusal, a throw or any other answer of the sender is one more failed attempt under
 *     the sender's error code (one of SEND_ERROR_CODES, else SENDER_THREW_CODE; never the
 *     thrown text, never a code the sender made up) and never makes this reject.
 *
 * What does make it reject: the queue, the owner-task port or the clock failing. The
 * row then keeps its lease and is claimed again when the lease expires (at most
 * MAX_CLAIMS times, C7); nothing is marked sent that was not, and a message already
 * transmitted goes again under the same key, which the sender must treat as the same
 * message.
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
	effect: SkipEffect,
	done: readonly ClaimEffect[],
	ports: ClaimPorts,
): Promise<ClaimRunResult> {
	await ports.queue.markSkipped(row.id, effect.reason);
	return result("skipped", [...done, effect]);
}

async function fail(
	row: ClaimQueueRow,
	effect: FailedEffect,
	done: readonly ClaimEffect[],
	ports: ClaimPorts,
): Promise<ClaimRunResult> {
	await ports.queue.markFailed(row.id, effect.fault);
	return result("failed", [...done, effect], effect.fault);
}

/** A refusal carried out: a skip closes the row, a fault is one more failed attempt. */
function carryOut(
	row: ClaimQueueRow,
	refusal: Refusal,
	done: readonly ClaimEffect[],
	ports: ClaimPorts,
): Promise<ClaimRunResult> {
	switch (refusal.kind) {
		case "skip":
			return skip(row, refusal, done, ports);
		case "failed":
			return fail(row, refusal, done, ports);
		default: {
			const unreachable: never = refusal;
			return unreachable;
		}
	}
}

/**
 * C13: the runner's own refusal of a send. For the owner alert the urgent task is raised
 * first, before the row is written: owner_alert_skipped for a skip, owner_alert_failed
 * for the fault, `detail` the code.
 */
async function refuseSend(
	row: ClaimQueueRow,
	effect: SendEffect,
	refusal: Refusal,
	done: readonly ClaimEffect[],
	ports: ClaimPorts,
): Promise<ClaimRunResult> {
	const carried: ClaimEffect[] = [...done];
	if (effect.on_failure !== null) {
		const task: OwnerTaskEffect =
			refusal.kind === "skip"
				? {
						...effect.on_failure,
						reason: "owner_alert_skipped",
						detail: refusal.reason,
					}
				: {
						...effect.on_failure,
						reason: "owner_alert_failed",
						detail: refusal.fault,
					};
		await ports.owner_tasks.raise(task);
		carried.push(task);
	}
	return carryOut(row, refusal, carried, ports);
}

/** The sender's answer: a delivery with its message id (null when unusable), else the error code. */
type Transmitted =
	| { ok: true; provider_message_id: string | null }
	| { ok: false; code: string };

/** A property of the sender's answer, read once; undefined when it cannot be read. */
function answerField(value: unknown, key: string): unknown {
	if (typeof value !== "object" || value === null) return undefined;
	try {
		return (value as Record<string, unknown>)[key];
	} catch {
		return undefined;
	}
}

/** C13 (ruling 7): text of 1 to PROVIDER_MESSAGE_ID_MAX_CHARS characters, else null. */
function messageIdOf(value: unknown): string | null {
	const id = answerField(value, "provider_message_id");
	return typeof id === "string" &&
		id.length >= 1 &&
		id.length <= PROVIDER_MESSAGE_ID_MAX_CHARS
		? id
		: null;
}

/** The sender's answer as read: each of its parts once, nothing of its text kept. */
function answerOf(answer: unknown): Transmitted {
	const ok = answerField(answer, "ok");
	if (ok === true)
		return {
			ok: true,
			provider_message_id: messageIdOf(answerField(answer, "value")),
		};
	if (ok === false) {
		const given = answerField(answerField(answer, "error"), "code");
		const code = SEND_ERROR_CODES.find((c) => c === given);
		if (code !== undefined) return { ok: false, code };
	}
	return { ok: false, code: SENDER_THREW_CODE };
}

async function transmit(
	row: ClaimQueueRow,
	effect: SendEffect,
	payload: SendEffect["payload"],
	ports: ClaimPorts,
): Promise<Transmitted> {
	let answer: unknown;
	try {
		/* The row's own key on every transmission (send() checked the effect carries it). */
		answer = await ports.sender.transmit({
			payload,
			payload_hash: effect.payload_hash,
			idempotency_key: row.idempotency_key,
		});
	} catch {
		/* The thrown text may hold an address or the message: it is never recorded. */
		return { ok: false, code: SENDER_THREW_CODE };
	}
	return answerOf(answer);
}

/**
 * C13 (ruling 7): the one task for a delivery without a usable message id. The owner
 * alert's is its on_failure task (urgent, the emergency's key); a customer's is normal,
 * keyed by the row, naming its trigger and contact and no subject.
 */
function sentWithoutIdTaskOf(
	row: ClaimQueueRow,
	effect: SendEffect,
): OwnerTaskEffect {
	if (effect.on_failure !== null)
		return {
			...effect.on_failure,
			reason: "sent_without_message_id",
			detail: null,
		};
	return sentWithoutIdTask(aboutOf(readShell(row, undefined)));
}

async function send(
	row: ClaimQueueRow,
	effect: SendEffect,
	done: readonly ClaimEffect[],
	ports: ClaimPorts,
): Promise<ClaimRunResult> {
	if (effect.idempotency_key !== row.idempotency_key)
		return refuseSend(
			row,
			effect,
			{ kind: "skip", reason: "row_mismatch" },
			done,
			ports,
		);
	const checked = hashClaimPayload(effect.payload, ports.hasher);
	if (!checked.ok) return refuseSend(row, effect, checked.refusal, done, ports);
	if (checked.payload_hash !== effect.payload_hash)
		return refuseSend(
			row,
			effect,
			{ kind: "skip", reason: "payload_hash_mismatch" },
			done,
			ports,
		);

	const sent = await transmit(row, effect, checked.payload, ports);
	if (sent.ok) {
		const carried: ClaimEffect[] = [...done, effect];
		if (sent.provider_message_id === null) {
			/* Delivered, so never transmitted again; the owner is told before the row is written. */
			const task = sentWithoutIdTaskOf(row, effect);
			await ports.owner_tasks.raise(task);
			carried.push(task);
		}
		await ports.queue.markSent(row.id, {
			idempotency_key: effect.idempotency_key,
			provider_message_id: sent.provider_message_id,
			payload_hash: effect.payload_hash,
		});
		return result("sent", carried, null, sent.provider_message_id);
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
 * disposition. A list without exactly one disposition is carried out as the skip
 * invalid_input, nothing transmitted. Only runClaim is meant to call it: it trusts the
 * plan's decisions (an approval, a tier) and re-checks only what C13 names.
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
		return skip(row, { kind: "skip", reason: "invalid_input" }, done, ports);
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
			return skip(row, only, done, ports);
		case "failed":
			return fail(row, only, done, ports);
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
 * Reads the facts fresh, plans and applies. When the facts reader rejects, the claim is
 * planned with `facts: undefined` (C12): nothing is transmitted, a row at a limit is
 * still closed as dead (that needs no facts), and otherwise the fault facts_incomplete
 * is one more failed attempt, the owner alert's urgent task raised before it.
 */
export async function runClaim(
	row: ClaimQueueRow,
	ports: ClaimPorts,
	options: ClaimRunOptions,
): Promise<ClaimRunResult> {
	const now = ports.clock.now().toISOString();
	const retry = { max_attempts: options.max_attempts };
	const deps = { hash: ports.hasher };
	let facts: ClaimFacts | undefined;
	try {
		facts = await ports.facts.read(row);
	} catch {
		/* The reader's error may name what it read: it is never recorded or thrown on. */
		facts = undefined;
	}
	const plan = planClaim({ now, row, facts, retry }, deps);
	return applyClaimEffects(row, plan.effects, ports);
}
