import {
	aboutOf,
	type ClaimShell,
	type Fresh,
	type Row,
	readFresh,
	readRow,
	readShell,
	rowMismatch,
} from "./claim_candidate.js";
import {
	type ClaimPlan,
	type ClaimPlannerDeps,
	STOP_CONFIRMATION_TRIGGER_ID,
} from "./claim_contract.js";
import {
	ABOUT_NOTHING,
	type About,
	dead,
	ownerTask,
	skipped,
} from "./claim_effects.js";
import {
	customerLists,
	type EngineLists,
	heldByLongText,
	lenientField,
	ownerAlertLists,
	readBusiness,
	snapshot,
	withNormalAddresses,
} from "./claim_facts.js";
import { hashClaimPayload } from "./claim_payload_hash.js";
import { checkStopConfirmation } from "./claim_stop_confirmation.js";
import { type Decision, decide, SKIP_REASONS } from "./decide.js";
import { fieldOf, isRecord, positiveInteger } from "./read.js";

/*
 * The claim-time planner of the follow-up engine (spec E-21 to E-27; the rules C1 to C11
 * are stated in claim_contract.ts). Given one claimed queue row and everything read
 * fresh for it, it says what is to be done: exactly one disposition (send, reschedule,
 * await approval, skip or dead) and the owner tasks that go with it. Pure and total: no
 * I/O, no clock, the input is not changed, and no input makes it throw.
 *
 * The order of the checks; the first that applies decides:
 *   1 the row and the retry limit are readable (row_invalid);
 *   2 the row is below its retry limit (C7: dead, retry_limit);
 *   3 the claim instant, the candidate's core, channel, address and instants have a
 *     normal form (C1), and the candidate's message is plain data;
 *   4 the row is the fresh candidate's: contact, key, address (C6);
 *   5 the lists the trigger needs were read (C3, C4: facts_incomplete);
 *   6 the engine's decide(), on the input built here (C2 to C5), or for the STOP
 *     confirmation its own checks (C11, claim_stop_confirmation.ts);
 *   7 an over-long inbound text holds what the engine would let pass (C2);
 *   8 only then, for a send or a request for approval, the payload and its hash (C9).
 *
 * The parts, each in its own file: claim_candidate.ts (steps 1, 3, 4), claim_facts.ts
 * (5, 7 and the lists of 6), claim_stop_confirmation.ts (C11), claim_payload_hash.ts
 * (8) and claim_effects.ts (skips, dead letters and owner tasks, C7 and C8).
 */

interface Planning {
	readonly about: About;
	readonly row: Row;
	readonly fresh: Fresh;
	/** deps.hash as read: unknown until hashClaimPayload has checked it. */
	readonly hasher: unknown;
}

/** C9: the parts of the payload exactly as it is to be transmitted (ruling S4's parts). */
function payloadParts(fresh: Fresh, business: unknown): unknown {
	const name = fieldOf(business, "name");
	const version = fieldOf(fresh.message, "template_version");
	return {
		message: fresh.message,
		to: { address: fresh.address, channel: fresh.channel },
		sender: typeof name === "string" ? name : null,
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
	if (lists === undefined) return skipped(about, "facts_incomplete", null);
	const business = readBusiness(fresh.facts.business);
	const verdict = checkStopConfirmation({
		now: fresh.now,
		address: fresh.address,
		subject_id: fresh.subject_id,
		erased_at: fresh.erased_at,
		row_key: row.idempotency_key,
		events: lists.events,
		history: lists.history,
		message: fresh.message,
		business,
	});
	if (!verdict.ok) return skipped(about, verdict.reason, null);
	const hashed = hashClaimPayload(payloadParts(fresh, business), p.hasher);
	if (!hashed.ok) return skipped(about, hashed.reason, null);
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
	if (lists === undefined) return skipped(about, "facts_incomplete", null);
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
			if (!hashed.ok) return skipped(about, hashed.reason, decision);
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
			if (!hashed.ok) return skipped(about, hashed.reason, decision);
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
	const row = readRow(shell.row);
	const maxAttempts = positiveInteger(snapshot(retry)?.max_attempts);
	if (row === undefined || maxAttempts === undefined)
		return skipped(about, "row_invalid", null);
	if (row.attempts >= maxAttempts) return dead(about, "retry_limit");

	const fresh = readFresh(now, shell);
	if (!fresh.ok) return skipped(about, fresh.reason, null);
	const mismatch = rowMismatch(row, fresh.value);
	if (mismatch !== null) return skipped(about, mismatch, null);

	const planning: Planning = { about, row, fresh: fresh.value, hasher };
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
		/* Nothing above is expected to throw; should anything, nothing is sent. */
		return skipped(about, "invalid_input", null);
	}
}
