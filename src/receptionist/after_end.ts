import {
	afterScreen,
	carriesWords,
	firstEmergency,
	noteCallerInput,
	persistCallerInput,
	recordEmergency,
} from "./caller_input.js";
import {
	DependencyUnavailableError,
	isDatabaseUnavailable,
} from "./dependency_error.js";
import { enterSpoolModeQuietly, SPOOL_REASON } from "./fallback_flow.js";
import { respoolIfWritten } from "./finalize.js";
import type { SessionCore } from "./session_core.js";
import type { CallerInput } from "./types.js";

/**
 * Task 13c (R13B-9, OP-8): caller input that arrives after the transport ended the call (end()
 * was called; it may still be running). The caller is gone, so nothing is said, but the words
 * are kept like any input: card-redacted (in the turn and across turns), screened for an
 * emergency, and then
 * - with the database in use: stored, and a first emergency raises the urgent task, the urgent
 *   mark and its audit (an outage here switches to spool mode quietly);
 * - in spool mode: the record is written again with the words (and `urgent` on a hit).
 */
export async function keepInputAfterEnd(
	core: SessionCore,
	input: CallerInput,
): Promise<void> {
	if (!carriesWords(input)) return;
	const noted = noteCallerInput(core, input);
	const matched = firstEmergency(core, input, noted);
	// The emergency path ran (once per call), without a script for a caller who is gone.
	if (matched !== undefined) {
		core.emergencyDelivered = true;
		core.isUrgent = true;
	}
	if (core.mode !== "spool" && core.callId !== "") {
		try {
			await afterScreen(core, matched, async () => {
				await persistCallerInput(core, input, noted);
				if (matched !== undefined) await recordEmergency(core, matched);
			});
		} catch (error) {
			if (!isDatabaseUnavailable(error)) throw error;
			enterSpoolModeQuietly(core, error);
		}
	} else if (core.mode !== "spool")
		// No call row was ever written: the call ended spooled (end() wrote the record).
		enterSpoolModeQuietly(
			core,
			new DependencyUnavailableError("the call has no stored row"),
		);
	if (core.mode === "spool") await respoolIfWritten(core, SPOOL_REASON);
}
