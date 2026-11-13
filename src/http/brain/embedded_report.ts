import type { CallSession } from "../../receptionist/types.js";
import { recordAudit } from "../../services/audit.js";
import type { ServiceDeps } from "../../services/deps.js";

/** Why a report carried inside an input was dropped (the SpokenResult codes, plus a throw). */
export type DroppedReportCode =
	| "unknown_turn"
	| "not_a_prefix"
	| "not_shorter"
	| "error";

export interface SpokenReport {
	turn_id: string;
	text: string;
	was_interrupted: boolean;
}

/**
 * R2-W2-C1 part 2: the previous turn's report carried inside the next input, applied with the
 * /spoken rules before the input begins. The caller holds the call's turn lock, so this calls
 * the session's unlocked report body directly; going through LiveCalls.noteSpoken or the
 * report lock would wait behind that same lock and deadlock.
 *
 * A report that is refused or throws never blocks the input (R3-W2-C2, ruling G): it is
 * dropped, audited `spoken_report_refused` with its code only (best effort), and its code is
 * returned for the stream's first line. Nothing it carried is applied or marked heard. A
 * database outage never reaches here: applySpokenReport turns it into spool mode itself, and
 * the input then spools as before.
 *
 * Returns the code of a dropped report, or undefined when the report was applied.
 */
export async function applyEmbeddedReport(
	services: ServiceDeps,
	session: CallSession,
	report: SpokenReport,
): Promise<DroppedReportCode | undefined> {
	let code: DroppedReportCode;
	try {
		const result = await session.applySpokenReport(report.turn_id, {
			text: report.text,
			was_interrupted: report.was_interrupted,
		});
		if (result.ok) return undefined;
		code = result.code;
	} catch {
		code = "error";
	}
	// No call row yet (a call spooled from its start): nothing to attach an audit to.
	if (session.callId !== "") {
		try {
			await recordAudit(services.db, {
				actor_type: "system",
				action: "spoken_report_refused",
				call_id: session.callId,
				data: { code },
				at: services.clock.now(),
			});
		} catch {
			// best effort: a failed audit never costs the caller the input
		}
	}
	return code;
}
