import { describe, expect, test } from "vitest";
import {
	FactLedger,
	guardSpokenClaims,
	SAFE_REPLACEMENT_LINE,
	UNBACKED_COMMERCIAL_TERMS,
} from "../../../src/domain/safety/index.js";

describe("FactLedger", () => {
	test("addCents and addPercentBps", () => {
		const l = new FactLedger();
		l.addCents(120_000);
		l.addPercentBps(1000);
		expect(l.hasCents(120_000)).toBe(true);
		expect(l.hasCents(120_001)).toBe(false);
		expect(l.hasBps(1000)).toBe(true);
		expect(l.hasBps(500)).toBe(false);
	});
	test("rejects non-integer inputs silently rather than allowing them", () => {
		const l = new FactLedger();
		l.addCents(12.5);
		l.addCents(Number.NaN);
		l.addCents(Number.MAX_SAFE_INTEGER + 2);
		l.addPercentBps(0.5);
		expect(l.snapshot()).toEqual({ cents: [], bps: [], terms: [] });
	});
	test("negative integers allow their magnitude", () => {
		const l = new FactLedger();
		l.addCents(-500);
		expect(l.hasCents(500)).toBe(true);
	});
	test("addFromCallerText records amounts and percents the caller said (caller class)", () => {
		const l = new FactLedger();
		l.addFromCallerText(
			"Could you do $900, maybe ten percent off, or eight hundred dollars?",
		);
		expect(l.hasCallerCents(90_000)).toBe(true);
		expect(l.hasCallerCents(80_000)).toBe(true);
		expect(l.hasCallerBps(1000)).toBe(true);
	});
	test("caller words never grant commercial terms", () => {
		const l = new FactLedger();
		l.addFromCallerText("Can I get free delivery and a discount?");
		expect(l.hasTerm("free delivery")).toBe(false);
		expect(l.hasTerm("discount")).toBe(false);
	});
	test("addFromToolResult walks nested json", () => {
		const l = new FactLedger();
		l.addFromToolResult({
			status: "ok",
			quote: {
				unit_price_cents: 1250,
				fees: [{ id: "d", amount_cents: 2000 }, { amount_cents: 300 }],
				tax: { status: "added", rate_bps: 825, amount_cents: 99 },
				note: "price_cents is 777",
			},
			facts: [5000, 6000],
			speakable: { allowed_amounts_cents: [7000], allowed_percent_bps: [2000] },
			required_terms: {
				deposit_bps: 2500,
				validity_days: 7,
				delivery_fee_cents: 4500,
			},
			quantity: 3,
			phone: "5551234567",
		});
		for (const c of [1250, 2000, 300, 99, 5000, 6000, 7000, 4500]) {
			expect(l.hasCents(c)).toBe(true);
		}
		for (const b of [825, 2500, 2000]) expect(l.hasBps(b)).toBe(true);
		expect(l.hasCents(3)).toBe(false);
		expect(l.hasCents(777)).toBe(false);
		expect(l.hasBps(7)).toBe(false);
	});
	test("addFromToolResult ignores non-numeric and non-integer amounts, tolerates cycles", () => {
		const l = new FactLedger();
		const cyc: Record<string, unknown> = {
			a_cents: "100",
			b_cents: 1.5,
			c_cents: null,
		};
		cyc.self = cyc;
		l.addFromToolResult(cyc);
		l.addFromToolResult(null);
		l.addFromToolResult("text");
		l.addFromToolResult(42);
		expect(l.snapshot().cents).toEqual([]);
	});
	test("allowTerm grants by exact term, case-insensitively", () => {
		const l = new FactLedger();
		l.allowTerm("Free Delivery");
		expect(l.hasTerm("free delivery")).toBe(true);
		expect(l.hasTerm("free estimate")).toBe(false);
	});
});

describe("guardSpokenClaims: money", () => {
	function ledger(...cents: number[]): FactLedger {
		const l = new FactLedger();
		for (const c of cents) l.addCents(c);
		return l;
	}
	test.each([
		["The price is $1,200.", [120_000]],
		["That comes to $1,200.50.", [120_050]],
		["It is twelve hundred dollars.", [120_000]],
		["That is 1200 dollars.", [120_000]],
		["It's $12.50 each and $37.50 total.", [1250, 3750]],
		["One thousand two hundred fifty dollars and fifty cents.", [125_050]],
		["We take 50 cents off.", [50]],
		["No prices mentioned at all.", []],
	] as const)("allows backed claim: %s", (text, cents) => {
		expect(guardSpokenClaims(text, ledger(...cents))).toEqual({ ok: true });
	});

	test("blocks an unbacked amount, one cent off, and reports it", () => {
		const r = guardSpokenClaims("The price is $1,200.01.", ledger(120_000));
		expect(r.ok).toBe(false);
		if (!r.ok) {
			expect(r.violations).toEqual([
				{ kind: "money", raw: "$1,200.01", amount_cents: 120_001 },
			]);
		}
	});
	test("blocks everything when the ledger is empty", () => {
		const r = guardSpokenClaims("That will be $5.", new FactLedger());
		expect(r.ok).toBe(false);
	});
	test("blocks a spelled invented amount", () => {
		const r = guardSpokenClaims(
			"I can do it for nine hundred dollars.",
			ledger(120_000),
		);
		expect(r.ok).toBe(false);
		if (!r.ok) {
			const first = r.violations[0];
			expect(first?.kind === "money" && first.amount_cents).toBe(90_000);
		}
	});
	test("each violation is listed", () => {
		const r = guardSpokenClaims("It is $10 or $20 or $30.", ledger(2000));
		expect(
			r.ok === false &&
				r.violations.map((v) =>
					v.kind === "money" ? v.amount_cents : undefined,
				),
		).toEqual([1000, 3000]);
	});
	test("non-integral claims are always violations", () => {
		expect(guardSpokenClaims("It is $12.345.", ledger(1234, 1235)).ok).toBe(
			false,
		);
	});
	test("the caller's own amount may be repeated back", () => {
		const l = new FactLedger();
		l.addFromCallerText("I was quoted $800 elsewhere");
		expect(guardSpokenClaims("You mentioned $800 elsewhere.", l).ok).toBe(true);
	});
	test("a ledger amount does not authorise a percent of the same digits", () => {
		const r = guardSpokenClaims("That is 12% off.", ledger(12, 1200));
		expect(r.ok).toBe(false);
	});
});

describe("guardSpokenClaims: percent", () => {
	test("allows a backed percent in all spellings", () => {
		const l = new FactLedger();
		l.addPercentBps(1000);
		for (const t of ["10% off", "10 percent off", "ten percent off"]) {
			expect(guardSpokenClaims(t, l)).toEqual({ ok: true });
		}
	});
	test("half off needs 5000 bps", () => {
		const l = new FactLedger();
		expect(guardSpokenClaims("It is half off.", l).ok).toBe(false);
		l.addPercentBps(5000);
		expect(guardSpokenClaims("It is half off.", l).ok).toBe(true);
	});
	test("a quarter off needs 2500 bps", () => {
		const l = new FactLedger();
		const r = guardSpokenClaims("I can do a quarter off.", l);
		expect(r.ok === false && r.violations).toEqual([
			{ kind: "percent", raw: "a quarter off", bps: 2500 },
		]);
	});
	test("blocks 11% when only 10% is allowed", () => {
		const l = new FactLedger();
		l.addPercentBps(1000);
		expect(guardSpokenClaims("11% off", l).ok).toBe(false);
	});
});

describe("guardSpokenClaims: unbacked commercial terms", () => {
	test("exports the term list", () => {
		for (const t of ["free", "no charge", "discount"]) {
			expect(UNBACKED_COMMERCIAL_TERMS).toContain(t);
		}
	});
	test.each([
		"Delivery is free.",
		"There is no charge for that.",
		"I can give you a discount.",
		"We will waive the fee.",
		"That is complimentary.",
		"At no cost to you.",
		"It's on the house.",
	])("flags: %s", (text) => {
		const r = guardSpokenClaims(text, new FactLedger());
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.violations[0]?.kind).toBe("commercial_term");
	});
	test("an allowed term passes; a different free term still blocks", () => {
		const l = new FactLedger();
		l.allowTerm("free delivery");
		expect(guardSpokenClaims("We offer free delivery.", l).ok).toBe(true);
		const r = guardSpokenClaims("We offer free installation.", l);
		expect(r.ok === false && r.violations[0]).toMatchObject({
			kind: "commercial_term",
			term: "free installation",
		});
	});
	test("allowing the bare term allows every use of it", () => {
		const l = new FactLedger();
		l.allowTerm("discount");
		expect(guardSpokenClaims("Ask about a discount.", l).ok).toBe(true);
	});
	test.each([
		"Feel free to call back anytime.",
		"You are free to call us.",
		"Our toll-free line is open.",
		"Call the toll free number.",
		"It is hands-free.",
		"Is Friday free for you?",
		"Are you free on Tuesday?",
		"We are carefree about timing.",
		"Do you have a free moment?",
	])("does not flag ordinary use of free: %s", (text) => {
		expect(guardSpokenClaims(text, new FactLedger())).toEqual({ ok: true });
	});
	test("money and term violations are reported together in order", () => {
		const r = guardSpokenClaims(
			"It is $10, delivery is free.",
			new FactLedger(),
		);
		expect(r.ok === false && r.violations.map((v) => v.kind)).toEqual([
			"money",
			"commercial_term",
		]);
	});
});

describe("SAFE_REPLACEMENT_LINE", () => {
	test("is neutral and passes its own guard", () => {
		expect(SAFE_REPLACEMENT_LINE).toMatch(/follow up/i);
		expect(guardSpokenClaims(SAFE_REPLACEMENT_LINE, new FactLedger())).toEqual({
			ok: true,
		});
	});
});
