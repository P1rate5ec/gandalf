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
