import { maskDigitRuns, redactCardNumbers } from "../domain/safety/index.js";
import { recordAudit } from "../services/audit.js";
import { markTurnSpoken } from "../services/calls.js";
import { inTransaction, lockCall } from "../services/deps.js";
import {
	latestHeard,
	noteReadBackSpoken,
	withdrawReadBackSpoken,
} from "../services/pending_actions.js";
import { isDatabaseUnavailable } from "./dependency_error.js";
import { SPOOL_REASON } from "./fallback_flow.js";
import { respoolIfWritten } from "./finalize.js";
import type { SessionCore } from "./session_core.js";
import { coveredText, matchWordPrefix } from "./spoken_prefix.js";
import type { SpokenResult } from "./types.js";

/** What the report's writes decided; applied to memory only after they succeeded. */
interface ReportWrites {
	marked: string[];
	withdrawn: string[];
	/** The action the report made awaited, with its tool; undefined when none. */
	awaited: { action_id: string; tool_name: string } | undefined;
}

/**
 * K-07: a report is accepted only when it is a word-prefix of the turn's emitted text, and
 * never covers more words than the turn's last accepted report (an equal one is a no-op).
 * The stored text is the covered EMITTED words, never the reported ones.
 *
 * Task 9: a report for the turn that ended on a prompt, covering at least the prompt's
 * read-back content (only the wrapper may be cut), makes that action awaited
 * (`reply_awaited`); a shorter later report clears the wait (`reply_wait_cleared`) and
 * withdraws the hearings that turn's reports made (`read_back_spoken_withdrawn`).
 *
 * The report is applied whole or not at all (ruling K, addition E): the turn's rewrite, the
 * marking, the withdrawal and the wait's audits are one transaction, and the in-memory
 * history, transcript, reportedWords, markedByTurn and wait change only after it committed,
 * so a report that threw can be sent again. A database outage keeps the earlier behaviour:
 * the report is applied in memory and the next turn spools; then no wait is set (nothing was
 * verified as heard), but a wait the report would clear is cleared.
 */
export async function applySpokenReport(
	core: SessionCore,
	turnId: string,
	spoken: { text: string; was_interrupted: boolean },
): Promise<SpokenResult> {
	const emitted = core.emittedTurns.get(turnId);
	if (emitted === undefined) return { ok: false, code: "unknown_turn" };
	const match = matchWordPrefix(spoken.text, emitted, spoken.was_interrupted);
	if (match === undefined) return { ok: false, code: "not_a_prefix" };
	const last = core.reportedWords.get(turnId);
	if (last !== undefined && match.covered > last)
		return { ok: false, code: "not_shorter" };
	if (last === match.covered) return { ok: true };
	const covered = redactCardNumbers(coveredText(emitted, match.covered)).text;
	// Task 13c round 2 (OR-2): a turn masked for a split card stays masked in every rewrite.
	const text = core.maskedTurns.has(turnId)
		? maskDigitRuns(covered).text
		: covered;
	const prompt =
		core.promptTurn?.turn_id === turnId ? core.promptTurn : undefined;
	const reachesEnd =
		prompt !== undefined && match.covered >= prompt.content_end;
	// Task 15 (EC-6): a wait an earlier report failed to clear in storage is cleared in memory
	// already; its audit is still owed, so a retry of that report writes it once.
	const owed = core.owedWaitClear;
	const clearsWait =
		prompt !== undefined &&
		!reachesEnd &&
		(core.awaitingReplyFor === prompt.action_id ||
			owed?.action_id === prompt.action_id);
	const clearTool =
		core.awaitingReplyFor === prompt?.action_id
			? core.awaitedToolName
			: owed?.tool_name;
	let writes: ReportWrites = {
		marked: [],
		withdrawn: [],
		awaited: undefined,
	};
	const rowId = core.turnRows.get(turnId);
	if (rowId !== undefined && core.mode !== "spool") {
		try {
			writes = await writeReport(core, {
				turnId,
				rowId,
				text,
				was_interrupted: spoken.was_interrupted,
				awaitAction:
					reachesEnd && core.awaitingReplyFor !== prompt.action_id
						? prompt.action_id
						: undefined,
				clearAction: clearsWait ? prompt.action_id : undefined,
				clearTool,
			});
		} catch (error) {
			if (!isDatabaseUnavailable(error)) {
				// EC-6 (W2-3): the caller did not hear the read-back to its end, whatever storage
				// did: the wait ends now, so a following "yes" is never taken as agreement.
				if (clearsWait) {
					core.owedWaitClear = {
						action_id: prompt.action_id,
						tool_name: clearTool,
					};
					core.awaitingReplyFor = undefined;
					core.awaitedToolName = undefined;
				}
				throw error;
			}
			core.pendingSpool = true;
		}
	}
	if (clearsWait) core.owedWaitClear = undefined;
	const entry = core.transcript.find((e) => e.turn_id === turnId);
	if (entry !== undefined) entry.text = text;
	core.history.rewriteTurn(turnId, text, spoken.was_interrupted);
	core.reportedWords.set(turnId, match.covered);
	const kept = (core.markedByTurn.get(turnId) ?? []).filter(
		(id) => !writes.withdrawn.includes(id),
	);
	core.markedByTurn.set(turnId, [...kept, ...writes.marked]);
	if (core.ended && core.mode === "spool")
		await respoolIfWritten(core, SPOOL_REASON);
	if (clearsWait) {
		core.awaitingReplyFor = undefined;
		core.awaitedToolName = undefined;
	} else if (writes.awaited !== undefined) {
		core.awaitingReplyFor = writes.awaited.action_id;
		core.awaitedToolName = writes.awaited.tool_name;
	}
	return { ok: true };
}

/** The report's writes, in one transaction; every query inside it uses the transaction's deps. */
function writeReport(
	core: SessionCore,
	input: {
		turnId: string;
		rowId: string;
		text: string;
		was_interrupted: boolean;
		/** The prompt's action, when the report covers its content and no wait stands yet. */
		awaitAction: string | undefined;
		/** The awaited action, when the report stops inside its content. */
		clearAction: string | undefined;
		/** The awaited action's tool, for the clearing's audit. */
		clearTool: string | undefined;
	},
): Promise<ReportWrites> {
	const call_id = core.callId;
	return inTransaction(core.services, async (tx, txDeps) => {
		await lockCall(tx, call_id);
		await markTurnSpoken(txDeps, input.rowId, {
			text: input.text,
			was_interrupted: input.was_interrupted,
		});
		// BR-3: after the end a report only shortens the record; nothing becomes confirmable.
		if (core.ended) return { marked: [], withdrawn: [], awaited: undefined };
		const withdrawn = await withdrawReadBackSpoken(txDeps, {
			call_id,
			turn_row_id: input.rowId,
			action_ids: core.markedByTurn.get(input.turnId) ?? [],
			spoken_text: input.text,
		});
		// R-05 extended (T-04): a read-back becomes confirmable only once heard.
		const marked = await noteReadBackSpoken(txDeps, {
			call_id,
			turn_row_id: input.rowId,
			spoken_text: input.text,
		});
		const at = txDeps.clock.now();
		let awaited: ReportWrites["awaited"];
		if (input.awaitAction !== undefined) {
			// Only the call's pending action, heard, can be awaited.
			const heard = await latestHeard(txDeps, call_id);
			if (heard?.id === input.awaitAction) {
				awaited = { action_id: heard.id, tool_name: heard.toolName };
				await recordAudit(tx, {
					actor_type: "receptionist",
					action: "reply_awaited",
					entity_type: "pending_action",
					entity_id: heard.id,
					call_id,
					data: { tool_name: heard.toolName },
					at,
				});
			}
		}
		if (input.clearAction !== undefined)
			await recordAudit(tx, {
				actor_type: "receptionist",
				action: "reply_wait_cleared",
				entity_type: "pending_action",
				entity_id: input.clearAction,
				call_id,
				data: { tool_name: input.clearTool },
				at,
			});
		return { marked, withdrawn, awaited };
	});
}
