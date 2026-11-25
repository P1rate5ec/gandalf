import {
	isMadeOfCard,
	maskCardDigits,
	maskCardDigitsDeep,
	maskDigitRuns,
	type Screened,
} from "../domain/safety/index.js";
import {
	type CardWithdrawal,
	phoneMadeOf,
	withdrawCardFromStorage,
} from "../services/card_withdrawal.js";
import { DETAILS } from "../services/settle_details.js";
import { EVENTS } from "./lines.js";
import type { HeldReadBack, SessionCore } from "./session_core.js";

/*
 * A completed card is withdrawn from everywhere its digits still stand (N-1, N-3; invariant 6),
 * by this one step and the storage half it owes. Memory first, at once and without the database,
 * so that a spool record, a model request and the fallback hold none of it whatever the database
 * then does:
 * - the caller's earlier inputs and the receptionist's lines since the first of them (transcript
 *   and history), and any other line that holds a piece of the card;
 * - tool-call arguments and tool results in the history;
 * - the fallback's number, read back or taken, that was made of the card;
 * - the read-backs (pending actions) made of it, named for the spool record.
 * Then storage, in one transaction, before anything else reads it (`settleCardWithdrawals`): the
 * pending actions are closed and lose the digits, then tool invocations, the saved phone, and the
 * turns. A number the caller confirmed stays (the registered limit), and so does every number
 * that is not the card's.
 *
 * S-1 (coordinator's ruling): digits redacted by a window that names no card may still have been
 * one with a wrong key in it. A phone read back and not confirmed that holds seven of them in a row
 * is withdrawn too, and asked for again; nothing else is taken by such a window. The lead is kept:
 * a call that ends with no other number leaves a task that says so (number_not_kept.ts).
 */

/** Memory, now; what storage owes is queued on the session. */
export function withdrawCard(core: SessionCore, found: Screened): void {
	const { burned, cards, burned_digits } = found;
	if (burned.length === 0 && burned_digits.length === 0) return;
	if (cards.length > 0) core.cardCompleted = true;
	let chance = false;
	for (const [id, held] of core.proposals) {
		const taken = holdsPhoneOf(held, burned_digits, core.callerId);
		if (!taken && !maskCardDigitsDeep(held, cards).changed) continue;
		chance ||= taken;
		core.proposals.delete(id);
		core.withdrawnActions.add(id);
	}
	// What the model was told of a phone withdrawn goes from its history with it.
	const digits = chance ? [...cards, ...burned_digits] : cards;
	const caller_rows = withdrawFromCallerLines(core, burned, cards);
	const masked_rows = withdrawFromAssistantLines(core, burned, digits);
	const before = core.fallback.hasCapturedPhone();
	const { phone_raw, phone_e164 } = core.fallback.captured();
	if (
		[phone_raw, phone_e164].some((n) => n && isMadeOfCard(n, burned_digits)) &&
		core.fallback.withdrawReadBack()
	)
		core.numberNotKept = true;
	// F4 (H1R-4): the withdrawn sentence is for a captured number, never a candidate only read back.
	if (before && !core.fallback.hasCapturedPhone()) core.phoneWithdrawn = true;
	core.owedWithdrawals.push({
		cards,
		burned_digits,
		caller_rows,
		masked_rows,
	});
}

/** A read-back's phone (not the caller's own line) made of `digits`. */
function holdsPhoneOf(
	{ tool, payload }: HeldReadBack,
	digits: readonly string[],
	line: string | null,
): boolean {
	return tool === DETAILS && phoneMadeOf(payload, digits, line);
}

function withdrawFromCallerLines(
	core: SessionCore,
	burned: Screened["burned"],
	cards: readonly string[],
): CardWithdrawal["caller_rows"] {
	const texts = new Map(burned.map(({ seq, text }) => [seq, text]));
	const rows: { id: string; text: string }[] = [];
	core.transcript.forEach((entry, seq) => {
		if (entry.role !== "caller") return;
		const text = maskCardDigits(texts.get(seq) ?? entry.text, cards);
		if (text === entry.text) return;
		core.history.rewriteCallerText(entry.text, text);
		core.history.rewriteKeypadDigits(entry.text, text);
		entry.text = text;
		rows.push({ id: entry.row_id, text });
	});
	return rows;
}

/**
 * Task 13c (R13B-5) and round 2 (OR-1, OR-2): every line since the first burned input has its
 * digit runs masked, any other line only the card's; the stored rows of them are returned.
 */
function withdrawFromAssistantLines(
	core: SessionCore,
	burned: Screened["burned"],
	cards: readonly string[],
): string[] {
	const first = Math.min(...burned.map(({ seq }) => seq));
	const rows: string[] = [];
	const since = new Set<string>();
	core.transcript.forEach((entry, index) => {
		if (entry.role !== "assistant") return;
		if (index > first && entry.turn_id !== undefined) since.add(entry.turn_id);
		const masked =
			index > first
				? maskDigitRuns(entry.text).text
				: maskCardDigits(entry.text, cards);
		const changed =
			index > first
				? maskDigitRuns(entry.text).masked > 0
				: masked !== entry.text;
		if (!changed) return;
		entry.text = masked;
		if (entry.turn_id === undefined) return;
		core.maskedTurns.add(entry.turn_id);
		const row = core.turnRows.get(entry.turn_id);
		if (row !== undefined) rows.push(row);
	});
	core.history.withdrawDigits(since, {
		runs: (text) => maskDigitRuns(text).text,
		text: (text) => maskCardDigits(text, cards),
		value: (value) => maskCardDigitsDeep(value, cards).value,
	});
	return rows;
}

/**
 * The storage half of every withdrawal still owed, oldest first; one that fails stays owed (it is
 * tried again at the next input and at the end of the call, before anything is settled). The
 * model is told of each read-back closed. Nothing in spool mode: the record carries the rest.
 */
export async function settleCardWithdrawals(core: SessionCore): Promise<void> {
	while (core.mode !== "spool" && core.callId !== "") {
		const owed = core.owedWithdrawals[0];
		if (owed === undefined) return;
		const closed = await withdrawCardFromStorage(
			core.services,
			core.callId,
			owed,
		);
		core.owedWithdrawals.shift();
		for (const tool of closed)
			if (core.mode === "normal")
				core.history.addEvent(EVENTS.read_back_withdrawn(tool));
	}
}
