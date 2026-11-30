import { STOP_CONDITIONS } from "../schema.js";
import { field, isRecord, parseInstant, readList, safeId } from "./read.js";
import { triggerInfo } from "./switches.js";

/*
 * STOP and HELP, opt-outs, unusable addresses and the trigger's own stop conditions
 * (spec E-04, E-14, E-15; registry `stop_conditions`). The keywords are the
 * coordinator's rulings of 2026-11-16 (2, then S3), marked for the owner and counsel to
 * check: more opt-out words send less. The text of every inbound kind is read (S1). An
 * event is { kind, at, address?, subject_id?, text?, classification?, id?, clears_event_id? };
 * `classification` is the reading recorded with an inbound message (FL-98); an owner
 * clearing lifts only the uncertain STOP its clears_event_id names (N5).
 */

type StopCondition = (typeof STOP_CONDITIONS)[number];

export const STOP_KEYWORDS = Object.freeze([
	"STOP",
	"STOPALL",
	"UNSUBSCRIBE",
	"CANCEL",
	"END",
	"QUIT",
	"REVOKE",
	"OPTOUT",
] as const);
export const HELP_KEYWORDS = Object.freeze(["HELP", "INFO"] as const);

export const EVENT_KINDS = Object.freeze([
	...STOP_CONDITIONS,
	"inbound_message",
	"opt_in",
	"owner_cleared_opt_out",
	"owner_console_opt_out",
] as const);
export type EventKind = (typeof EVENT_KINDS)[number];

export type Classification = "stop" | "stop_uncertain" | "help" | "other";

/** Handled by the decision for every function, never reported as a trigger's stop. */
const GLOBAL_CONDITIONS: ReadonlySet<string> = new Set<StopCondition>([
	"stop_keyword",
	"opt_out",
	"invalid_number_or_bounce",
	"contact_deleted",
]);

/** Facts about one record: they count only for the same subject (or an event naming none). */
const RECORD_STATE_KINDS: ReadonlySet<string> = new Set<StopCondition>([
	"appointment_cancelled",
	"appointment_moved",
	"appointment_completed",
	"job_cancelled",
	"hold_released_or_fulfilled",
	"owner_marked_lost",
	"lead_won",
	"invoice_paid_or_disputed",
	"owner_acknowledged",
	"sequence_finished",
]);
/** Counts only when it names this very subject (ruling A3): one emergency at a time. */
const SAME_SUBJECT_ONLY: ReadonlySet<string> = new Set<StopCondition>([
	"owner_acknowledged",
]);

/** The event kinds that meet a condition besides the condition's own kind. */
const ALSO_MET_BY: Readonly<Partial<Record<StopCondition, readonly string[]>>> =
	Object.freeze({
		reply: Object.freeze(["inbound_message"]),
		inbound_contact: Object.freeze(["reply", "inbound_message"]),
	});

/** Kinds whose text is the contact's own words. */
const INBOUND_KINDS: ReadonlySet<string> = new Set([
	"inbound_message",
	"reply",
	"inbound_contact",
]);
/** Opt-outs recorded as such: a keyword, an opt-out, the owner's console act. */
const OPT_OUT_KINDS: ReadonlySet<string> = new Set([
	"stop_keyword",
	"opt_out",
	"owner_console_opt_out",
]);

const KIND_SET: ReadonlySet<string> = new Set(EVENT_KINDS);
const STOP_SET: ReadonlySet<string> = new Set(STOP_KEYWORDS);
const HELP_SET: ReadonlySet<string> = new Set(HELP_KEYWORDS);
const LONGEST_KEYWORD = Math.max(...STOP_KEYWORDS.map((k) => k.length));
/** At most this many words with an opt-out word in them is an uncertain STOP. */
const UNCERTAIN_MAX_WORDS = 6;
const FORMAT_CHARS = /\p{Cf}/gu;
const WHITESPACE = /\s+/u;
const EDGE_CHAR = /^[\p{P}\p{S}]$/u;

export interface EngineEvent {
	readonly kind: EventKind;
	readonly at: number;
	readonly address: string | null;
	readonly subject_id: string | null;
	/** The event's own id when it is a safe id (ruling N5), else null. */
	readonly id: string | null;
	/** An owner clearing: the safe id of the message it clears, else null. */
	readonly clears_event_id: string | null;
	/** A STOP: an opt-out kind, or inbound words that read as one. */
	readonly is_stop: boolean;
	/** Inbound words that may be a STOP (ruling S3). */
	readonly is_uncertain: boolean;
}

/** A word without its leading and trailing punctuation and symbols, case folded. */
function bareWord(raw: string): string {
	const chars = Array.from(raw);
	let start = 0;
	let end = chars.length;
	while (start < end && EDGE_CHAR.test(chars[start] ?? "")) start++;
	while (end > start && EDGE_CHAR.test(chars[end - 1] ?? "")) end--;
	return chars.slice(start, end).join("").toUpperCase();
}

function wordsOf(text: string): string[] {
	return text
		.normalize("NFKC")
		.replace(FORMAT_CHARS, "")
		.split(WHITESPACE)
		.map(bareWord)
		.filter((word) => word !== "");
}

/** Whether words[from, to) collapse to an opt-out keyword. */
function keywordRun(words: readonly string[], from: number): number[] {
	const ends: number[] = [];
	let joined = "";
	for (let to = from; to < words.length; to++) {
		joined += words[to];
		if (joined.length > LONGEST_KEYWORD) break;
		if (STOP_SET.has(joined)) ends.push(to + 1);
	}
	return ends;
}

/** The message is only opt-out keywords, each possibly spaced out ("STOP STOP"). */
function onlyKeywords(words: readonly string[]): boolean {
	const reachable = new Array<boolean>(words.length + 1).fill(false);
	reachable[0] = true;
	for (let from = 0; from < words.length; from++)
		if (reachable[from])
			for (const to of keywordRun(words, from)) reachable[to] = true;
	return reachable[words.length] === true;
}

function hasKeyword(words: readonly string[]): boolean {
	return words.some((_, from) => keywordRun(words, from).length > 0);
}

/**
 * NFKC, format characters removed, split at whitespace, each word without its edge
 * punctuation and symbols, case folded. "stop": the words collapsed are an opt-out
 * keyword, or the message is only opt-out keywords. "help": collapsed, a help keyword.
 * "stop_uncertain": at most six words, one run of them an opt-out keyword. Else "other".
 */
export function classifyInbound(text: unknown): Classification {
	if (typeof text !== "string") return "other";
	const words = wordsOf(text);
	if (words.length === 0) return "other";
	const collapsed = words.join("");
	if (STOP_SET.has(collapsed) || onlyKeywords(words)) return "stop";
	if (HELP_SET.has(collapsed)) return "help";
	if (words.length <= UNCERTAIN_MAX_WORDS && hasKeyword(words))
		return "stop_uncertain";
	return "other";
}

/**
 * FL-98: an inbound kind's reading. Its words as given, or the reading recorded with the message
 * (`classification`, decided from the message as it came, before its card numbers were replaced
 * by a mark), whichever holds more: the recorded reading only ever adds a hold, never lifts one.
 */
export function inboundReading(
	text: unknown,
	recorded: unknown,
): Classification {
	const words = classifyInbound(text);
	if (words === "stop" || recorded === "stop") return "stop";
	if (words === "stop_uncertain" || recorded === "stop_uncertain")
		return "stop_uncertain";
	return words;
}

function optionalText(value: unknown): string | null {
	if (value === undefined || value === null) return null;
	if (typeof value === "string") return value;
	throw new TypeError("not text");
}

/** One well-formed event, or undefined. Throws when a field cannot be read as data. */
export function parseEvent(value: unknown): EngineEvent | undefined {
	if (!isRecord(value)) return undefined;
	const kind = field(value, "kind");
	const at = parseInstant(field(value, "at"));
	if (typeof kind !== "string" || !KIND_SET.has(kind) || at === undefined)
		return undefined;
	try {
		const address = optionalText(field(value, "address"));
		const subject_id = optionalText(field(value, "subject_id"));
		const text = optionalText(field(value, "text"));
		/* An unsafe or missing id is no id: such a message can never be cleared by name. */
		const id = safeId(field(value, "id"));
		const clears = safeId(field(value, "clears_event_id"));
		const recorded = optionalText(field(value, "classification"));
		const words = INBOUND_KINDS.has(kind)
			? inboundReading(text, recorded)
			: "other";
		return {
			kind: kind as EventKind,
			at,
			address,
			subject_id,
			id: id ?? null,
			clears_event_id: clears ?? null,
			is_stop: OPT_OUT_KINDS.has(kind) || words === "stop",
			is_uncertain: words === "stop_uncertain",
		};
	} catch (error) {
		if (error instanceof TypeError) return undefined;
		throw error;
	}
}

/** Every event well formed, or undefined (one malformed event spoils the list). */
export function parseEvents(value: unknown): EngineEvent[] | undefined {
	try {
		const items = readList(value);
		if (items === undefined) return undefined;
		const events: EngineEvent[] = [];
		for (const item of items) {
			const parsed = parseEvent(item);
			if (parsed === undefined) return undefined;
			events.push(parsed);
		}
		return events;
	} catch {
		return undefined;
	}
}

/** Per address, the latest event of these kinds recorded by now. */
function latestBy(
	events: readonly EngineEvent[],
	kinds: ReadonlySet<string>,
	now: number,
): Map<string | null, number> {
	const latest = new Map<string | null, number>();
	for (const e of events)
		if (kinds.has(e.kind) && e.at <= now)
			latest.set(e.address, Math.max(e.at, latest.get(e.address) ?? e.at));
	return latest;
}

const OPT_IN: ReadonlySet<string> = new Set(["opt_in"]);

const clearedBy = (
	latest: Map<string | null, number>,
	e: EngineEvent,
): boolean => (latest.get(e.address) ?? Number.NEGATIVE_INFINITY) > e.at;

/** Some STOP is not cleared by a later opt-in for its address recorded by now. */
export function optedOutIn(
	events: readonly EngineEvent[],
	now: number,
): boolean {
	const optIns = latestBy(events, OPT_IN, now);
	return events.some((e) => e.is_stop && !clearedBy(optIns, e));
}

/**
 * The owner alert's only opt-out (ruling A4): the owner's console opt-out for this very
 * address, not cleared by a later opt-in from it recorded by now.
 */
export function consoleOptedOutIn(
	address: string,
	events: readonly EngineEvent[],
	now: number,
): boolean {
	const optIns = latestBy(events, OPT_IN, now);
	return events.some(
		(e) =>
			e.kind === "owner_console_opt_out" &&
			e.address === address &&
			!clearedBy(optIns, e),
	);
}

/**
 * The uncertain STOPs the owner cleared by name (ruling N5): an owner_cleared_opt_out
 * whose clears_event_id is the message's id, for the message's address, later than it
 * and recorded by now. The id must name exactly one event: an id shared with another
 * event (a real STOP above all) names no message, so it clears nothing.
 */
function ownerClearedSet(
	events: readonly EngineEvent[],
	now: number,
): Set<EngineEvent> {
	const uses = new Map<string, number>();
	for (const e of events)
		if (e.id !== null) uses.set(e.id, (uses.get(e.id) ?? 0) + 1);
	const named = new Map<string, EngineEvent[]>();
	for (const e of events)
		if (
			e.kind === "owner_cleared_opt_out" &&
			e.clears_event_id !== null &&
			e.at <= now
		) {
			const list = named.get(e.clears_event_id);
			if (list === undefined) named.set(e.clears_event_id, [e]);
			else list.push(e);
		}
	const cleared = new Set<EngineEvent>();
	for (const e of events) {
		if (!e.is_uncertain || e.id === null || uses.get(e.id) !== 1) continue;
		const clearings = named.get(e.id) ?? [];
		if (clearings.some((c) => c.address === e.address && c.at > e.at))
			cleared.add(e);
	}
	return cleared;
}

/** Some uncertain STOP is cleared neither by a later opt-in nor by the owner by name. */
export function uncertainIn(
	events: readonly EngineEvent[],
	now: number,
): boolean {
	const optIns = latestBy(events, OPT_IN, now);
	const ownerCleared = ownerClearedSet(events, now);
	return events.some(
		(e) => e.is_uncertain && !clearedBy(optIns, e) && !ownerCleared.has(e),
	);
}

/**
 * Consent recorded at or before this instant is void: the latest STOP, or the latest
 * uncertain STOP the owner did not clear by name (an opt-in clears the hold, not the
 * doubt). undefined when there is none.
 */
export function consentVoidUntil(
	events: readonly EngineEvent[],
	now: number,
): number | undefined {
	const ownerCleared = ownerClearedSet(events, now);
	let latest: number | undefined;
	for (const e of events) {
		const voids = e.is_stop || (e.is_uncertain && !ownerCleared.has(e));
		if (voids && (latest === undefined || e.at > latest)) latest = e.at;
	}
	return latest;
}

function withEvents(
	input: unknown,
	decide: (events: EngineEvent[], now: number) => boolean,
): boolean {
	if (!isRecord(input)) return true;
	try {
		const events = parseEvents(field(input, "events"));
		const now = parseInstant(field(input, "now"));
		if (events === undefined || now === undefined) return true;
		return decide(events, now);
	} catch {
		return true;
	}
}

/** { events, now }: a STOP not cleared by a later opt-in. Malformed: true. */
export function isOptedOut(input: unknown): boolean {
	return withEvents(input, optedOutIn);
}

/** { events, now }: an uncertain STOP not cleared. Malformed: true. */
export function isOptOutUncertain(input: unknown): boolean {
	return withEvents(input, uncertainIn);
}

/** A bounce or invalid number naming this address, or naming no address. */
export function unusableIn(
	address: string,
	events: readonly EngineEvent[],
): boolean {
	return events.some(
		(e) =>
			e.kind === "invalid_number_or_bounce" &&
			(e.address === null || e.address === address),
	);
}

export function isAddressUnusable(input: unknown): boolean {
	if (!isRecord(input)) return true;
	try {
		const address = field(input, "address");
		const events = parseEvents(field(input, "events"));
		if (typeof address !== "string" || events === undefined) return true;
		return unusableIn(address, events);
	} catch {
		return true;
	}
}

/** The trigger's own (non-global) stop conditions, in registry order. */
function ownConditions(triggerId: string): readonly StopCondition[] {
	return (triggerInfo(triggerId)?.trigger.stop_conditions ?? []).filter(
		(c) => !GLOBAL_CONDITIONS.has(c),
	);
}

function aboutThisSubject(e: EngineEvent, subjectId: string | null): boolean {
	if (SAME_SUBJECT_ONLY.has(e.kind))
		return e.subject_id !== null && e.subject_id === subjectId;
	if (RECORD_STATE_KINDS.has(e.kind))
		return e.subject_id === null || e.subject_id === subjectId;
	return true;
}

/** The first of the trigger's own conditions met, in registry order, or null. */
export function firstStopMet(
	triggerId: string,
	subjectId: string | null,
	startedAt: number,
	events: readonly EngineEvent[],
): StopCondition | null {
	const seen = new Set<string>();
	for (const e of events) {
		if (e.kind !== "complaint_open" && !(e.at > startedAt)) continue;
		if (aboutThisSubject(e, subjectId)) seen.add(e.kind);
	}
	for (const condition of ownConditions(triggerId)) {
		const kinds = [condition, ...(ALSO_MET_BY[condition] ?? [])];
		if (kinds.some((kind) => seen.has(kind))) return condition;
	}
	return null;
}

/**
 * The first of the trigger's own conditions met. Unknown trigger: null. Malformed
 * events or start: the trigger's first own condition (fail closed: it stops).
 */
export function stopMet(input: unknown): StopCondition | null {
	const triggerId = isRecord(input)
		? safeField(input, "trigger_id")
		: undefined;
	if (typeof triggerId !== "string" || triggerInfo(triggerId) === undefined)
		return null;
	const failClosed = ownConditions(triggerId)[0] ?? null;
	try {
		const record = input as object;
		const subjectId = optionalText(field(record, "subject_id"));
		const startedAt = parseInstant(field(record, "started_at"));
		const events = parseEvents(field(record, "events"));
		if (startedAt === undefined || events === undefined) return failClosed;
		return firstStopMet(triggerId, subjectId, startedAt, events);
	} catch {
		return failClosed;
	}
}

function safeField(record: object, key: string): unknown {
	try {
		return field(record, key);
	} catch {
		return undefined;
	}
}
