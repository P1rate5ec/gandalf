import {
	aboutOf,
	type ClaimShell,
	type Fresh,
	type Row,
	readFresh,
	readMessage,
	readRow,
	readShell,
	rowMismatch,
	unbound,
} from "./claim_candidate.js";
import {
	type ClaimPlan,
	type ClaimPlannerDeps,
	MAX_CLAIMS,
	STOP_CONFIRMATION_TRIGGER_ID,
} from "./claim_contract.js";
import {
	ABOUT_NOTHING,
	type About,
	dead,
	failed,
	heldUnattributed,
	ownerTask,
	refused,
	skipped,
} from "./claim_effects.js";
import {
	customerLists,
	type EngineLists,
	heldByLongText,
	ownerAlertLists,
	readBusiness,
	withNormalAddresses,
} from "./claim_facts.js";
import { hashClaimPayload } from "./claim_payload_hash.js";
import { lenientField, snapshot } from "./claim_read.js";
import { checkStopConfirmation } from "./claim_stop_confirmation.js";
import { type Decision, decide, SKIP_REASONS } from "./decide.js";
import { fieldOf, isRecord, positiveInteger } from "./read.js";

/*
 * The claim-time planner of the follow-up engine (spec E-21 to E-27; the rules C1 to C15
 * are stated in claim_contract.ts). Given one claimed queue row and everything read
 * fresh for it, it says what is to be done: exactly one disposition (send, reschedule,
 * await approval, skip, failed or dead) and the owner tasks that go with it. Pure and
 * total: no I/O, no clock, the input is not changed, and no input makes it throw.
 *
 * The order of the checks; the first that applies decides:
 *   1 the row and the retry limit are readable: id, trigger, key, contact, address,
 *     due_at an instant, attempts, claims a positive safe integer (row_invalid);
 *   2 the row is below its retry limit (C7: dead, retry_limit), then within its claim
 *     limit (C7: dead, claim_limit); neither needs the facts;
 *   3 the claim instant has a normal form; the facts are a readable record (else the
 *     fault facts_incomplete, C12); the candidate's core, channel, address and instants
 *     have a normal form (C1);
 *   4 the row is the fresh candidate's: contact, key, address, and for the STOP
 *     confirmation its one occurrence (C6, C11). Until the contact and the key have
 *     bound the candidate to the row, a refusal names no subject (C8, ruling 6). Then
 *     the candidate's message is plain data (invalid_input, naming the subject);
 *   5 the lists the trigger needs were read (C3, C4: the fault facts_incomplete);
 *   6 the engine's decide(), on the input built here (C2 to C5, C14), or for the STOP
 *     confirmation its own checks (C11, claim_stop_confirmation.ts);
 *   7 an over-long inbound text holds what the engine would let pass (C2); else a
 *     standing unattributed event holds a send, a deferral or a request for approval,
 *     with one owner task per event (C3 b);
 *   8 only then, for a send or a request for approval, the payload and its hash (C9; a
 *     hasher that fails is the fault hash_unavailable, C12).
 * A customer's skip for unusable data tells the owner (C15, claim_effects.ts).
 *
 * The parts, each in its own file: claim_candidate.ts (steps 1, 3, 4), claim_facts.ts
 * (5, 7 and the lists of 6) with claim_attribution.ts (C3) and claim_history.ts (C5,
 * C14), claim_stop_confirmation.ts (C11), claim_payload_hash.ts (8) and claim_effects.ts
 * (skips, faults, dead letters and owner tasks, C7, C8, C12, C15).
 */

interface Planning {
	readonly about: About;
	readonly row: Row;
	readonly fresh: Fresh;
	/** deps.hash as read: unknown until hashClaimPayload has checked it. */
	readonly hasher: unknown;
}

/**
 * C9: the parts of the payload exactly as it is to be transmitted (ruling S4's parts). A
 * business name that is blank goes as no name (null), never as its spaces (ruling 10).
 */
function payloadParts(fresh: Fresh, business: unknown): unknown {
	const name = fieldOf(business, "name");
	const version = fieldOf(fresh.message, "template_version");
	return {
		message: fresh.message,
		to: { address: fresh.address, channel: fresh.channel },
		sender: typeof name === "string" && name.trim() !== "" ? name : null,
		template_version: typeof version === "string" ? version : null,
	};
}

/** C2: the planner's hold replaces everything the engine decides after its own hold. */
function holdReplaces(decision: Decision): boolean {
	return (
		decision.outcome !== "skip" ||
		SKIP_REASONS.indexOf(decision.reason) >
			SKIP_REASONS.indexOf("opt_out_uncertain")
	);
}

/** C11: the one confirmation of a STOP; decide() is not asked. */
function planStopConfirmation(p: Planning): ClaimPlan {
	const { about, row, fresh } = p;
	const lists = customerLists(
		fresh.facts,
		fresh.contact_id,
		fresh.address,
		row.idempotency_key,
	);
	if (lists === undefined) return failed(about, "facts_incomplete", null);
	/* An event the planner could not copy is never judged raw (CLM-12). */
	if (lists.unreadable) return skipped(about, "invalid_input", null);
	const business = readBusiness(fresh.facts.business);
	const verdict = checkStopConfirmation({
		now: fresh.now,
		address: fresh.address,
		subject_id: fresh.subject_id,
		due_at: fresh.due_at,
		latest_at: fresh.latest_at,
		erased_at: fresh.erased_at,
		row_key: row.idempotency_key,
		events: lists.events,
		history: lists.own_history,
		message: fresh.message,
		business,
	});
	switch (verdict.kind) {
		case "skip":
			return skipped(about, verdict.reason, null);
		case "wait":
			return {
				effects: [
					{
						kind: "reschedule",
						not_before: verdict.not_before,
						reason: "not_due",
					},
				],
				decision: null,
			};
		case "send":
			break;
		default: {
			const unreachable: never = verdict;
			return unreachable;
		}
	}
	const hashed = hashClaimPayload(payloadParts(fresh, business), p.hasher);
	if (!hashed.ok) return refused(about, hashed.refusal, null);
	return {
		effects: [
			{
				kind: "send",
				payload: hashed.payload,
				payload_hash: hashed.payload_hash,
				idempotency_key: row.idempotency_key,
				approval_id: null,
				on_failure: null,
			},
		],
		decision: null,
	};
}

/** Steps 5 to 8 for a registry trigger: the engine decides, on the input built here. */
function planEngine(p: Planning): ClaimPlan {
	const { about, row, fresh } = p;
	const { facts } = fresh;
	const lists: EngineLists | undefined = about.owner_alert
		? ownerAlertLists(facts, row.idempotency_key)
		: customerLists(
				facts,
				fresh.contact_id,
				fresh.address,
				row.idempotency_key,
			);
	if (lists === undefined) return failed(about, "facts_incomplete", null);
	/* An event the planner could not copy is never judged raw (CLM-12). */
	if (lists.unreadable) return skipped(about, "invalid_input", null);
	const business = readBusiness(facts.business);
	const approval = snapshot(facts.approval);
	/* The owner alert is handed only what the engine reads for it (ruling A1). */
	const decision = decide({
		trigger_id: row.trigger_id,
		switches: facts.switches,
		candidate: fresh.candidate,
		events: lists.events,
		history: lists.history,
		business,
		now: fresh.now,
		...(about.owner_alert
			? {}
			: {
					settings: facts.settings,
					consents: withNormalAddresses(facts.consents),
					approval: approval ?? facts.approval,
				}),
	});

	if (
		!about.owner_alert &&
		holdReplaces(decision) &&
		heldByLongText(lists, fresh.now)
	)
		return skipped(about, "opt_out_uncertain", decision);
	/*
	 * C3 (b): decided without the unattributed events. A refusal stands as it is; a send, a
	 * deferral or a request for approval is held while one of them stands, nothing hashed.
	 */
	if (decision.outcome !== "skip" && lists.unattributed.length > 0)
		return heldUnattributed(about, lists.unattributed, decision);

	switch (decision.outcome) {
		case "skip":
			return skipped(about, decision.reason, decision);
		case "defer":
			return {
				effects: [
					{
						kind: "reschedule",
						not_before: decision.not_before,
						reason: decision.reason,
					},
				],
				decision,
			};
		case "needs_approval": {
			const hashed = hashClaimPayload(payloadParts(fresh, business), p.hasher);
			if (!hashed.ok) return refused(about, hashed.refusal, decision);
			return {
				effects: [
					{
						kind: "await_approval",
						idempotency_key: decision.idempotency_key,
						payload_hash: decision.payload_hash,
						payload_sha256: hashed.payload_hash,
					},
				],
				decision,
			};
		}
		case "send": {
			/* The engine's key is the row's (C6 checked it); anything else is not sent. */
			if (decision.idempotency_key !== row.idempotency_key)
				return skipped(about, "row_mismatch", decision);
			const hashed = hashClaimPayload(payloadParts(fresh, business), p.hasher);
			if (!hashed.ok) return refused(about, hashed.refusal, decision);
			/*
			 * The engine names an approval only where the trigger needs one per send (E-06:
			 * decide.ts sets audit.approval_id nowhere else). That approval must also record
			 * the hash of this very payload under this hasher, compared exactly.
			 */
			const approval_id = decision.audit.approval_id;
			if (
				approval_id !== null &&
				approval?.payload_sha256 !== hashed.payload_hash
			)
				return skipped(about, "payload_hash_mismatch", decision);
			return {
				effects: [
					{
						kind: "send",
						payload: hashed.payload,
						payload_hash: hashed.payload_hash,
						idempotency_key: row.idempotency_key,
						approval_id,
						/* The runner sets `detail` to the error code when it raises it. */
						on_failure: about.owner_alert
							? ownerTask(about, "owner_alert_failed", null)
							: null,
					},
				],
				decision,
			};
		}
		default: {
			const unreachable: never = decision;
			return unreachable;
		}
	}
}

/** Steps 1 to 4, then the trigger's own planning. */
function planRow(
	now: unknown,
	retry: unknown,
	shell: ClaimShell,
	about: About,
	hasher: unknown,
): ClaimPlan {
	/* C8 (ruling 6): until C6 binds the candidate to the row, its subject is not named. */
	const before = unbound(about);
	const row = readRow(shell.row);
	const maxAttempts = positiveInteger(snapshot(retry)?.max_attempts);
	if (row === undefined || maxAttempts === undefined)
		return skipped(before, "row_invalid", null);
	/* C7: read before the facts, so a row dies at its limits even when they cannot be read. */
	if (row.attempts >= maxAttempts) return dead(about, "retry_limit");
	if (row.claims > MAX_CLAIMS) return dead(about, "claim_limit");

	const fresh = readFresh(now, shell);
	if (!fresh.ok) return refused(before, fresh.refusal, null);
	const mismatch = rowMismatch(row, fresh.value);
	/* address_changed comes after the key has bound the subject: it names it (ruling 6). */
	if (mismatch === "row_mismatch") return skipped(before, mismatch, null);
	if (mismatch !== null) return skipped(about, mismatch, null);
	const bound = readMessage(fresh.value);
	if (!bound.ok) return refused(about, bound.refusal, null);

	const planning: Planning = { about, row, fresh: bound.value, hasher };
	return row.trigger_id === STOP_CONFIRMATION_TRIGGER_ID
		? planStopConfirmation(planning)
		: planEngine(planning);
}

/**
 * The plan for one claimed row. `input` is untrusted (a ClaimInput read as `unknown`):
 * each of its parts is read once, into copies. `deps` is the trusted hasher, kept apart
 * from it. Never throws.
 */
export function planClaim(input: unknown, deps: ClaimPlannerDeps): ClaimPlan {
	let about = ABOUT_NOTHING;
	try {
		if (!isRecord(input)) return skipped(about, "row_invalid", null);
		const shell = readShell(
			lenientField(input, "row"),
			lenientField(input, "facts"),
		);
		about = aboutOf(shell);
		return planRow(
			lenientField(input, "now"),
			lenientField(input, "retry"),
			shell,
			about,
			isRecord(deps) ? lenientField(deps, "hash") : undefined,
		);
	} catch {
		/*
		 * Nothing above is expected to throw; should anything, nothing is sent, and the
		 * refusal names no subject it may not have bound (C8, ruling 6).
		 */
		return skipped(unbound(about), "invalid_input", null);
	}
}
