// Accessibility pass (D-159): every screen, rendered on the mock computer, is walked for things a
// screen reader or large text would trip on. Contrast of the palettes is checked by numbers.
import { screen, waitFor } from "@testing-library/react-native";
import type { ReactElement } from "react";
import AlertsScreen from "../screens/AlertsScreen";
import ApproveScreen from "../screens/ApproveScreen";
import AskScreen from "../screens/AskScreen";
import AutomationsScreen from "../screens/AutomationsScreen";
import CallScreen from "../screens/CallScreen";
import CallsScreen from "../screens/CallsScreen";
import ContactScreen from "../screens/ContactScreen";
import ContactsScreen from "../screens/ContactsScreen";
import EstimateScreen from "../screens/EstimateScreen";
import EstimatesScreen from "../screens/EstimatesScreen";
import HomeScreen from "../screens/HomeScreen";
import InboxScreen from "../screens/InboxScreen";
import InvoiceScreen from "../screens/InvoiceScreen";
import InvoicesScreen from "../screens/InvoicesScreen";
import JobScreen from "../screens/JobScreen";
import JobsScreen from "../screens/JobsScreen";
import LeadsScreen from "../screens/LeadsScreen";
import MoneyScreen from "../screens/MoneyScreen";
import MoreScreen from "../screens/MoreScreen";
import PairScreen from "../screens/PairScreen";
import SettingsScreen from "../screens/SettingsScreen";
import StockIntakeScreen from "../screens/StockIntakeScreen";
import StockItemScreen from "../screens/StockItemScreen";
import StockRequestsScreen from "../screens/StockRequestsScreen";
import StockScreen from "../screens/StockScreen";
import TasksScreen from "../screens/TasksScreen";
import ThreadScreen from "../screens/ThreadScreen";
import TodayScreen from "../screens/TodayScreen";
import UnansweredScreen from "../screens/UnansweredScreen";
import VisitsScreen from "../screens/VisitsScreen";
import { DrawerPanel } from "../ui/Drawer";
import { RecoveryScreen } from "../ui/Recovery";
import { DARK, LIGHT, type Palette } from "../ui/theme";
import { renderScreen, setParams } from "./helpers";

jest.mock("expo-router", () => {
	const h = jest.requireActual("./helpers");
	return {
		useRouter: () => h.router,
		useLocalSearchParams: () => h.params,
		useFocusEffect: () => {},
	};
});

const U = (n: number) => `7c0f2a1e-5b3d-4e6f-8a9b-${String(n).padStart(12, "0")}`;

const SCREENS: [string, () => ReactElement, Record<string, string>][] = [
	["Home", () => <HomeScreen pollMs={60_000} />, {}],
	["Home as /ask", () => <HomeScreen pollMs={60_000} standalone />, {}],
	["Drawer", () => <DrawerPanel visible onClose={() => {}} onNavigate={() => {}} />, {}],
	["Today", () => <TodayScreen />, {}],
	["Inbox", () => <InboxScreen />, {}],
	["Thread", () => <ThreadScreen />, { contactId: "c_raman" }],
	["Approve", () => <ApproveScreen />, {}],
	["Ask", () => <AskScreen pollMs={60_000} />, {}],
	["More", () => <MoreScreen />, {}],
	["Calls", () => <CallsScreen />, {}],
	["Call", () => <CallScreen />, { id: U(501) }],
	["Contacts", () => <ContactsScreen />, {}],
	["Contact", () => <ContactScreen />, { id: "c_okafor" }],
	["Leads", () => <LeadsScreen />, {}],
	["Jobs", () => <JobsScreen />, {}],
	["Job", () => <JobScreen />, { id: "j_okafor" }],
	["Visits", () => <VisitsScreen />, {}],
	["Tasks", () => <TasksScreen />, {}],
	["Money", () => <MoneyScreen />, {}],
	["Estimates", () => <EstimatesScreen />, {}],
	["Estimate", () => <EstimateScreen />, { id: U(203) }],
	["Invoices", () => <InvoicesScreen />, {}],
	["Invoice", () => <InvoiceScreen />, { id: U(100) }],
	["Stock", () => <StockScreen />, {}],
	["Stock item", () => <StockItemScreen />, { id: U(1103) }],
	["Stock intake", () => <StockIntakeScreen />, {}],
	["Stock requests", () => <StockRequestsScreen />, {}],
	["Unanswered", () => <UnansweredScreen />, {}],
	["Alerts", () => <AlertsScreen />, {}],
	["Automations", () => <AutomationsScreen />, {}],
	["Settings", () => <SettingsScreen />, {}],
	["Pair", () => <PairScreen />, {}],
	["Recovery", () => <RecoveryScreen onRetry={() => {}} />, {}],
];

type Node = { type: unknown; props: Record<string, unknown>; children: (Node | string)[] };

function textOf(n: Node | string): string {
	if (typeof n === "string") return n;
	return (n.children ?? []).map(textOf).join("");
}

function walk(n: Node | string, visit: (n: Node) => void): void {
	if (typeof n === "string") return;
	visit(n);
	for (const c of n.children ?? []) walk(c, visit);
}

/** Every problem on the rendered screen, as short readable lines, and how much was looked at. */
function problems(): { found: string[]; tappables: number; texts: number } {
	const out: string[] = [];
	let tappables = 0;
	let texts = 0;
	walk(screen.root as unknown as Node, (n) => {
		const p = n.props;
		const name = String(p.accessibilityLabel ?? p["aria-label"] ?? "").trim() || textOf(n).trim();
		// Pressable's host view: a press handler, and focusable. A swipe area (the Approve card's pan
		// handlers) is not focusable and has buttons beside it, so it is not counted here.
		const tappable = typeof p.onClick === "function" || (typeof p.onResponderRelease === "function" && p.accessible === true);
		if (tappable) tappables++;
		if (n.type === "Text") texts++;
		if (tappable && p.accessible !== false) {
			if (!p.accessibilityRole && !p.role) out.push(`tappable without a role: "${name.slice(0, 40)}"`);
			if (!name) out.push(`tappable without a name (role ${String(p.accessibilityRole ?? p.role)})`);
		}
		if (n.type === "TextInput") {
			const label = String(p.accessibilityLabel ?? p["aria-label"] ?? "").trim();
			if (!label) out.push(`text field without a label (placeholder "${String(p.placeholder ?? "")}")`);
		}
		// An icon's glyph is drawn as text that must not scale; icons are hidden from screen readers.
		const hidden = p.accessibilityElementsHidden === true || p.importantForAccessibility === "no" || p.importantForAccessibility === "no-hide-descendants";
		if (n.type === "Text" && !hidden) {
			if (p.allowFontScaling === false) out.push(`text that ignores the font size setting: "${name.slice(0, 40)}"`);
			if (typeof p.maxFontSizeMultiplier === "number" && p.maxFontSizeMultiplier > 0 && p.maxFontSizeMultiplier < 2)
				out.push(`text capped below double size: "${name.slice(0, 40)}"`);
		}
	});
	return { found: [...new Set(out)], tappables, texts };
}

describe("every screen: tappables have a role and a name, fields a label, text follows the font size", () => {
	it.each(SCREENS)("%s", async (_name, make, params) => {
		setParams(params);
		await renderScreen(make());
		await waitFor(() => expect(screen.queryByText(/^Loading/)).toBeNull());
		const seen = problems();
		expect(seen.found).toEqual([]);
		// The walk saw the screen: something to tap and something to read.
		expect(seen.tappables).toBeGreaterThan(0);
		expect(seen.texts).toBeGreaterThan(2);
	});
});

// WCAG 2.2 relative luminance and contrast ratio.
function luminance(hex: string): number {
	const v = hex.replace("#", "");
	const [r, g, b] = [0, 2, 4].map((i) => {
		const c = Number.parseInt(v.slice(i, i + 2), 16) / 255;
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
export function contrast(a: string, b: string): number {
	const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
	return (x! + 0.05) / (y! + 0.05);
}

/** Text on its background: 4.5:1 (WCAG AA, normal text). */
const TEXT_PAIRS: [keyof Palette, keyof Palette][] = [
	["text", "bg"],
	["text", "card"],
	["text", "cardAlt"],
	["muted", "bg"],
	["muted", "card"],
	["onPrimary", "primary"],
	["onAccent", "accent"],
	["onDanger", "danger"],
	["onBubbleOut", "bubbleOut"],
	["text", "bubbleIn"],
	["onSim", "sim"],
	["text", "accentSoft"],
	["text", "dangerSoft"],
	["text", "primarySoft"],
	["text", "goodSoft"],
	["primary", "bg"],
	["primary", "card"],
	["danger", "card"],
	["danger", "dangerSoft"],
	["good", "card"],
	// The redesign (D-170): the accent as ink, semantic colours on the canvas, quiet text on surfaces.
	["accentInk", "bg"],
	["accentInk", "card"],
	["accentInk", "primarySoft"],
	["muted", "cardAlt"],
	["onBubbleOut", "bubbleOut"],
	["onGood", "good"],
	["danger", "bg"],
	["good", "bg"],
	["text", "sim"],
	["accentInk", "accentSoft"],
	["good", "goodSoft"],
	["danger", "cardAlt"],
];

describe("contrast (WCAG AA)", () => {
	it.each([
		["light", LIGHT],
		["dark", DARK],
	] as const)("%s palette: every text pair is at least 4.5:1", (_n, p) => {
		const low = TEXT_PAIRS.map(([fg, bg]) => [`${fg} on ${bg}`, Math.round(contrast(p[fg] as string, p[bg] as string) * 100) / 100] as const).filter(
			([, r]) => r < 4.5,
		);
		expect(low).toEqual([]);
	});
});
