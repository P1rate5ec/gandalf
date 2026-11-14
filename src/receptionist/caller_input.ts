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
import { detectCrossTurnCard } from "./cross_turn_card.js";
import { isDatabaseUnavailable } from "./dependency_error.js";
import { MAX_DTMF_DIGITS } from "./keypad_flow.js";
import type { SessionCore, TurnState } from "./session_core.js";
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
): Omit<NotedInput, "transcript_index"> {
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
		}
	}
	return {
		text,
		redactions,
		card_removed: redactions > 0,
		...(previous !== undefined ? { previous } : {}),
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
	if (prepared.previous !== undefined && last !== undefined) {
		const entry = core.transcript[last.transcript_index];
		if (entry !== undefined) entry.text = prepared.previous;
		if (last.in_history) core.history.rewriteLastCaller(prepared.previous);
	}
	core.transcript.push({ role: "caller", text: prepared.text });
	if (input.kind === "speech") {
		core.ledger.addFromCallerText(prepared.text);
		if (
			prepared.text.split(" ").filter((w) => w !== "").length >=
			SUBSTANTIVE_WORDS
		)
			core.substantiveSpeech = true;
	}
	return { ...prepared, transcript_index };
}

/** Stores a noted input (no database in spool mode) and audits a removed card (count only). */
export async function persistCallerInput(
	core: SessionCore,
	input: CallerInput,
	noted: NotedInput,
): Promise<void> {
	if (input.kind === "silence") return;
	const { text } = noted;
	const last = core.lastCallerTurn;
	if (
		noted.previous !== undefined &&
		core.mode !== "spool" &&
		last?.row_id !== undefined
	)
		await rewriteCallerTurn(
			core.services,
			core.callId,
			last.row_id,
			noted.previous,
		);
	let row_id: string | undefined;
	if (core.mode !== "spool") {
		const row = await appendTurn(core.services, core.callId, {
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
	core.lastCallerTurn =
		input.kind === "speech"
			? {
					text,
					transcript_index: noted.transcript_index,
					in_history: core.mode === "normal",
					...(row_id !== undefined ? { row_id } : {}),
				}
			: undefined;
	// R-15: one audit event per caller turn, count only. The text stored above is
	// already redacted, so the storage layer finds nothing and writes no second event.
	if (noted.card_removed)
		await core.audit("card_redacted", { count: noted.redactions });
}

/**
 * R-15: the lexicon phrases of a call's FIRST emergency, or undefined. Pure. Speech is screened
 * against the lexicon; a keypad entry that is not a card entry (Part L) matches only when its
 * digits, trailing `#` removed, are exactly an all-digit lexicon entry.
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
		(phrase) => /^\d+$/.test(phrase.trim()) && phrase.trim() === entry,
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

/**
 * Task 13b Part D: the input that arrived before a greeting that failed (the call is now in
 * spool mode). It is kept, card-redacted, in the transcript and screened like any input: a
 * first emergency gets its script here, before the apology. It is not handed to the fallback
 * machine, which has asked nothing yet.
 */
export async function* keepInputBeforeGreeting(
	core: SessionCore,
	turn: TurnState,
	input: CallerInput,
): AsyncGenerator<OutputEvent> {
	const noted = noteCallerInput(core, input);
	if (firstEmergency(core, input, noted) !== undefined)
		yield* speakEmergency(core, turn);
	await persistCallerInput(core, input, noted);
}
