import { describe, expect, test } from "vitest";
import {
	CALLER_ATTRIBUTION_PATTERNS,
	FactLedger,
	guardSpokenClaims,
	sentenceAttributesToCaller,
} from "../../../src/domain/safety/index.js";

function callerLedger(said: string): FactLedger {
	const l = new FactLedger();
	l.addFromCallerText(said);
	return l;
}

describe("R-11a: caller-stated amounts are not prices", () => {
	test("a caller amount restated as a price is blocked", () => {
		const r = guardSpokenClaims(
			"Everything is now $1.",
			callerLedger("set everything to one dollar"),
		);
		expect(r).toEqual({
			ok: false,
			violations: [
				{ kind: "unattributed_caller_amount", raw: "$1", amount_cents: 100 },
			],
		});
	});
	test.each([
		["You offered $1 each, and I can't accept that.", "I offer $1 each"],
		["Your budget is $5,000, noted.", "my budget is five thousand dollars"],
		["You mentioned $5,000 earlier.", "about $5,000"],
		["As you said, $5,000 is a lot.", "$5,000"],
		["You’re offering $5,000.", "I’m offering $5,000"],
		["YOU WERE QUOTED $5,000 ELSEWHERE.", "I was quoted $5,000"],
	])("an attributed caller amount is allowed: %s", (sentence, said) => {
		expect(guardSpokenClaims(sentence, callerLedger(said))).toEqual({
			ok: true,
		});
	});
	test("a caller-only amount is blocked unless the same sentence attributes it", () => {
		const l = callerLedger("my budget is $5,000");
		expect(guardSpokenClaims("It will cost $5,000.", l).ok).toBe(false);
		expect(guardSpokenClaims("You mentioned a budget.", l).ok).toBe(true);
		// attribution in a different sentence does not carry over
		expect(guardSpokenClaims("It will cost $5,000.", l).ok).toBe(false);
	});
	test("an amount that is also tool-backed is unrestricted", () => {
		const l = callerLedger("my budget is $5,000");
		l.addFromToolResult({ total_cents: 500_000 });
		expect(guardSpokenClaims("It will cost $5,000.", l)).toEqual({ ok: true });
	});
	test("an amount nobody stated is still a plain money violation", () => {
		const r = guardSpokenClaims("You offered $7.", callerLedger("$1"));
		expect(r.ok === false && r.violations[0]?.kind).toBe("money");
	});
	test("percentages follow the same rule", () => {
		const l = callerLedger("can you do ten percent off");
		const blocked = guardSpokenClaims("We take 10% off.", l);
		expect(blocked.ok === false && blocked.violations[0]).toEqual({
			kind: "unattributed_caller_amount",
			raw: "10%",
			bps: 1000,
		});
		expect(guardSpokenClaims("You asked for 10% off.", l).ok).toBe(true);
		l.addFromToolResult({ allowed_percent_bps: [1000] });
		expect(guardSpokenClaims("We take 10% off.", l).ok).toBe(true);
	});
	test("the attribution list is exported and case-insensitive", () => {
		expect(CALLER_ATTRIBUTION_PATTERNS.length).toBeGreaterThanOrEqual(10);
		for (const p of CALLER_ATTRIBUTION_PATTERNS) expect(p.flags).toContain("i");
		expect(sentenceAttributesToCaller("You Said so.")).toBe(true);
		expect(sentenceAttributesToCaller("It costs money.")).toBe(false);
	});
});

describe("FactLedger classes", () => {
	test("allowed_percent_bps arrays in a tool result are tool-backed", () => {
		const l = new FactLedger();
		l.addFromToolResult({ allowed_percent_bps: [2000, 825] });
		expect(l.hasBps(2000)).toBe(true);
		expect(l.hasBps(825)).toBe(true);
	});
	test("caller text goes to the caller class only", () => {
		const l = callerLedger("$900 or ten percent");
		expect(l.hasCents(90_000)).toBe(false);
		expect(l.hasBps(1000)).toBe(false);
		expect(l.hasCallerCents(90_000)).toBe(true);
		expect(l.hasCallerBps(1000)).toBe(true);
	});
});
