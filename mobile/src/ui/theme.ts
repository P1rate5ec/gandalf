import { Platform, useColorScheme } from "react-native";

// Gandalf's design system (D-170, palette D-171, docs/mobile/design.md). Dark first: a true-black
// canvas, grey surfaces a step lighter and white ink, nothing but black, white and greys for the accent;
// only meaning (urgent, done) keeps a soft, desaturated tint. Light follows the phone: a warm beige canvas,
// white cards, near-black ink and soft pastels (peach for what needs the owner, sage for good, blush for
// urgent). No amber anywhere. Every text pair meets WCAG AA (checked in src/__tests__/a11y.test.tsx and
// src/__tests__/palette.test.tsx).

export type Palette = {
	scheme: "light" | "dark";
	/** The canvas. */
	bg: string;
	/** Elevated surface: grouped rows, cards, sheets, the composer. */
	card: string;
	/** A second step up: pressed rows, fields, code blocks. */
	cardAlt: string;
	/** Hairline borders around surfaces that need one (fields, secondary buttons). */
	border: string;
	/** Hairline between rows in a group. */
	separator: string;
	text: string;
	muted: string;
	/** Primary actions (send, main buttons): neutral ink, inverted from the canvas. */
	primary: string;
	onPrimary: string;
	/** Neutral tint behind icons and selected things. */
	primarySoft: string;
	/** The one accent: white in dark, soft peach in light. Use sparingly. */
	accent: string;
	onAccent: string;
	accentSoft: string;
	/** The accent as text or an icon on the canvas or a surface (darker in light mode for contrast). */
	accentInk: string;
	danger: string;
	onDanger: string;
	dangerSoft: string;
	good: string;
	onGood: string;
	goodSoft: string;
	bubbleIn: string;
	bubbleOut: string;
	onBubbleOut: string;
	tabBar: string;
	/** The quiet simulation pill. */
	sim: string;
	onSim: string;
	/** Dims what is behind a sheet or the drawer. */
	scrim: string;
	/** Bars in a chart, on a card (3:1 or better against the card: a graphic, not text). */
	chart: string;
	/** A switch's thumb. */
	thumb: string;
};

export const DARK: Palette = {
	scheme: "dark",
	bg: "#000000",
	card: "#121212",
	cardAlt: "#1E1E1E",
	border: "#2C2C2C",
	separator: "#222222",
	text: "#F5F5F5",
	muted: "#A3A3A3",
	primary: "#F5F5F5",
	onPrimary: "#000000",
	primarySoft: "#222222",
	accent: "#F5F5F5",
	onAccent: "#000000",
	accentSoft: "#262626",
	accentInk: "#FFFFFF",
	danger: "#F2A8A8",
	onDanger: "#1F0707",
	dangerSoft: "#2A1717",
	good: "#A9D8B8",
	onGood: "#08170D",
	goodSoft: "#14231A",
	bubbleIn: "#121212",
	bubbleOut: "#222222",
	onBubbleOut: "#F5F5F5",
	tabBar: "#000000",
	sim: "#161616",
	onSim: "#BDBDBD",
	scrim: "rgba(0,0,0,0.7)",
	chart: "#D6D6D6",
	thumb: "#FFFFFF",
};

export const LIGHT: Palette = {
	scheme: "light",
	bg: "#F6F0E6",
	card: "#FFFFFF",
	cardAlt: "#EFE7DA",
	border: "#E0D5C3",
	separator: "#EAE1D2",
	text: "#1C1917",
	muted: "#665D54",
	primary: "#1C1917",
	onPrimary: "#FFFFFF",
	primarySoft: "#F2EBE0",
	accent: "#F6CBA8",
	onAccent: "#3B2416",
	accentSoft: "#FBE8D9",
	accentInk: "#8A4524",
	danger: "#A63A3A",
	onDanger: "#FFFFFF",
	dangerSoft: "#F9E0DE",
	good: "#2E6A44",
	onGood: "#FFFFFF",
	goodSoft: "#E0EEDF",
	bubbleIn: "#FFFFFF",
	bubbleOut: "#ECE3D5",
	onBubbleOut: "#1C1917",
	tabBar: "#FFFFFF",
	sim: "#ECE3D5",
	onSim: "#4A4239",
	scrim: "rgba(28,25,23,0.35)",
	chart: "#6F8F79",
	thumb: "#FFFFFF",
};

/** Dark first: the light palette only when the phone says light. */
export function paletteFor(scheme: string | null | undefined): Palette {
	return scheme === "light" ? LIGHT : DARK;
}

/** The web preview's switch draws its thumb from its own prop; spread this on a Switch beside `thumbColor`. */
export function webThumb(t: Palette): Record<string, string> {
	return Platform.OS === "web" ? { activeThumbColor: t.thumb } : {};
}

export function useTheme(): Palette {
	return paletteFor(useColorScheme());
}

/** 8-point spacing, with 4 and 12 as half steps. */
export const space = { xs: 4, s: 8, m: 12, l: 16, xl: 24, xxl: 32, xxxl: 48 } as const;
export const radius = { s: 12, m: 18, l: 26, pill: 999 } as const;
/** Minimum tap target (Apple HIG 44 pt; we go bigger for gloves and one hand). */
export const TAP = 52;

/** Large, comfortable type. Every size follows the phone's text-size setting. */
export const type = {
	display: { fontSize: 34, lineHeight: 41, fontWeight: "700" as const, letterSpacing: -0.6 },
	hero: { fontSize: 30, lineHeight: 36, fontWeight: "700" as const, letterSpacing: -0.4 },
	title: { fontSize: 22, lineHeight: 28, fontWeight: "600" as const, letterSpacing: -0.2 },
	heading: { fontSize: 17, lineHeight: 23, fontWeight: "600" as const },
	body: { fontSize: 17, lineHeight: 25 },
	small: { fontSize: 15, lineHeight: 20 },
	tiny: { fontSize: 13, lineHeight: 17, fontWeight: "600" as const, letterSpacing: 0.3 },
};
