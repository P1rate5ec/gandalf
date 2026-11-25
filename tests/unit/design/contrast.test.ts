import { describe, expect, test } from "vitest";
import {
	CONTRAST_PAIRS,
	contrastRatio,
	over,
	PRINT_PAIRS,
	pairRatio,
	parseColour,
} from "../../../src/domain/design/contrast.js";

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

	test("eight-digit hex is translucent", () => {
		expect(parseColour("#0000000D").a).toBeCloseTo(0.051, 3);
		expect(parseColour("#ffffff1A")).toMatchObject({ r: 255, g: 255, b: 255 });
	});

	test("what is not a colour is refused, not read as black", () => {
		for (const odd of ["", "#fff", "red", "#12345", "var(--x)"])
			expect(() => parseColour(odd), odd).toThrow(/not a colour/);
	});
});

describe("the declared pairs, in both themes", () => {
	test("the pairs the sheets rely on are declared", () => {
		const names = CONTRAST_PAIRS.map((p) => p.name);
		for (const needle of [
			"primary text on body",
			"secondary text on surface",
			"secondary text on card, hovered",
			"success text on card",
			"error pill",
			"filled button",
			"focus ring",
			"field edge",
		])
			expect(
				names.some((n) => n.includes(needle)),
				needle,
			).toBe(true);
		expect(new Set(names).size).toBe(names.length);
	});

	test.each(
		CONTRAST_PAIRS.flatMap((p) =>
			(["light", "dark"] as const).map(
				(t) => [`${p.name}, ${t}`, p, t] as const,
			),
		),
	)("%s", (_name, pair, theme) => {
		expect(pairRatio(pair, theme)).toBeGreaterThanOrEqual(pair.min);
	});

	test("text needs 4.5, the focus ring and a field's edge 3, disabled text is never a pair", () => {
		for (const p of CONTRAST_PAIRS) {
			expect(p.min === 3, p.name).toBe(/focus|edge/.test(p.name));
			expect(p.fg, p.name).not.toBe("--color-text-disabled");
		}
	});

	test("the print pairs read at 4.5:1 on paper", () => {
		for (const needle of [
			"print text",
			"print muted",
			"print header",
			"print pill",
		])
			expect(
				PRINT_PAIRS.some((p) => p.name.startsWith(needle)),
				needle,
			).toBe(true);
		for (const p of PRINT_PAIRS)
			expect(contrastRatio(p.fg, p.bg), p.name).toBeGreaterThanOrEqual(4.5);
	});
});
