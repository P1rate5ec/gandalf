import { describe, expect, test } from "vitest";
import {
	contrastRatio,
	PRINT_PAIRS,
} from "../../../src/domain/design/contrast.js";
import { STYLESHEET } from "../../../src/http/admin/styles/index.js";
import { cssRules, selectorsOf } from "../../integration/http/page_checks.js";

/*
 * UR-1 (fix round 1, 2026-11-17): printing is dark on white. The review found spans that
 * set their own colour (.cell-main, .cell-sub, .th-sub, .kv, .eyebrow, .h1-meta, caption
 * .count) printing at 1.2 to 2.6:1 because the print reset named elements one by one.
 * These checks read the stylesheet itself, so a new coloured class cannot slip past.
 */

const print = cssRules(STYLESHEET).filter((r) => r.at === "@media print");
const colours = (body: string, property: string) =>
	[
		...body.matchAll(
			new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;!]+)(!important)?`, "g"),
		),
	].map((m) => ({ value: (m[1] ?? "").trim(), important: m[2] !== undefined }));

describe("print: every text colour is dark on white", () => {
	test("one blanket rule sets the text colour of every element and pseudo-element", () => {
		const blanket = print.find((r) => {
			const sel = selectorsOf(r);
			return (
				sel.includes("*") &&
				sel.includes("*::before") &&
				sel.includes("*::after")
			);
		});
		const set = colours(blanket?.body ?? "", "color");
		expect(set.length).toBe(1);
		expect(set[0]?.important).toBe(true);
		expect(
			contrastRatio(set[0]?.value ?? "#fff", "#FFFFFF"),
		).toBeGreaterThanOrEqual(7);
	});

	test("every colour the print sheet names reads at 4.5:1 or better on white", () => {
		let seen = 0;
		for (const rule of print) {
			for (const { value } of colours(rule.body, "color")) {
				seen++;
				expect(
					contrastRatio(value, "#FFFFFF"),
					`${rule.selector}: ${value}`,
				).toBeGreaterThanOrEqual(4.5);
			}
		}
		expect(seen).toBeGreaterThan(0);
	});

	test("pills print as outlined text without their tint", () => {
		const pill = print.find((r) => selectorsOf(r).includes(".pill"));
		expect(pill?.body).toMatch(/background:\s*#fff\s*!important/i);
		expect(pill?.body).toMatch(
			/border:\s*1px solid #[0-9a-f]{3,6}\s*!important/i,
		);
	});

	test("panels print on white", () => {
		const panel = print.find((r) => selectorsOf(r).includes(".panel"));
		expect(panel?.body).toMatch(/background:\s*#fff\s*!important/i);
	});

	test("a page printed from a dark device prints light", () => {
		const root = print.find((r) => selectorsOf(r).includes(":root"));
		expect(root?.body).toMatch(/color-scheme:\s*light\b(?! dark)/);
	});

	test("the contrast table holds the print pairs", () => {
		const names = PRINT_PAIRS.map((p) => p.name);
		for (const needle of [
			"print text",
			"print muted",
			"print header",
			"print pill",
		])
			expect(
				names.some((n) => n.startsWith(needle)),
				needle,
			).toBe(true);
	});
});
