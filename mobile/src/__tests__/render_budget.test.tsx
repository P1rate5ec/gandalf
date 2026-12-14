// Render counts (D-172): how much of each busy screen React renders again on a poll tick, a pull to
// refresh and typing, measured with React's <Profiler> and counters on the shared leaf components.
// With PERF_OUT=<file> the numbers are also written as JSON (docs/mobile/performance.md).
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { writeFileSync } from "node:fs";
import { createElement, Profiler, type ComponentType, type ReactElement } from "react";
import { AppState } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { MockGandalf } from "../api/mock";
import { withManyRows } from "../api/mockBulk";
import type { GandalfApi } from "../api/types";
import { FieldProvider } from "../offline/FieldContext";
import CallsScreen from "../screens/CallsScreen";
import ContactsScreen from "../screens/ContactsScreen";
import HomeScreen from "../screens/HomeScreen";
import InboxScreen from "../screens/InboxScreen";
import JobsScreen from "../screens/JobsScreen";
import TodayScreen from "../screens/TodayScreen";
import { type ChatMsg, ChatProvider, useChats } from "../session/ChatContext";
import { LiveProvider } from "../session/LiveContext";
import { SessionProvider } from "../session/SessionContext";
import { PAIRING } from "./helpers";

jest.mock("expo-router", () => {
	const h = jest.requireActual("./helpers");
	return { useRouter: () => h.router, useLocalSearchParams: () => h.params, useFocusEffect: () => {} };
});

/** Renders of the shared leaves since the last reset: every visible word goes through Txt. */
const counts: Record<string, number> = {};
jest.mock("../ui/components", () => {
	const actual = jest.requireActual("../ui/components");
	const { createElement: h } = jest.requireActual("react");
	const wrap = (name: string) => {
		const C = actual[name];
		const Counted = (props: object) => {
			counts[name] = (counts[name] ?? 0) + 1;
			return h(C, props);
		};
		Counted.displayName = `Counted(${name})`;
		return Counted;
	};
	return { ...actual, Txt: wrap("Txt"), Row: wrap("Row"), Icon: wrap("Icon"), Pill: wrap("Pill") };
});

// The preset's AppState mock reports no state; the app polls only while it is in the foreground.
(AppState as unknown as { currentState: string }).currentState = "active";

const ROWS = Number(process.env.PERF_ROWS ?? 200);
const CHAT = 60;
const POLL_MS = 40;
const NOW = new Date("2026-12-14T15:00:00Z");

type Measure = { commits: number; ms: number; txt: number; row: number; icon: number; pill: number };
const results: Record<string, Record<string, Measure>> = {};

let commits = 0;
let ms = 0;
function reset() {
	commits = 0;
	ms = 0;
	for (const k of Object.keys(counts)) counts[k] = 0;
}
function snapshot(): Measure {
	return { commits, ms: Math.round(ms * 10) / 10, txt: counts.Txt ?? 0, row: counts.Row ?? 0, icon: counts.Icon ?? 0, pill: counts.Pill ?? 0 };
}
function record(screenName: string, scenario: string): Measure {
	const m = snapshot();
	results[screenName] ??= {};
	results[screenName][scenario] = m;
	return m;
}

const wait = (msTotal: number) => act(async () => new Promise((r) => setTimeout(r, msTotal)));

let chats: ReturnType<typeof useChats> | null = null;
function ChatProbe() {
	chats = useChats();
	return null;
}

function mockApi(): { api: GandalfApi; mock: MockGandalf } {
	const mock = new MockGandalf({ delayMs: 0, now: () => NOW });
	return { mock, api: withManyRows(mock, () => ROWS) };
}

/** Something happened on the computer that changes none of these lists: the next poll bumps `tick`. */
function nudge(mock: MockGandalf) {
	(mock as unknown as { state: { lastEvent: number } }).state.lastEvent += 1;
}

async function mount(ui: ReactElement, api: GandalfApi) {
	const tree = (
		<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 393, height: 852 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } }}>
			<SessionProvider api={api} initialPairing={PAIRING} mock={false}>
				<LiveProvider pollMs={POLL_MS}>
					<FieldProvider everyMs={60_000}>
						<ChatProvider>
							<ChatProbe />
							<Profiler
								id="screen"
								onRender={(_id, _phase, actual) => {
									commits += 1;
									ms += actual;
								}}
							>
								{ui}
							</Profiler>
						</ChatProvider>
					</FieldProvider>
				</LiveProvider>
			</SessionProvider>
		</SafeAreaProvider>
	);
	const r = await render(tree);
	await wait(150);
	return r;
}

async function pollTick(name: string, mock: MockGandalf): Promise<Measure> {
	reset();
	nudge(mock);
	await wait(POLL_MS * 4);
	return record(name, "poll tick");
}

type HostNode = { props: Record<string, unknown>; children?: (HostNode | string)[] };
/** The first prop `name` on a host element at or below `n` (the scroller's pull-to-refresh control). */
function findProp(n: HostNode | string, name: string): unknown {
	if (typeof n === "string") return null;
	const v = n.props[name];
	if (v) return v;
	for (const c of n.children ?? []) {
		const f = findProp(c, name);
		if (f) return f;
	}
	return null;
}

async function pullToRefresh(name: string): Promise<Measure> {
	reset();
	const control = findProp(screen.root as unknown as HostNode, "refreshControl") as { props: { onRefresh?: () => Promise<void> } } | null;
	const onRefresh = control?.props.onRefresh;
	expect(onRefresh).toBeInstanceOf(Function);
	await act(async () => {
		await onRefresh!();
	});
	await wait(20);
	return record(name, "refresh");
}

const LIST_SCREENS: [string, ComponentType][] = [
	["Inbox", InboxScreen],
	["Jobs", JobsScreen],
	["Contacts", ContactsScreen],
	["Calls", CallsScreen],
	["Today", TodayScreen],
];

afterAll(() => {
	const out = process.env.PERF_OUT;
	if (out) writeFileSync(out, `${JSON.stringify({ rows: ROWS, chat: CHAT, results }, null, 2)}\n`);
	console.log(
		Object.entries(results)
			.flatMap(([s, sc]) => Object.entries(sc).map(([k, m]) => `${s.padEnd(9)} ${k.padEnd(12)} commits=${m.commits} txt=${m.txt} row=${m.row} icon=${m.icon} pill=${m.pill} ms=${m.ms}`))
			.join("\n"),
	);
});

describe("render counts on the busy screens", () => {
	it.each(LIST_SCREENS)("%s: a poll tick and a pull to refresh", async (name, C) => {
		const { api, mock } = mockApi();
		await mount(createElement(C), api);
		await pollTick(name, mock);
		await pullToRefresh(name);
	});

	it("Contacts: typing in the search box", async () => {
		const { api } = mockApi();
		const { unmount } = await mount(<ContactsScreen />, api);
		reset();
		const box = screen.getByTestId("contacts-search");
		for (const v of ["A", "Av", "Ave", "Aver", "Avery"]) await fireEvent.changeText(box, v);
		record("Contacts", "typing x5");
		await wait(400);
		unmount();
	});

	it("Home: a long chat, then a poll tick, a refresh and typing in the composer", async () => {
		const { api, mock } = mockApi();
		await mount(<HomeScreen pollMs={60_000} />, api);
		const msgs: ChatMsg[] = Array.from({ length: CHAT }, (_, i) => ({
			id: `m${i}`,
			who: i % 2 ? "gandalf" : "me",
			text: i % 2 ? `Here is what I found for question ${i}. Two visits today and one invoice is late.` : `Question number ${i}?`,
			...(i % 2 ? { state: "done" as const } : {}),
		}));
		await act(async () => {
			chats!.save({ id: "chat_long", title: "Long chat", msgs });
			chats!.openChat("chat_long");
		});
		await wait(100);
		expect(screen.queryAllByText(/Question number \d+\?/)).toHaveLength(CHAT / 2);
		await pollTick("Home", mock);
		await pullToRefresh("Home");
		reset();
		const box = screen.getByTestId("ask-input");
		const words = "What is late";
		for (let i = 1; i <= 10; i++) await fireEvent.changeText(box, words.slice(0, i));
		record("Home", "typing x10");
	});
});
