// The palette (D-171): dark is monochrome black and white, light is warm beige and white with soft
// pastels for meaning; no amber is left anywhere in the app's code; every text pair stays at WCAG AA.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DARK, LIGHT, type Palette, paletteFor } from "../ui/theme";

// WCAG 2.2 relative luminance and contrast ratio (as in a11y.test.tsx).
function luminance(hex: string): number {
	const [r, g, b] = rgb(hex).map((v) => {
		const c = v / 255;
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	}) as [number, number, number];
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
	const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m) as [number, number];
	return (x + 0.05) / (y + 0.05);
}

function rgb(hex: string): [number, number, number] {
	const v = hex.replace("#", "");
	return [0, 2, 4].map((i) => Number.parseInt(v.slice(i, i + 2), 16)) as [number, number, number];
}
/** HSL saturation (0..1) and hue (degrees) of a hex colour. */
function hsl(hex: string): { s: number; h: number; l: number } {
	const [r, g, b] = rgb(hex).map((c) => c / 255) as [number, number, number];
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const l = (max + min) / 2;
	const d = max - min;
	if (d === 0) return { s: 0, h: 0, l };
	const s = d / (1 - Math.abs(2 * l - 1));
	let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
	h *= 60;
	if (h < 0) h += 360;
	return { s, h, l };
}
const isGrey = (hex: string) => {
	const [r, g, b] = rgb(hex);
	return r === g && g === b;
};
/** Amber/orange-yellow, saturated: what the old accent (#F2B544) was. */
const isAmber = (hex: string) => {
	const c = hsl(hex);
	return c.h >= 30 && c.h <= 50 && c.s > 0.6 && c.l > 0.35 && c.l < 0.75;
};
const hexes = (p: Palette) => Object.entries(p).filter(([k, v]) => k !== "scheme" && typeof v === "string" && v.startsWith("#")) as [keyof Palette, string][];

describe("dark palette: monochrome black and white", () => {
	it("has a true-black canvas and white ink", () => {
		expect(DARK.bg).toBe("#000000");
		expect(contrast(DARK.text, DARK.bg)).toBeGreaterThan(18);
		expect(paletteFor(null)).toBe(DARK);
	});

	it("is greys only, except the two soft meaning tints (danger, good)", () => {
		const meaning = new Set<keyof Palette>(["danger", "onDanger", "dangerSoft", "good", "onGood", "goodSoft"]);
		const coloured = hexes(DARK).filter(([k, v]) => !meaning.has(k) && !isGrey(v));
		expect(coloured).toEqual([]);
		// The meaning tints are quiet: low saturation on the dark surfaces.
		for (const k of ["dangerSoft", "goodSoft"] as const) expect(hsl(DARK[k]).l).toBeLessThan(0.15);
	});

	it("makes the accent monochrome", () => {
		for (const k of ["accent", "onAccent", "accentSoft", "accentInk"] as const) expect(isGrey(DARK[k])).toBe(true);
	});
});

describe("light palette: warm beige pastel and white", () => {
	it("has a warm cream canvas, white cards and near-black ink", () => {
		const bg = hsl(LIGHT.bg);
		expect(bg.l).toBeGreaterThan(0.9);
		expect(bg.h).toBeGreaterThanOrEqual(25);
		expect(bg.h).toBeLessThanOrEqual(50);
		expect(bg.s).toBeGreaterThan(0.2);
		expect(LIGHT.card).toBe("#FFFFFF");
		expect(contrast(LIGHT.text, LIGHT.bg)).toBeGreaterThan(14);
	});

	it("uses soft pastel tints for status: sage for good, blush for danger, peach for the accent", () => {
		for (const k of ["goodSoft", "dangerSoft", "accentSoft", "accent"] as const) expect(hsl(LIGHT[k]).l).toBeGreaterThan(0.8);
		const good = hsl(LIGHT.goodSoft).h;
		expect(good).toBeGreaterThan(80);
		expect(good).toBeLessThan(160);
		const danger = hsl(LIGHT.dangerSoft).h;
		expect(danger < 20 || danger > 340).toBe(true);
	});
});

describe("no amber is left", () => {
	it.each([
		["dark", DARK],
		["light", LIGHT],
	] as const)("%s palette holds no amber", (_n, p) => {
		expect(hexes(p).filter(([, v]) => isAmber(v))).toEqual([]);
		expect(Object.values(p)).not.toContain("#F2B544");
	});

	it("no screen or component hard-codes a colour: every colour comes from the palette", () => {
		const root = join(__dirname, "..");
		const found: string[] = [];
		const walk = (dir: string) => {
			for (const name of readdirSync(dir)) {
				const path = join(dir, name);
				if (statSync(path).isDirectory()) {
					if (name !== "__tests__") walk(path);
					continue;
				}
				if (!/\.tsx?$/.test(name) || path.endsWith(join("ui", "theme.ts"))) continue;
				const text = readFileSync(path, "utf8");
				for (const m of text.matchAll(/#[0-9A-Fa-f]{6}\b|#[0-9A-Fa-f]{3}\b(?![0-9A-Za-z])|rgba?\(/g)) found.push(`${path.slice(root.length)}: ${m[0]}`);
			}
		};
		walk(root);
		expect(found).toEqual([]);
	});
});

describe("graphics on a card (WCAG 1.4.11, 3:1)", () => {
	it.each([
		["dark", DARK],
		["light", LIGHT],
	] as const)("%s: chart bars and the switch's on track stand out", (_n, p) => {
		expect(contrast(p.chart, p.card)).toBeGreaterThanOrEqual(3);
		expect(contrast(p.good, p.border)).toBeGreaterThanOrEqual(3);
		expect(contrast(p.onAccent, p.accent)).toBeGreaterThanOrEqual(4.5);
	});
});
