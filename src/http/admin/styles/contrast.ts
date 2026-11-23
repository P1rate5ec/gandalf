/**
 * WCAG 2.x contrast for the inspection UI's token pairs. Pure arithmetic: nothing here is
 * served; the unit test asserts every declared pair meets its minimum (4.5:1 for text, 3:1
 * for large headings and the rims that carry meaning, such as the focus ring).
 */
import { LAYERS, PALETTE } from "./tokens.js";

interface Rgba {
	r: number;
	g: number;
	b: number;
	a: number;
}

export function parseColour(value: string): Rgba {
	const hex = /^#([0-9a-f]{6})$/i.exec(value.trim());
	if (hex) {
		const n = Number.parseInt(hex[1] ?? "0", 16);
		return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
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

/**
 * The surfaces text actually sits on, as opaque colours. Glass panels are translucent over
 * the obsidian page; the worst case for light text is the lightest point (the sheen at the
 * top edge of a panel, plus a hovered row).
 */
const glass = over(LAYERS.glassBase, PALETTE.obsidian);
const glassTop = over(LAYERS.glassSheen, glass);
const glassHover = over(LAYERS.rowHover, glassTop);
const SURFACES = {
	obsidian: PALETTE.obsidian,
	glass: glassTop,
	glassHover,
	steel: PALETTE.steel,
	rail: over(LAYERS.railTop, PALETTE.obsidian),
	headBar: over(LAYERS.headBar, PALETTE.obsidian),
	mintPill: over(LAYERS.pulseTint, glassTop),
	copperPill: over(LAYERS.emberTint, glassTop),
	dangerPill: over(LAYERS.dangerTint, glassTop),
	mintBubble: over("rgba(228, 245, 122, 0.075)", glassTop),
	/** A metric chip (white at 2%) on the lightest bubble it sits in. */
	chipOnMint: over(
		"rgba(255, 255, 255, 0.02)",
		over("rgba(228, 245, 122, 0.075)", glassTop),
	),
	chipOnSteel: over("rgba(255, 255, 255, 0.02)", PALETTE.steel),
} as const;

/** The print sheet's colours (styles/print.ts writes the same literals). */
const PRINT = {
	text: "#111111",
	muted: "#444444",
	paper: "#FFFFFF",
	headRow: "#F0F0F0",
} as const;

interface ContrastPair {
	name: string;
	fg: string;
	bg: string;
	kind: "text" | "large" | "rim";
	min: 4.5 | 3;
}

const text = (name: string, fg: string, bg: string): ContrastPair => ({
	name,
	fg,
	bg,
	kind: "text",
	min: 4.5,
});

/** Every text colour on every surface the stylesheet puts it on, plus the meaningful rims. */
export const CONTRAST_PAIRS: readonly ContrastPair[] = [
	text("bone on obsidian (headings, links)", PALETTE.bone, SURFACES.obsidian),
	text("bone on glass (cell text, bubbles)", PALETTE.bone, SURFACES.glassHover),
	text("bone-2 on glass (facts)", PALETTE.bone2, SURFACES.glassHover),
	text("body on glass (table cells)", PALETTE.body, SURFACES.glassHover),
	text("body on obsidian (page copy)", PALETTE.body, SURFACES.obsidian),
	text(
		"mist on glass (labels, captions, headers)",
		PALETTE.mist,
		SURFACES.glassHover,
	),
	text("mist on obsidian (lede, eyebrows)", PALETTE.mist, SURFACES.obsidian),
	text(
		"mist on steel (neutral pill, caller meta)",
		PALETTE.mist,
		SURFACES.steel,
	),
	text("mist on rail (nav items)", PALETTE.mist, SURFACES.rail),
	text("mist on sticky table header", PALETTE.mist, SURFACES.headBar),
	text("bone on steel (caller bubble)", PALETTE.bone, SURFACES.steel),
	text("bone on mint bubble (assistant)", PALETTE.bone, SURFACES.mintBubble),
	text(
		"mint on mint bubble (assistant label)",
		PALETTE.pulse,
		SURFACES.mintBubble,
	),
	text("mint pill text", PALETTE.pulse, SURFACES.mintPill),
	text("copper pill text", PALETTE.ember, SURFACES.copperPill),
	text("danger pill text", PALETTE.danger, SURFACES.dangerPill),
	text("bone-2 on copper note", PALETTE.bone2, SURFACES.copperPill),
	text("obsidian on bone (primary button)", PALETTE.obsidian, PALETTE.bone),
	text(
		"mist on metric chip (assistant bubble)",
		PALETTE.mist,
		SURFACES.chipOnMint,
	),
	text(
		"mist on metric chip (caller bubble)",
		PALETTE.mist,
		SURFACES.chipOnSteel,
	),
	text("mist on phone card (cell labels)", PALETTE.mist, SURFACES.glassHover),
	// Print (styles/print.ts): dark on white paper; the header row on light grey.
	text("print text on white", PRINT.text, PRINT.paper),
	text("print muted text on white", PRINT.muted, PRINT.paper),
	text("print header text on grey", PRINT.text, PRINT.headRow),
	text("print pill text on white (no tint)", PRINT.text, PRINT.paper),
	{
		name: "focus ring mint on obsidian",
		fg: PALETTE.pulse,
		bg: SURFACES.obsidian,
		kind: "rim",
		min: 3,
	},
	{
		name: "focus ring mint on glass",
		fg: PALETTE.pulse,
		bg: SURFACES.glassHover,
		kind: "rim",
		min: 3,
	},
	{
		name: "active nav rim mint on rail",
		fg: PALETTE.pulse,
		bg: SURFACES.rail,
		kind: "rim",
		min: 3,
	},
	{
		name: "copper stat rim on glass",
		fg: PALETTE.ember,
		bg: SURFACES.glass,
		kind: "rim",
		min: 3,
	},
	{
		name: "stat numerals bone on glass (large)",
		fg: PALETTE.bone,
		bg: SURFACES.glass,
		kind: "large",
		min: 3,
	},
];
