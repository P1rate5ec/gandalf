import { useColorScheme } from "react-native";

// Gandalf's own look: warm paper and pine green in light, deep slate and sage in dark, with a
// lantern-amber accent for things that need the owner. Text pairs meet WCAG AA contrast.

export type Palette = {
	scheme: "light" | "dark";
	bg: string;
	card: string;
	cardAlt: string;
	border: string;
	text: string;
	muted: string;
	primary: string;
	onPrimary: string;
	primarySoft: string;
	accent: string;
	onAccent: string;
	accentSoft: string;
	danger: string;
	onDanger: string;
	dangerSoft: string;
	good: string;
	goodSoft: string;
	bubbleIn: string;
	bubbleOut: string;
	onBubbleOut: string;
	tabBar: string;
	sim: string;
	onSim: string;
};

export const LIGHT: Palette = {
	scheme: "light",
	bg: "#F5F2EA",
	card: "#FFFFFF",
	cardAlt: "#EEEAE0",
	border: "#DDD7CA",
	text: "#1D1C19",
	muted: "#5E5A51",
	primary: "#1E5E4E",
	onPrimary: "#FFFFFF",
	primarySoft: "#DCEBE5",
	accent: "#F2B544",
	onAccent: "#2A1E05",
	accentSoft: "#FBEBC8",
	danger: "#B3261E",
	onDanger: "#FFFFFF",
	dangerSoft: "#F7DEDB",
	good: "#1F7A3F",
	goodSoft: "#DDF0E2",
	bubbleIn: "#FFFFFF",
	bubbleOut: "#1E5E4E",
	onBubbleOut: "#FFFFFF",
	tabBar: "#FFFFFF",
	sim: "#3B3A6E",
	onSim: "#FFFFFF",
};

export const DARK: Palette = {
	scheme: "dark",
	bg: "#111413",
	card: "#1B201E",
	cardAlt: "#242B28",
	border: "#323A36",
	text: "#F1EEE6",
	muted: "#A9A59B",
	primary: "#6FCBAE",
	onPrimary: "#08211A",
	primarySoft: "#1E3A31",
	accent: "#F2B544",
	onAccent: "#2A1E05",
	accentSoft: "#3D3218",
	danger: "#F2827A",
	onDanger: "#2B0805",
	dangerSoft: "#3E1E1B",
	good: "#7FD69A",
	goodSoft: "#1C3324",
	bubbleIn: "#242B28",
	bubbleOut: "#2C5E50",
	onBubbleOut: "#F1EEE6",
	tabBar: "#161A18",
	sim: "#9C9BE0",
	onSim: "#14133A",
};

export function useTheme(): Palette {
	return useColorScheme() === "dark" ? DARK : LIGHT;
}

export const space = { xs: 4, s: 8, m: 12, l: 16, xl: 24, xxl: 32 } as const;
export const radius = { s: 10, m: 16, l: 22, pill: 999 } as const;
/** Minimum tap target (Apple HIG 44 pt; we go bigger for gloves and one hand). */
export const TAP = 52;

export const type = {
	hero: { fontSize: 30, fontWeight: "700" as const, letterSpacing: -0.4 },
	title: { fontSize: 22, fontWeight: "700" as const, letterSpacing: -0.2 },
	heading: { fontSize: 17, fontWeight: "700" as const },
	body: { fontSize: 17, lineHeight: 24 },
	small: { fontSize: 14, lineHeight: 19 },
	tiny: { fontSize: 12, lineHeight: 16, fontWeight: "600" as const, letterSpacing: 0.4 },
};
