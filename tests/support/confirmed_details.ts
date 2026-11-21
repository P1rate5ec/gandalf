// Wave 3 task 4 ("confirmed on this call", K-08): test setup that makes a caller's details
// confirmed ON A CALL the way a call does, instead of a direct `saveConfirmedCallerDetails` or
// seeded verified marks (neither of which lets a call act any more).
//
// It uses only what exists before task 4 (propose, the spoken report, a caller turn, the
// single-transaction commit `confirmAndRun`, the confirmed write), so a setup rewritten to it is
// green before and after the task. It does not use the read under test.
import { eq } from "drizzle-orm";
import { calls } from "../../src/db/schema.js";
import { confirmAndRun } from "../../src/services/action_commit.js";
import { appendTurn } from "../../src/services/calls.js";
import {
	type CallerDetailsInput,
	saveConfirmedCallerDetails,
} from "../../src/services/contacts.js";
import type { ServiceDeps } from "../../src/services/deps.js";
import {
	noteReadBackSpoken,
	propose,
} from "../../src/services/pending_actions.js";

const TOOL = "save_caller_details";
/** A fixed read-back with no personal data; the content of the read-back is not under test here. */
const READ_BACK = "I have the details you gave me.";

/**
 * Proposes a `save_caller_details` action for the call with `details` as its payload (already
 * normalized, as the tool stores them), reports its read-back as heard, stores the caller's
 * agreeing turn and commits through `confirmAndRun`, whose run is the confirmed write. After it
 * the call holds one more action with status `confirmed` and the call is linked to its contact.
 *
 * Side effects a setup must know: every still-proposed action of the call is superseded (a call
 * holds one pending action), and one caller turn is appended. Throws when the commit is refused
 * or does not end `ok`, so a broken setup fails loudly.
 */
export async function confirmDetailsOnCall(
	deps: ServiceDeps,
	call_id: string,
	details: CallerDetailsInput,
): Promise<void> {
	const payload = Object.fromEntries(
		Object.entries(details).filter(([, value]) => value !== undefined),
	);
	const { action_id } = await propose(deps, {
		call_id,
		tool_name: TOOL,
		payload,
		read_back: READ_BACK,
	});
	const heard = await noteReadBackSpoken(deps, {
		call_id,
		turn_row_id: null,
		spoken_text: READ_BACK,
	});
	if (!heard.includes(action_id))
		throw new Error("confirmDetailsOnCall: the read-back was not marked heard");
	await appendTurn(deps, call_id, {
		role: "caller",
		kind: "speech",
		text: "yes, that's right",
	});
	const outcome = await confirmAndRun<{ status: string; code?: string }>(
		deps,
		{ call_id, action_id, source: "reply_check" },
		async (action, txDeps) => {
			await saveConfirmedCallerDetails(
				txDeps,
				call_id,
				action.payload as CallerDetailsInput,
			);
			return { status: "ok" };
		},
		(error) => ({
			status: "error",
			code: error instanceof Error ? error.constructor.name : "thrown",
		}),
	);
	if (!outcome.ok)
		throw new Error(`confirmDetailsOnCall: refused (${outcome.error.code})`);
	if (outcome.value.value.status !== "ok")
		throw new Error(
			`confirmDetailsOnCall: the save failed (${outcome.value.value.code ?? "no code"})`,
		);
}

/** The contact the call is linked to (`calls.contact_id`); throws when the call has none. */
export async function contactIdOfCall(
	deps: ServiceDeps,
	call_id: string,
): Promise<string> {
	const [row] = await deps.db
		.select({ contactId: calls.contactId })
		.from(calls)
		.where(eq(calls.id, call_id));
	if (row === undefined || row.contactId === null)
		throw new Error(`contactIdOfCall: call ${call_id} has no contact`);
	return row.contactId;
}
