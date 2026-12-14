import { useColorScheme } from "react-native";

// Gandalf's design system (D-170, docs/mobile/design.md). Dark first: a near-black canvas, elevated
// surfaces a step lighter, neutral ink for primary actions, and one warm lantern-amber accent used
// sparingly (badges, the voice orb, what needs the owner). The light palette is kept and follows the
// phone's setting. Every text pair meets WCAG AA (checked in src/__tests__/a11y.test.tsx).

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
	/** The one accent. Use sparingly. */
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
};

export const DARK: Palette = {
	scheme: "dark",
	bg: "#0B0B0C",
	card: "#17171A",
	cardAlt: "#222226",
	border: "#2E2E33",
	separator: "#26262B",
	text: "#F4F4F5",
	muted: "#A3A3AB",
	primary: "#F4F4F5",
	onPrimary: "#0B0B0C",
	primarySoft: "#26262A",
	accent: "#F2B544",
	onAccent: "#2A1E05",
	accentSoft: "#3A2F17",
	accentInk: "#F2B544",
	danger: "#FF8A80",
	onDanger: "#2B0805",
	dangerSoft: "#3A1D1B",
	good: "#7DD99B",
	onGood: "#0B1F12",
	goodSoft: "#16301F",
	bubbleIn: "#17171A",
	bubbleOut: "#26262A",
	onBubbleOut: "#F4F4F5",
	tabBar: "#0F0F11",
	sim: "#1C1C20",
	onSim: "#C9C9D0",
	scrim: "rgba(0,0,0,0.6)",
};

export const LIGHT: Palette = {
	scheme: "light",
	bg: "#F6F6F7",
	card: "#FFFFFF",
	cardAlt: "#EEEEF1",
	border: "#DCDCE1",
	separator: "#E5E5EA",
	text: "#111113",
	muted: "#5D5D66",
	primary: "#111113",
	onPrimary: "#FFFFFF",
	primarySoft: "#ECECEF",
	accent: "#F2B544",
	onAccent: "#2A1E05",
	accentSoft: "#FCEFD2",
	accentInk: "#835300",
	danger: "#B3261E",
	onDanger: "#FFFFFF",
	dangerSoft: "#FBE4E2",
	good: "#1F7A3F",
	onGood: "#FFFFFF",
	goodSoft: "#E1F2E6",
	bubbleIn: "#FFFFFF",
	bubbleOut: "#E9E9EC",
	onBubbleOut: "#111113",
	tabBar: "#FFFFFF",
	sim: "#ECECEF",
	onSim: "#3F3F46",
	scrim: "rgba(0,0,0,0.35)",
};

/** Dark first: the light palette only when the phone says light. */
export function paletteFor(scheme: string | null | undefined): Palette {
	return scheme === "light" ? LIGHT : DARK;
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
