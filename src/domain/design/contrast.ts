/**
 * WCAG 2.x contrast for the design tokens. Pure arithmetic: nothing here is served; the unit
 * test asserts that every declared pair meets its minimum in both themes (4.5:1 for text, 3:1
 * for the focus ring and a field's edge).
 */
import { type ColorToken, colorOf, type Theme } from "./tokens.js";

interface Rgba {
	r: number;
	g: number;
	b: number;
	a: number;
}

export function parseColour(value: string): Rgba {
	const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(value.trim());
	if (hex) {
		const n = Number.parseInt(hex[1] ?? "0", 16);
		const a = hex[2] === undefined ? 1 : Number.parseInt(hex[2], 16) / 255;
		return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a };
	}
	const rgba =
		/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(
			value.trim(),
		);
	if (rgba) {
		return {
			r: Number(rgba[1]),
			g: Number(rgba[2]),
			b: Number(rgba[3]),
			a: rgba[4] === undefined ? 1 : Number(rgba[4]),
		};
	}
	throw new Error(`not a colour: ${value}`);
}

const hex2 = (n: number) =>
	Math.round(Math.min(255, Math.max(0, n)))
		.toString(16)
		.padStart(2, "0");

/** `top` (possibly translucent) painted over an opaque `base`; returns opaque hex. */
export function over(top: string, base: string): string {
	const t = parseColour(top);
	const b = parseColour(base);
	const mix = (x: number, y: number) => x * t.a + y * (1 - t.a);
	return `#${hex2(mix(t.r, b.r))}${hex2(mix(t.g, b.g))}${hex2(mix(t.b, b.b))}`;
}

function channel(c: number): number {
	const s = c / 255;
	return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function luminance(value: string): number {
	const { r, g, b } = parseColour(value);
	return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(fg: string, bg: string): number {
	const a = luminance(fg);
	const b = luminance(bg);
	return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

export interface ContrastPair {
	readonly name: string;
	readonly fg: ColorToken;
	/** Layers from the top down; the last one is opaque. */
	readonly bg: readonly ColorToken[];
	readonly min: 4.5 | 3;
}

/** The ratio of a pair in one theme, its translucent layers painted over the last one. */
export function pairRatio(pair: ContrastPair, theme: Theme): number {
	const bg = pair.bg
		.map((token) => colorOf(token, theme))
		.reduceRight((base, layer) => over(layer, base));
	return contrastRatio(over(colorOf(pair.fg, theme), bg), bg);
}

const SURFACES = ["body", "surface", "card"] as const;
const surface = (name: (typeof SURFACES)[number]): ColorToken =>
	`--color-background-${name}`;

const text = (
	name: string,
	fg: ColorToken,
	...bg: ColorToken[]
): ContrastPair => ({ name, fg, bg, min: 4.5 });

const rim = (
	name: string,
	fg: ColorToken,
	...bg: ColorToken[]
): ContrastPair => ({ name, fg, bg, min: 3 });

const READING = [
	["primary text", "--color-text-primary"],
	["secondary text", "--color-text-secondary"],
] as const;
const STATES = ["info", "success", "warning", "error"] as const;

/** Every colour the sheets write, on every surface they put it on. */
export const CONTRAST_PAIRS: readonly ContrastPair[] = [
	...READING.flatMap(([name, fg]) =>
		SURFACES.flatMap((s) => [
			text(`${name} on ${s}`, fg, surface(s)),
			text(`${name} on ${s}, hovered`, fg, "--color-overlay-hover", surface(s)),
		]),
	),
	...SURFACES.map((s) =>
		text(
			`primary text on ${s}, pressed`,
			"--color-text-primary",
			"--color-overlay-pressed",
			surface(s),
		),
	),
	text(
		"primary text on the current place",
		"--color-text-primary",
		"--color-accent-muted",
	),
	text(
		"neutral pill and caller's words on grey",
		"--color-text-gray",
		"--color-background-gray",
	),
	text(
		"primary text on grey",
		"--color-text-primary",
		"--color-background-gray",
	),
	// Status text stands only on a card or a surface (on the page it falls short, C5).
	...STATES.flatMap((s) =>
		(["card", "surface"] as const).map((on) =>
			text(`${s} text on ${on}`, `--color-text-${s}`, surface(on)),
		),
	),
	...STATES.flatMap((s) =>
		SURFACES.map((on) =>
			text(
				`${s} pill on ${on}`,
				`--color-on-${s}-muted`,
				`--color-${s}-muted`,
				surface(on),
			),
		),
	),
	text("filled button", "--color-on-accent", "--color-accent"),
	text("danger button", "--color-on-error", "--color-error"),
	...SURFACES.map((s) =>
		rim(`focus ring on ${s}`, "--color-accent", surface(s)),
	),
	...(["surface", "card"] as const).map((s) =>
		rim(`field edge on ${s}`, "--color-icon-secondary", surface(s)),
	),
];

/** The print sheet's colours (the admin print layer writes the same literals). */
export const PRINT_PAIRS: readonly {
	readonly name: string;
	readonly fg: string;
	readonly bg: string;
}[] = [
	{ name: "print text on white", fg: "#111111", bg: "#FFFFFF" },
	{ name: "print muted text on white", fg: "#444444", bg: "#FFFFFF" },
	{ name: "print header text on grey", fg: "#111111", bg: "#F0F0F0" },
	{ name: "print pill text on white (no tint)", fg: "#111111", bg: "#FFFFFF" },
];
