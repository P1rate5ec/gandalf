import { describe, expect, test } from "vitest";
import { STYLESHEET } from "../../../src/http/admin/styles/index.js";
import {
	type CssRule,
	cssRules,
	selectorsOf,
} from "../../integration/http/page_checks.js";

/*
 * Entry motion for a tool that is navigated all day (refinement round 1, 2026-11-17):
 * the shell (rail, topbar, footer) never animates between pages; only the main content
 * enters, and all of it is done within 420 ms (each item at most 280 ms, at most 140 ms
 * of stagger, rise at most 8px, blur at most 4px). Nothing rests hidden: `opacity: 0`
 * lives only inside a keyframe.
 */

const RULES = cssRules(STYLESHEET);
const REDUCED = "@media (prefers-reduced-motion: reduce)";
const live = RULES.filter(
	(r) => r.at !== REDUCED && !(r.at ?? "").startsWith("@keyframes"),
);
const keyframes = RULES.filter((r) => (r.at ?? "").startsWith("@keyframes"));

function declarations(rule: CssRule, property: string): string[] {
	const out: string[] = [];
	for (const part of rule.body.split(";")) {
		const colon = part.indexOf(":");
		if (colon < 0) continue;
		if (part.slice(0, colon).trim() === property)
			out.push(part.slice(colon + 1).trim());
	}
	return out;
}

/** Milliseconds of each time value in a declaration, in order ("0.28s 40ms" gives [280, 40]). */
function times(value: string): number[] {
	return [...value.matchAll(/(?<![\w-])(\d*\.?\d+)(ms|s)\b/g)].map((m) =>
		m[2] === "s" ? Number(m[1]) * 1000 : Number(m[1]),
	);
}

/** Every animation that runs ("none", as in the print sheet, runs nothing). */
const animated = live.flatMap((rule) =>
	declarations(rule, "animation")
		.filter((value) => !value.startsWith("none"))
		.map((value) => ({ rule, value })),
);

describe("entry motion", () => {
	test("there is entry motion to check, and the one ambient loop is the brand dot", () => {
		expect(animated.length).toBeGreaterThan(0);
		const loops = animated.filter((a) => a.value.includes("infinite"));
		expect(loops.map((a) => a.rule.selector)).toEqual([".brand-mark"]);
	});

	test("only the main content enters; the shell never animates", () => {
		for (const { rule, value } of animated) {
			if (value.includes("infinite")) continue;
			for (const selector of selectorsOf(rule)) {
				expect(selector.startsWith(".stage"), `${selector}: ${value}`).toBe(
					true,
				);
			}
		}
		for (const rule of live) {
			const delays = declarations(rule, "animation-delay");
			if (delays.length === 0) continue;
			for (const selector of selectorsOf(rule))
				expect(selector.startsWith(".stage"), selector).toBe(true);
		}
	});

	test("each item takes at most 280 ms and the stagger at most 140 ms", () => {
		for (const { rule, value } of animated) {
			if (value.includes("infinite")) continue;
			const [duration = 0, delay = 0] = times(value);
			expect(duration, `${rule.selector}: ${value}`).toBeGreaterThan(0);
			expect(duration, `${rule.selector}: ${value}`).toBeLessThanOrEqual(280);
			expect(delay, `${rule.selector}: ${value}`).toBeLessThanOrEqual(140);
		}
		for (const rule of live) {
			for (const value of declarations(rule, "animation-delay")) {
				for (const ms of times(value))
					expect(ms, `${rule.selector}: ${value}`).toBeLessThanOrEqual(140);
			}
		}
	});

	test("the rise is at most 8px and the blur at most 4px", () => {
		for (const step of keyframes) {
			for (const m of step.body.matchAll(/translateY\((-?\d*\.?\d+)px\)/g))
				expect(Math.abs(Number(m[1])), step.body).toBeLessThanOrEqual(8);
			for (const m of step.body.matchAll(/blur\((\d*\.?\d+)px\)/g))
				expect(Number(m[1]), step.body).toBeLessThanOrEqual(4);
		}
	});

	test("nothing rests hidden: opacity 0 appears only inside a keyframe", () => {
		for (const rule of live) {
			expect(rule.body, rule.selector).not.toMatch(/opacity:\s*0(?![.\d])/);
		}
	});

	test("the page-head sweep runs once, on entry", () => {
		const sweep = animated.filter((a) => a.value.startsWith("sweep "));
		expect(sweep.map((a) => a.rule.selector)).toEqual([
			".stage .pagehead::after",
		]);
		expect(STYLESHEET).toContain("@keyframes sweep");
	});
});
