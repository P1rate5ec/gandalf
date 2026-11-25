import { describe, expect, test } from "vitest";
import { STYLESHEET } from "../../../src/http/admin/styles/index.js";
import { cssRules } from "../../integration/http/page_checks.js";

/*
 * Motion (UI-02): nothing enters or loops. A hover or a press changes in 125 ms, and not at
 * all when the device asks for less motion.
 */
describe("motion", () => {
	const live = cssRules(STYLESHEET).filter(
		(r) => !(r.at ?? "").includes("prefers-reduced-motion"),
	);

	test("nothing animates on entry; a transition takes 125 ms and stops when asked", () => {
		let transitions = 0;
		for (const r of live) {
			expect(r.body, r.selector).not.toMatch(/animation(-name)?:(?!\s*none)/);
			const t = /transition:\s*([^;]+)/.exec(r.body)?.[1];
			if (t === undefined || t.trim() === "none !important") continue;
			transitions++;
			for (const part of t.split(","))
				if (!/cubic-bezier|^\s*[\d.]+\)?\s*$/.test(part))
					expect(part, r.selector).toContain("var(--duration-fast)");
		}
		expect(transitions).toBeGreaterThan(0);
		const reduced = STYLESHEET.slice(
			STYLESHEET.indexOf("@media (prefers-reduced-motion: reduce)"),
		);
		expect(reduced).toContain("transition-duration: 0.001ms !important");
	});

	test("no keyframes, and nothing moves or hides on hover", () => {
		expect(STYLESHEET).not.toContain("@keyframes");
		for (const r of live) {
			if (r.selector.includes(":hover"))
				expect(r.body, r.selector).not.toMatch(/transform:/);
			expect(r.body, r.selector).not.toMatch(/opacity:\s*0(?![.\d])/);
		}
	});
});
