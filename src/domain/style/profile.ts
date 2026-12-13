import { z } from "zod";
import type { Features } from "./extract.js";
import { holdsPersonal } from "./personal.js";
import { inVocabulary } from "./vocabulary.js";

/*
 * The owner's writing style: what was learned from his own messages, what he set himself, and the
 * two put together. Learned by counting (D-155): an edit he made counts three, a sample he pasted
 * two, a message he approved as written one. Nothing is learned from fewer than three messages.
 */

export const SOURCES = ["approved", "edited", "sample"] as const;
export type Source = (typeof SOURCES)[number];
export const WEIGHT: Readonly<Record<Source, number>> = {
	approved: 1,
	edited: 3,
	sample: 2,
};
/** Fewer messages than this teach nothing yet. */
export const MIN_OBSERVATIONS = 3;

export interface Observation {
	readonly source: Source;
	readonly features: Features;
	/** From an edit only: the common words he took out and put in. */
	readonly removed: readonly string[];
	readonly added: readonly string[];
}

export const FORMALITY = ["casual", "neutral", "formal"] as const;
export const LENGTHS = ["short", "medium", "long"] as const;
export const EMOJI = ["never", "sometimes", "often"] as const;
export type Formality = (typeof FORMALITY)[number];
export type Length = (typeof LENGTHS)[number];
export type EmojiUse = (typeof EMOJI)[number];

/** Each part of a style; null greeting or sign-off means "none". */
export interface StyleParts {
	readonly greeting: string | null;
	readonly sign_off: string | null;
	readonly formality: Formality;
	readonly length: Length;
	readonly emoji: EmojiUse;
	readonly phrases: readonly string[];
	readonly avoid: readonly string[];
}

/** What was learned: a part is undefined when there is not enough to say. */
export type Learned = { readonly [K in keyof StyleParts]?: StyleParts[K] };

export interface Evidence {
	readonly approved: number;
	readonly edited: number;
	readonly samples: number;
}

const short = (max: number) =>
	z
		.string()
		.trim()
		.max(max)
		.refine((s) => !/\p{Cc}/u.test(s), "no control characters")
		.refine(
			(s) => !holdsPersonal(s),
			"no numbers, addresses, links or card numbers",
		);

/** A greeting may hold {name}, where the customer's first name goes. */
const greeting = short(40).refine(
	(s) => !/[{}]/.test(s.replace(/\{name\}/g, "")),
	"only {name} may be in braces",
);
const word = z
	.string()
	.trim()
	.toLowerCase()
	.min(2)
	.max(30)
	.regex(/^[\p{L}][\p{L}' -]*$/u, "letters only");

/** What the owner set himself; a part left out is learned (or not used). */
export const overridesSchema = z.strictObject({
	greeting: greeting.nullable().optional(),
	sign_off: short(60)
		.refine((s) => !/[{}]/.test(s), "no braces")
		.nullable()
		.optional(),
	formality: z.enum(FORMALITY).optional(),
	length: z.enum(LENGTHS).optional(),
	emoji: z.enum(EMOJI).optional(),
	phrases: z
		.array(short(40).pipe(z.string().min(2)))
		.max(12)
		.optional(),
	avoid: z.array(word).max(20).optional(),
});
export type Overrides = z.infer<typeof overridesSchema>;

function mode<T>(votes: Map<T, number>): [T, number] | undefined {
	let best: [T, number] | undefined;
	for (const entry of votes)
		if (best === undefined || entry[1] > best[1]) best = entry;
	return best;
}

function vote<T>(map: Map<T, number>, key: T, weight: number) {
	map.set(key, (map.get(key) ?? 0) + weight);
}

/** Words of the length labels: about how many words he writes. */
export const LENGTH_WORDS: Readonly<Record<Length, number>> = {
	short: 25,
	medium: 70,
	long: 150,
};

export function lengthOf(words: number): Length {
	return words <= LENGTH_WORDS.short
		? "short"
		: words <= LENGTH_WORDS.medium
			? "medium"
			: "long";
}

export function evidenceOf(observations: readonly Observation[]): Evidence {
	return {
		approved: observations.filter((o) => o.source === "approved").length,
		edited: observations.filter((o) => o.source === "edited").length,
		samples: observations.filter((o) => o.source === "sample").length,
	};
}

/** The style the messages show; empty until there are at least MIN_OBSERVATIONS. */
export function learn(observations: readonly Observation[]): Learned {
	if (observations.length < MIN_OBSERVATIONS) return {};
	const greetings = new Map<string | null, number>();
	const signOffs = new Map<string | null, number>();
	const tone = new Map<Formality, number>();
	const emoji = { with: 0, total: 0 };
	const phraseVotes = new Map<string, { weight: number; messages: number }>();
	const removed = new Map<string, { weight: number; edits: number }>();
	const usedByHim = new Set<string>();
	const lengths: { words: number; weight: number }[] = [];
	for (const o of observations) {
		const w = WEIGHT[o.source];
		const f = o.features;
		vote(greetings, f.greeting, w);
		vote(signOffs, f.sign_off, w);
		vote(
			tone,
			f.casual > f.formal
				? "casual"
				: f.formal > f.casual
					? "formal"
					: "neutral",
			w,
		);
		emoji.total += w;
		if (f.emoji > 0) emoji.with += w;
		lengths.push({ words: f.words, weight: w });
		for (const p of f.phrases) {
			const v = phraseVotes.get(p) ?? { weight: 0, messages: 0 };
			phraseVotes.set(p, { weight: v.weight + w, messages: v.messages + 1 });
		}
		for (const u of f.used) usedByHim.add(u);
		for (const r of o.removed) {
			if (!inVocabulary(r)) continue;
			const v = removed.get(r) ?? { weight: 0, edits: 0 };
			removed.set(r, { weight: v.weight + w, edits: v.edits + 1 });
		}
	}
	lengths.sort((a, b) => a.words - b.words);
	const half = lengths.reduce((s, l) => s + l.weight, 0) / 2;
	let seen = 0;
	let median = 0;
	for (const l of lengths) {
		seen += l.weight;
		median = l.words;
		if (seen >= half) break;
	}
	const share = emoji.total === 0 ? 0 : emoji.with / emoji.total;
	const phrases = [...phraseVotes.entries()]
		.filter(([, v]) => v.messages >= 2)
		.sort(
			(a, b) =>
				b[1].weight - a[1].weight ||
				b[0].split(" ").length - a[0].split(" ").length ||
				a[0].localeCompare(b[0]),
		)
		.map(([p]) => p);
	// A longer phrase that holds a shorter one wins; the shorter is dropped.
	const kept: string[] = [];
	for (const p of phrases) {
		if (kept.length >= 8) break;
		if (kept.some((k) => k.includes(p) || p.includes(k))) continue;
		kept.push(p);
	}
	const avoid = [...removed.entries()]
		.filter(([word, v]) => v.edits >= 2 && !usedByHim.has(word))
		.sort((a, b) => b[1].weight - a[1].weight || a[0].localeCompare(b[0]))
		.slice(0, 10)
		.map(([word]) => word);
	return {
		greeting: mode(greetings)?.[0] ?? null,
		sign_off: mode(signOffs)?.[0] ?? null,
		formality: mode(tone)?.[0] ?? "neutral",
		length: lengthOf(median),
		emoji: share >= 0.5 ? "often" : share >= 0.15 ? "sometimes" : "never",
		phrases: kept,
		avoid,
	};
}

/** What is used: what he set, else what was learned, else nothing (no greeting, neutral, ...). */
export function effective(learned: Learned, overrides: Overrides): StyleParts {
	const pick = <K extends keyof StyleParts>(
		key: K,
		fallback: StyleParts[K],
	): StyleParts[K] =>
		((overrides[key] !== undefined
			? overrides[key]
			: learned[key]) as StyleParts[K]) ?? fallback;
	const text = (value: string | null | undefined) =>
		value === undefined || value === null || value.trim() === ""
			? null
			: value.trim();
	return {
		greeting: text(pick("greeting", null)),
		sign_off: text(pick("sign_off", null)),
		formality: pick("formality", "neutral"),
		length: pick("length", "medium"),
		emoji: pick("emoji", "never"),
		phrases: pick("phrases", []),
		avoid: pick("avoid", []),
	};
}
