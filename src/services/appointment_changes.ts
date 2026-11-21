import { and, eq, isNull } from "drizzle-orm";
import { contacts } from "../db/schema.js";
import { recordAudit } from "./audit.js";
import { callerIdOrNull } from "./caller_id.js";
import { inTransaction, lockCall, type ServiceDeps, type Tx } from "./deps.js";
import { upsertTaskForCall } from "./intake.js";

/*
 * The one thing a call may do about existing appointments.
 *
 * Wave 3 task 3a (K-01, K-08; supersedes R-08 and T-05 for a call): on a call, a request to
 * cancel, move or list appointments is `recordChangeRequest`: an owner task and one audit row.
 * It reads no appointment and gives the call nothing. The listing read and the ownership read
 * the tools used are deleted with their only callers.
 *
 * The KEPT change services (a direct move or cancel of an appointment, and their caller-ID
 * ownership read) live in `appointment_changes_kept.ts` (review T3-9): the import-boundary rule
 * `public-no-kept-change-services` refuses any chain of imports from a public root to it.
 */

/** The fixed title of each change request's owner task: one task per call and kind of request. */
const CHANGE_REQUEST_TITLES = {
	cancel: "Caller asked to cancel an appointment",
	reschedule: "Caller asked to reschedule an appointment",
	list: "Caller asked about their appointments",
} as const;

export type ChangeRequest = keyof typeof CHANGE_REQUEST_TITLES;

const CHANGE_REQUEST_TAIL =
	"Nothing was changed or disclosed on the call. What the caller asked for is in the call's transcript.";

/**
 * The first sentence of a change request's task body: what the call's stored caller ID matches
 * by the line rule of `resolveCallContact` (a live contact whose own line it is,
 * `phone_ownership = 'caller_id'`), never a number a contact merely stated. It names the match
 * for the owner only and grants nothing: no verified mark is read, and nothing of it reaches the
 * call. One statement whatever is on record, so the work done is the same (T4-1).
 */
async function callerIdSentence(
	tx: Tx,
	from_e164: string | null,
): Promise<string> {
	const callerId = callerIdOrNull(from_e164);
	if (callerId === null) return "No caller ID.";
	const [line] = await tx
		.select({ id: contacts.id })
		.from(contacts)
		.where(
			and(
				eq(contacts.phoneE164, callerId),
				eq(contacts.phoneOwnership, "caller_id"),
				isNull(contacts.deletedAt),
			),
		)
		.limit(1);
	return line === undefined
		? "Caller ID matches no contact."
		: `Caller ID matches contact ${line.id}.`;
}

/**
 * K-01: a tier-3 request on a call (cancel, reschedule, list) becomes one open owner task of
 * kind `appointment_change_notice` with the request's fixed title (`match: "open_kind_and_title"`:
 * a repeat of the same request on the call updates its open task, and opens a new one once the
 * owner closed it: review T3-6), and one `appointment_change_requested`
 * audit row `{ change }` per request. No appointment is read, changed or named. The task is filed
 * under the call's own linked contact or none (`upsertTaskForCall`), never under the caller-ID
 * match (ruling 10). One transaction, under the call's row lock.
 */
export async function recordChangeRequest(
	deps: ServiceDeps,
	input: { call_id: string; change: ChangeRequest },
): Promise<{ task_id: string }> {
	const title = CHANGE_REQUEST_TITLES[input.change];
	return inTransaction(deps, async (tx, txDeps) => {
		const call = await lockCall(tx, input.call_id);
		const first = await callerIdSentence(tx, call.from_e164);
		const { task_id } = await upsertTaskForCall(txDeps, input.call_id, {
			kind: "appointment_change_notice",
			title,
			body: `${first} ${CHANGE_REQUEST_TAIL} Call: ${input.call_id}.`,
			// T3-6: a repeat after the owner closed the task opens a new one.
			match: "open_kind_and_title",
		});
		await recordAudit(tx, {
			actor_type: "receptionist",
			action: "appointment_change_requested",
			entity_type: "task",
			entity_id: task_id,
			call_id: input.call_id,
			data: { change: input.change },
			at: txDeps.clock.now(),
		});
		return { task_id };
	});
}
