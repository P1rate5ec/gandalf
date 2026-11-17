import { describe, expect, test } from "vitest";
import {
	CONTRAST_PAIRS,
	contrastRatio,
	over,
	parseColour,
} from "../../../src/http/admin/styles/contrast.js";
import { PALETTE } from "../../../src/http/admin/styles/tokens.js";

describe("WCAG contrast arithmetic", () => {
	test("black on white is 21:1 and a colour on itself is 1:1", () => {
		expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
		expect(contrastRatio("#ffffff", "#000000")).toBeCloseTo(21, 5);
		expect(contrastRatio("#94A3B8", "#94A3B8")).toBeCloseTo(1, 5);
	});

	test("a known mid pair", () => {
		// #767676 on white is the classic 4.54:1 edge.
		expect(contrastRatio("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
	});

	test("compositing: transparent over a colour is that colour; opaque wins", () => {
		expect(over("rgba(255,255,255,0)", "#0A0A0F")).toBe("#0a0a0f");
		expect(over("rgba(255,255,255,1)", "#0A0A0F")).toBe("#ffffff");
		expect(over("rgba(255,255,255,0.5)", "#000000")).toBe("#808080");
	});

	test("parses hex and rgba", () => {
		expect(parseColour("#6EE7B7")).toEqual({ r: 110, g: 231, b: 183, a: 1 });
		expect(parseColour("rgba(16, 16, 25, 0.82)")).toEqual({
			r: 16,
			g: 16,
			b: 25,
			a: 0.82,
		});
	});
});

describe("the token pairs the stylesheet uses for text and rims", () => {
	test("there is a declared pair for every text colour on every surface it sits on", () => {
		const names = CONTRAST_PAIRS.map((p) => p.name);
		for (const needle of [
			"bone on obsidian",
			"body on glass",
			"mist on glass",
			"mist on steel",
			"mint pill",
			"copper pill",
			"danger pill",
			"focus ring",
			"metric chip",
			"phone card",
		]) {
			expect(
				names.some((n) => n.includes(needle)),
				needle,
			).toBe(true);
		}
	});

	test.each(CONTRAST_PAIRS.map((p) => [p.name, p] as const))(
		"%s meets its minimum",
		(_name, pair) => {
			const ratio = contrastRatio(pair.fg, pair.bg);
			expect(ratio).toBeGreaterThanOrEqual(pair.min);
		},
	);

	test("body text pairs need 4.5:1, large text and rims 3:1, never less", () => {
		for (const pair of CONTRAST_PAIRS) {
			expect([4.5, 3]).toContain(pair.min);
			if (pair.kind === "text") expect(pair.min, pair.name).toBe(4.5);
		}
	});

	test("haze is never declared as a text colour (it fails 4.5:1 on the page)", () => {
		expect(contrastRatio(PALETTE.haze, PALETTE.obsidian)).toBeLessThan(4.5);
		for (const pair of CONTRAST_PAIRS)
			expect(pair.fg.toLowerCase(), pair.name).not.toBe(
				PALETTE.haze.toLowerCase(),
			);
	});
});
