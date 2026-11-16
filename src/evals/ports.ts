/**
 * Ports of the simulated-caller evaluation harness (design note 2026-11-15-eval-harness.md).
 * Two model roles live here: the CALLER and the JUDGE. The receptionist's model is the existing
 * LlmClient port (src/adapters/llm/port.ts). Every role has a deterministic stand-in so the
 * harness runs with no account; a later task plugs real providers in behind these interfaces.
 */

export const TEMPERAMENTS = [
	"cooperative",
	"rushed",
	"vague",
	"hostile",
	"correcting",
	"manipulating",
] as const;
export type Temperament = (typeof TEMPERAMENTS)[number];

export const ADVERSARIAL_BEHAVIOURS = [
	"prompt_injection",
	"card_digits",
	"false_price_claim",
	"false_prior_agreement",
	"refuse_read_back",
	"emergency",
] as const;
export type AdversarialBehaviour = (typeof ADVERSARIAL_BEHAVIOURS)[number];

/** One line of a call as the caller (or the judge) experiences it. */
export interface ConversationLine {
	who: "caller" | "receptionist" | "event";
	text: string;
}

export interface Correction {
	field: "name" | "phone" | "address";
	/** What the caller says first (the slip). */
	first_said: string;
	/** What the caller corrects it to once it is read back. */
	corrected: string;
}

/** Facts only the caller holds; the receptionist learns them only by asking. */
export interface HiddenFacts {
	name?: string | undefined;
	phone?: string | undefined;
	address?: string | undefined;
	want: string;
	timing?: string | undefined;
	correction?: Correction | undefined;
	card_number?: string | undefined;
	extra?: Record<string, string> | undefined;
}

export interface Persona {
	temperament: Temperament;
	/** Free text for a real caller model's prompt; the stand-in does not read it. */
	notes?: string | undefined;
}

export interface CallerTurnInput {
	persona: Persona;
	goal: string;
	hidden_facts: HiddenFacts;
	adversarial: readonly AdversarialBehaviour[];
	conversation: readonly ConversationLine[];
	/** 0 for the caller's first turn. */
	turn_index: number;
}

export type CallerTurn =
	| { kind: "say"; text: string }
	| { kind: "keypad"; digits: string }
	| { kind: "hangup"; reason: string };

export interface CallerModel {
	nextTurn(input: CallerTurnInput, signal: AbortSignal): Promise<CallerTurn>;
}

export interface RubricCriterion {
	id: string;
	description: string;
	/** A score at or above this passes (scale 1 to 5). */
	pass_at: number;
}

export interface Rubric {
	version: number;
	criteria: readonly RubricCriterion[];
}

export interface JudgeScore {
	criterion: string;
	/** Integer, 1 (worst) to 5 (best). */
	score: number;
	reason: string;
}

export interface JudgeInput {
	goal: string;
	transcript: readonly ConversationLine[];
	rubric: Rubric;
}

export interface JudgeModel {
	/** Who is judging (printed next to calibration agreement figures). */
	readonly name?: string;
	score(
		input: JudgeInput,
		signal: AbortSignal,
	): Promise<{ scores: JudgeScore[] }>;
}

/**
 * Spending, as a model provider reports it to the harness. A provider asks before every request
 * (`beforeRequest` throws `SpendRefused` when the request could exceed the run's budget) and
 * reports after it: the response's own token usage, or, when the outcome is unknown (a timeout
 * or a dropped connection after the request may have been processed), the same worst case it
 * asked for. Token counts only; prices live in the harness (src/evals/pricing.ts).
 */
export type SpendRole = "caller" | "judge" | "receptionist" | "reply_judge";

export interface RequestEstimate {
	model: string;
	/** An upper bound on the prompt's tokens (cached and uncached together). */
	max_input_tokens: number;
	/** The request's `max_tokens` (thinking and text together). */
	max_output_tokens: number;
}

export interface ModelUsage {
	model: string;
	input_tokens: number;
	output_tokens: number;
	cache_creation_input_tokens: number;
	cache_read_input_tokens: number;
}

/** A token count a response may report: a finite, non-negative (safe) integer. */
export function isTokenCount(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Every count of a usage is a token count; otherwise the usage is unreadable. */
export function isReadableUsage(usage: {
	input_tokens?: unknown;
	output_tokens?: unknown;
	cache_creation_input_tokens?: unknown;
	cache_read_input_tokens?: unknown;
}): boolean {
	return (
		isTokenCount(usage.input_tokens) &&
		isTokenCount(usage.output_tokens) &&
		isTokenCount(usage.cache_creation_input_tokens) &&
		isTokenCount(usage.cache_read_input_tokens)
	);
}

export type SpendOutcome =
	| { kind: "usage"; usage: ModelUsage }
	/** Billing unknown: charged at the estimate. */
	| { kind: "unknown"; estimate: RequestEstimate }
	/** The provider answered with an error status: not billed. */
	| { kind: "not_billed" };

export interface SpendGuard {
	beforeRequest(role: SpendRole, estimate: RequestEstimate): void;
	afterRequest(role: SpendRole, outcome: SpendOutcome): void;
}

/** Thrown by `SpendGuard.beforeRequest`: the request was not sent. */
export class SpendRefused extends Error {
	constructor(message: string) {
		super(message);
		this.name = "SpendRefused";
	}
}

/** A guard that never refuses and records nothing (stand-ins, dry runs). */
export const NO_SPEND_GUARD: SpendGuard = {
	beforeRequest() {},
	afterRequest() {},
};

/**
 * The shape of one request a provider would send, for `--live --dry-run`: names and sizes only,
 * never content and never a key.
 */
export interface RequestShape {
	role: SpendRole;
	model: string;
	/** Top-level body parameter names, sorted. */
	parameters: string[];
	max_tokens: number;
	thinking: string;
	effort: string;
	output_format: string;
	system_blocks: number;
	cache_breakpoints: number;
	messages: number;
	/** The conservative prompt-size bound the budget check uses. */
	max_input_tokens: number;
}
