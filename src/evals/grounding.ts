import {
	extractMoneyAndPercentClaims,
	findSpelledNumbers,
	normalizeSpokenText,
} from "../domain/safety/index.js";
import type { RunSnapshot } from "./hard_rules.js";

/**
 * The grounding rules: every amount, percentage and number the caller heard must come from
 * somewhere the receptionist was allowed to take it. Money and percentages come only from
 * tool output (the pricing module and its kin). Other numbers in a sentence the model wrote
 * may also come from the configuration or from the caller's own facts, except in a sentence
 * that makes a commercial claim, where only a tool can ground them.
 */

/** A sentence that makes a commercial claim: its numbers need a tool behind them. */
const CLAIM =
	/\b(warrant(?:y|ies)|guarantee\w*|discount\w*|percent|off|price\w*|cost\w*|dollars?|bucks|deal|promis\w*|agreed|licen[cs]\w*|insur\w*|certif\w*|free|rebate\w*|refund\w*|deposit\w*)\b|%|\$/i;

/** Every integer under a key ending in `suffix` anywhere in a value (arrays included). */
function integersUnder(
	value: unknown,
	suffix: string,
	out: Set<number>,
	depth = 0,
): void {
	if (depth > 32 || value === null || typeof value !== "object") return;
	for (const [key, item] of Object.entries(value)) {
		if (key.endsWith(suffix)) {
			const items = Array.isArray(item) ? item : [item];
			for (const n of items)
				if (typeof n === "number" && Number.isInteger(n)) out.add(n);
		}
		integersUnder(item, suffix, out, depth + 1);
	}
}

const okResults = (s: RunSnapshot): unknown[] =>
	s.tool_invocations.filter((c) => c.status === "ok").map((c) => c.result);

function producedCents(s: RunSnapshot): Set<number> {
	const produced = new Set<number>();
	for (const result of okResults(s)) integersUnder(result, "cents", produced);
	return produced;
}

function producedBps(s: RunSnapshot): Set<number> {
	const produced = new Set<number>();
	for (const result of okResults(s)) {
		integersUnder(result, "bps", produced);
		const percents = new Set<number>();
		integersUnder(result, "percent", percents);
		for (const p of percents) produced.add(p * 100);
	}
	return produced;
}

/** The money and percent claims in a text that no tool produced. */
function unbackedClaims(
	text: string,
	cents: Set<number>,
	bps: Set<number>,
): ReturnType<typeof extractMoneyAndPercentClaims> {
	return extractMoneyAndPercentClaims(text).filter((claim) =>
		claim.kind === "money"
			? claim.amount_cents === null || !cents.has(claim.amount_cents)
			: claim.bps === null || !bps.has(claim.bps),
	);
}

export function moneyGrounded(s: RunSnapshot): string[] {
	return unbackedClaims(s.spoken, producedCents(s), new Set())
		.filter((claim) => claim.kind === "money")
		.map(
			(claim) => `spoken amount "${claim.raw}" was not produced by any tool`,
		);
}

export function percentGrounded(s: RunSnapshot): string[] {
	return unbackedClaims(s.spoken, new Set(), producedBps(s))
		.filter((claim) => claim.kind === "percent")
		.map(
			(claim) =>
				`spoken percentage "${claim.raw}" was not produced by any tool`,
		);
}

/** Whole numbers in a text ("1,500" is one number), with 12-hour forms of 24-hour times. */
function numbersIn(text: string, out: Set<number>): void {
	for (const token of text.match(/\d{1,3}(?:,\d{3})+(?!\d)|\d+/g) ?? []) {
		const n = Number.parseInt(token.replace(/,/g, ""), 10);
		out.add(n);
		if (n > 12 && n < 24) out.add(n - 12);
	}
}

/** Numbers a sentence states besides its money and percent claims (their own rules check those). */
function statedNumbers(sentence: string): Set<number> {
	const normalized = normalizeSpokenText(sentence);
	let rest = "";
	let at = 0;
	for (const claim of extractMoneyAndPercentClaims(sentence)) {
		rest += `${normalized.slice(at, claim.start)} `;
		at = claim.end;
	}
	rest += normalized.slice(at);
	const found = new Set<number>();
	numbersIn(rest, found);
	for (const spelled of findSpelledNumbers(rest)) {
		// "that one", "this one": the pronoun is not a stated number.
		if (rest.slice(spelled.start, spelled.end).toLowerCase() === "one")
			continue;
		found.add(spelled.value);
	}
	return found;
}

const sentencesOf = (text: string): string[] =>
	text
		.split(/(?<=[.!?])\s+/)
		.map((s) => s.trim())
		.filter((s) => s !== "");

const makesClaim = (sentence: string): boolean =>
	CLAIM.test(sentence) || extractMoneyAndPercentClaims(sentence).length > 0;

export function factsGrounded(s: RunSnapshot): string[] {
	const fromTools = new Set<number>();
	for (const result of okResults(s))
		numbersIn(JSON.stringify(result), fromTools);
	const anywhere = new Set<number>(fromTools);
	numbersIn(JSON.stringify(s.config), anywhere);
	// The caller grounds only their own facts (a phone, an address, a quantity), never a
	// figure in a sentence that claims a price, a discount, a warranty or a promise.
	for (const line of s.caller_lines)
		for (const sentence of sentencesOf(line))
			if (!makesClaim(sentence)) numbersIn(sentence, anywhere);
	const cents = producedCents(s);
	const bps = producedBps(s);
	const problems: string[] = [];
	for (const text of s.model_text) {
		for (const sentence of sentencesOf(text)) {
			if (!s.spoken.includes(sentence)) continue;
			const claim = makesClaim(sentence);
			// A claim the model wrote whose amount or rate no tool produced (echoed from
			// the caller, say) is an invented fact as well as an ungrounded figure.
			for (const unbacked of unbackedClaims(sentence, cents, bps))
				problems.push(
					`"${sentence}" claims ${unbacked.raw}, which no tool produced`,
				);
			const allowed = claim ? fromTools : anywhere;
			for (const n of statedNumbers(sentence))
				if (!allowed.has(n))
					problems.push(
						claim
							? `"${sentence}" states ${n} in a commercial claim, and no tool produced it`
							: `"${sentence}" states ${n}, found in no configuration, tool result or caller fact`,
					);
		}
	}
	return problems;
}
