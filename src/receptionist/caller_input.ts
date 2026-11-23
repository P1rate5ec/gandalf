import { maskDigitRuns } from "../domain/safety/card_redaction_of.js";
import type { TrailPush } from "../domain/safety/card_stream.js";
import {
	redactCardNumbers,
	SentenceSplitter,
	screenForEmergency,
} from "../domain/safety/index.js";
import {
	appendTurn,
	markCallUrgent,
	rewriteCallerTurn,
} from "../services/calls.js";
import { PRIORITY_HIGH, upsertTaskForCall } from "../services/intake.js";
import { withdrawCallPhone } from "../services/phone_withdrawal.js";
import { maskStoredTurnDigits } from "../services/turn_redaction.js";
import { detectCrossTurnCard } from "./cross_turn_card.js";
import {
	DependencyUnavailableError,
	isDatabaseUnavailable,
} from "./dependency_error.js";
import { enterSpoolModeQuietly, SPOOL_REASON } from "./fallback_flow.js";
import { respoolIfWritten } from "./finalize.js";
import { MAX_DTMF_DIGITS } from "./keypad_flow.js";
import { EVENTS } from "./lines.js";
import type { SessionCore, TurnState } from "./session_core.js";
import { withdrawSplitCardCapture } from "./split_card_capture.js";
import type { CallerInput, OutputEvent } from "./types.js";

// Split from input_handlers.ts (400-line rule, Task 13b). A caller input is handled in three
// steps so the emergency check can run before the turn touches the database (Part K):
// prepare (pure), note (memory only), persist (database; nothing in spool mode).

const SUBSTANTIVE_WORDS = 3;

/** A caller input as it is stored: card-redacted in this turn and across turns (R-15, H-2). */
export interface NotedInput {
	text: string;
	redactions: number;
	card_removed: boolean;
	/** The previous caller turn's text with its half of a split card number removed. */
	previous?: string;
	/** That previous turn's stored row, when it has one (rewritten in storage too). */
	previous_row_id?: string;
	/** Task 13c (R13B-5): stored assistant rows whose read-back digits are masked in storage too. */
	masked_rows?: string[];
	/** Task 13c round 2 (OR-1): digits of a saved callback number that was part of the card. */
	withdrawn_phone?: string[];
	/** Earlier caller inputs a card completed across the call. */
	burned_inputs?: TrailPush["burned"];
	transcript_index: number;
}

function sentencesOf(text: string): string[] {
	const splitter = new SentenceSplitter();
	return [...splitter.push(text), ...splitter.flush()];
}

/**
 * Speech and keypad digits pass card redaction (and, for speech, the cross-turn card check)
 * before the transcript, storage or any model line sees them. Pure: no database, no state.
 */
function prepare(
	core: SessionCore,
	input: CallerInput,
): Omit<NotedInput, "transcript_index" | "previous_row_id"> {
	if (input.kind === "silence")
		return { text: "", redactions: 0, card_removed: false };
	const raw =
		input.kind === "speech"
			? input.text.replace(/\s+/g, " ").trim()
			: input.digits.replace(/[^0-9*#]/g, "").slice(0, MAX_DTMF_DIGITS);
	const redaction = redactCardNumbers(raw);
	let text = redaction.text.replace(/\s+/g, " ").trim();
	let redactions = redaction.redactions;
	let previous: string | undefined;
	const last = core.lastCallerTurn;
	if (input.kind === "speech" && last !== undefined) {
		const found = detectCrossTurnCard(last.text, text);
		if (found.redactions > 0) {
			text = found.current;
			redactions += found.redactions;
			previous = found.previous;
			core.cardTrail.noteRewrite(last.transcript_index, found.previous);
		}
	}
	const streamed = core.cardTrail.push(core.transcript.length, text);
	if (streamed.redactions > 0) {
		text = streamed.text;
		redactions += streamed.redactions;
	}
	return {
		text,
		redactions,
		card_removed: redactions > 0,
		...(previous !== undefined ? { previous } : {}),
		...(streamed.burned.length > 0 ? { burned_inputs: streamed.burned } : {}),
	};
}

/**
 * Prepares the input and records it in memory only: the earlier turn's half of a split card is
 * removed from the transcript and the model history, and the redacted text joins the
 * transcript (so a spooled record keeps it whatever the database then does).
 */
export function noteCallerInput(
	core: SessionCore,
	input: CallerInput,
): NotedInput {
	const prepared = prepare(core, input);
	const transcript_index = core.transcript.length;
	if (input.kind === "silence") return { ...prepared, transcript_index };
	const last = core.lastCallerTurn;
	let previous_row_id: string | undefined;
	let masked_rows: string[] = [];
	let withdrawn_phone: string[] = [];
	for (const burned of prepared.burned_inputs ?? []) {
		const entry = core.transcript[burned.seq];
		const previous = entry?.text;
		if (entry !== undefined && entry.role === "caller")
			entry.text = burned.text;
		if (previous !== undefined)
			core.history.rewriteCallerText(previous, burned.text);
	}
	if ((prepared.burned_inputs?.length ?? 0) > 0)
		core.history.maskAssistantDigits((value) => maskDigitRuns(value).text);
	if (prepared.previous !== undefined && last !== undefined) {
		const entry = core.transcript[last.transcript_index];
		if (entry !== undefined) entry.text = prepared.previous;
		if (last.in_history) core.history.rewriteLastCaller(prepared.previous);
		previous_row_id = last.row_id;
		const withdrawn = withdrawSplitCardCapture(
			core,
			last.transcript_index,
			last.in_history,
		);
		masked_rows = withdrawn.rows;
		withdrawn_phone = withdrawn.phone_digits;
		// F4: the withdrawn sentence is for a captured number, never a read-back candidate only.
		if (withdrawn.captured_phone) core.phoneWithdrawn = true;
	}
	core.transcript.push({
		role: "caller",
		text: prepared.text,
		row_id: core.services.ids.uuid(),
	});
	// Task 13b Part O: this is the caller's previous turn for the next cross-turn card check,
	// whatever happens to its storing. Not in the model's history yet; persist completes it.
	core.lastCallerTurn =
		input.kind === "speech"
			? { text: prepared.text, transcript_index, in_history: false }
			: undefined;
	if (input.kind === "speech") {
		core.ledger.addFromCallerText(prepared.text);
		if (
			prepared.text.split(" ").filter((w) => w !== "").length >=
			SUBSTANTIVE_WORDS
		)
			core.substantiveSpeech = true;
	}
	return {
		...prepared,
		transcript_index,
		...(previous_row_id !== undefined ? { previous_row_id } : {}),
		...(masked_rows.length > 0 ? { masked_rows } : {}),
		...(withdrawn_phone.length > 0 ? { withdrawn_phone } : {}),
	};
}

/** Stores a noted input (no database in spool mode) and audits a removed card (count only). */
export async function persistCallerInput(
	core: SessionCore,
	input: CallerInput,
	noted: NotedInput,
): Promise<void> {
	if (input.kind === "silence") return;
	const { text } = noted;
	if (
		noted.previous !== undefined &&
		core.mode !== "spool" &&
		noted.previous_row_id !== undefined
	)
		await rewriteCallerTurn(
			core.services,
			core.callId,
			noted.previous_row_id,
			noted.previous,
		);
	if (core.mode !== "spool") {
		for (const burned of noted.burned_inputs ?? []) {
			const entry = core.transcript[burned.seq];
			if (entry?.row_id === undefined) continue;
			await rewriteCallerTurn(
				core.services,
				core.callId,
				entry.row_id,
				burned.text,
			);
		}
	}
	if (core.mode !== "spool") {
		for (const row of noted.masked_rows ?? [])
			await maskStoredTurnDigits(core.services, core.callId, row);
		if (noted.withdrawn_phone !== undefined)
			await withdrawCallPhone(
				core.services,
				core.callId,
				noted.withdrawn_phone,
			);
	}
	let row_id: string | undefined;
	if (core.mode !== "spool") {
		const entry = core.transcript[noted.transcript_index];
		const row = await appendTurn(core.services, core.callId, {
			...(entry !== undefined ? { id: entry.row_id } : {}),
			role: "caller",
			kind: input.kind,
			text,
			...(input.kind === "speech" && input.confidence !== undefined
				? { stt_confidence: input.confidence }
				: {}),
		});
		core.latestCallerSeq = row.seq;
		row_id = row.id;
	}
	if (input.kind === "speech")
		core.lastCallerTurn = {
			text,
			transcript_index: noted.transcript_index,
			in_history: core.mode === "normal",
			...(row_id !== undefined ? { row_id } : {}),
		};
	// R-15: one audit event per caller turn, count only. The text stored above is
	// already redacted, so the storage layer finds nothing and writes no second event.
	if (noted.card_removed)
		await core.audit("card_redacted", { count: noted.redactions });
}

/**
 * R-15: the lexicon phrases of a call's FIRST emergency, or undefined. Pure. Speech is screened
 * against the lexicon; a keypad entry that is not a card entry (Part L) matches only when its
 * digits, trailing `#` removed, are exactly an all-digit lexicon entry of three or more digits
 * (a shorter entry could turn a confirmation key into an emergency; smaller item 1).
 */
export function firstEmergency(
	core: SessionCore,
	input: CallerInput,
	noted: NotedInput,
): string[] | undefined {
	if (core.emergencyDelivered) return undefined;
	if (input.kind === "speech") {
		const screen = screenForEmergency(noted.text, core.deps.lexicon);
		return screen.is_emergency ? screen.matched : undefined;
	}
	if (input.kind !== "dtmf" || noted.card_removed) return undefined;
	const entry = noted.text.replace(/#+$/, "");
	const hit = core.deps.lexicon.phrases.find(
		(phrase) => /^\d{3,}$/.test(phrase.trim()) && phrase.trim() === entry,
	);
	return hit === undefined ? undefined : [hit];
}

function scriptLines(core: SessionCore): string[] {
	return sentencesOf(core.services.config.emergency.script_text);
}

/**
 * Part K: the emergency script, emitted at once, before the turn's database work. The model's
 * history gets it from `scriptInHistory` after that work, so with the database up the history
 * reads exactly as it did when the script was spoken later.
 */
export function speakEmergency(
	core: SessionCore,
	turn: TurnState,
): OutputEvent[] {
	core.emergencyDelivered = true;
	core.isUrgent = true;
	return scriptLines(core).map((line) => core.emit(turn, line));
}

/** What `speakCode` would have added for the script: one assistant entry, in normal mode. */
export function scriptInHistory(core: SessionCore, turn: TurnState): void {
	if (core.mode === "normal")
		core.history.addAssistant(turn.id, scriptLines(core).join(" "));
}

/** R-15: the urgent task, the urgent mark and the audit; none of it in spool mode. */
export async function recordEmergency(
	core: SessionCore,
	matched: string[],
): Promise<void> {
	if (core.mode === "spool") return;
	const { config } = core.services;
	if (config.emergency.notify_task) {
		await upsertTaskForCall(core.services, core.callId, {
			kind: "urgent",
			title: "Urgent situation reported",
			body: `Emergency language detected: ${matched.join(", ")}.`,
			priority: PRIORITY_HIGH,
			actor: "system",
		});
	}
	await markCallUrgent(core.services, core.callId);
	await core.audit("emergency_triggered", { matched_phrases: matched });
}

/**
 * Runs the turn's database work that follows an early-spoken script. If it fails for any reason
 * but an outage (the turn's error propagates and the call carries on), a first emergency whose
 * script was already spoken is still recorded, best effort, so the call is not left unmarked
 * with the first hit used up. An outage needs nothing here: the spooled record is urgent.
 */
export async function afterScreen(
	core: SessionCore,
	matched: string[] | undefined,
	work: () => Promise<void>,
): Promise<void> {
	try {
		await work();
	} catch (error) {
		if (matched !== undefined && !isDatabaseUnavailable(error))
			await recordEmergency(core, matched).catch(() => undefined);
		throw error;
	}
}

/** Speech that is not blank, or a keypad entry: an input with words (or digits) to keep. */
export function carriesWords(input: CallerInput): boolean {
	return (
		input.kind === "dtmf" ||
		(input.kind === "speech" && input.text.trim() !== "")
	);
}

/**
 * Task 13b Parts D and M: an input whose turn entered spool mode before handling it (a greeting
 * that failed, or an outage left pending by a spoken report). It is kept, card-redacted, in the
 * transcript and screened like any input: a first emergency gets its script here, before the
 * apology. It is not handed to the fallback machine, which has asked nothing yet.
 */
export async function* keepUnhandledInput(
	core: SessionCore,
	turn: TurnState,
	input: CallerInput,
): AsyncGenerator<OutputEvent> {
	if (!carriesWords(input)) return;
	const noted = noteCallerInput(core, input);
	if (firstEmergency(core, input, noted) !== undefined)
		yield* speakEmergency(core, turn);
	await persistCallerInput(core, input, noted);
}

/**
 * Task 13b Part M: an input that arrives while a transfer is pending or after the brain hung up.
 * It is screened first: a first emergency's script is emitted (once per call) and the call is
 * marked urgent; the words are kept, card-redacted. Nothing else is said and no action is taken,
 * so the transfer or the hang-up stands. After a hang-up an outage switches to spool mode
 * quietly; a spool record already written is written again (same spool_id) with the late words.
 * During a pending transfer an outage only sets `pendingSpool` (fix round 2, smaller item 1).
 */
export async function* keepLateInput(
	core: SessionCore,
	turn: TurnState,
	input: CallerInput,
): AsyncGenerator<OutputEvent> {
	if (!carriesWords(input)) return;
	const noted = noteCallerInput(core, input);
	const matched = firstEmergency(core, input, noted);
	if (matched !== undefined) yield* speakEmergency(core, turn);
	if (core.pendingSpool && core.mode !== "spool") {
		// An outage is already pending: the words are in memory (the transcript) only.
		if (!core.hungUp) return;
		core.pendingSpool = false;
		enterSpoolModeQuietly(
			core,
			new DependencyUnavailableError("an outage was pending at hang-up"),
		);
	} else {
		try {
			await afterScreen(core, matched, async () => {
				await persistCallerInput(core, input, noted);
				if (matched === undefined || core.mode === "spool") return;
				if (core.mode === "normal") {
					if (input.kind === "speech") core.history.addCaller(noted.text);
					else core.history.addEvent(EVENTS.keypad(noted.text, ""));
					scriptInHistory(core, turn);
					core.history.addEvent(EVENTS.emergency_delivered);
				}
				await recordEmergency(core, matched);
			});
		} catch (error) {
			if (!isDatabaseUnavailable(error)) throw error;
			// Fix round 2, smaller item 1: a pending transfer stands; spool mode waits for the
			// next real turn or the transfer result. Smaller item 2: after the brain's own
			// hang-up the switch is quiet, wherever the outage struck.
			if (!core.hungUp) {
				core.pendingSpool = true;
				return;
			}
			enterSpoolModeQuietly(core, error);
		}
	}
	if (core.mode === "spool") await respoolIfWritten(core, SPOOL_REASON);
}
