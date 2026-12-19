// Render counts (D-172): how much of each busy screen React renders again on a poll tick, a pull to
// refresh and typing, measured with React's <Profiler> and counters on the shared leaf components.
// With PERF_OUT=<file> the numbers are also written as JSON (docs/mobile/performance.md).
//
// The budgets are the guard: a poll that finds nothing new renders no row, one changed row renders
// that row only, and typing renders neither the contact rows nor the chat bubbles. Before D-172 a poll
// tick rendered every row in view (all 200+ on Today) and each letter typed on Home every bubble.

import { writeFileSync } from "node:fs";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { type ComponentType, createElement, Profiler, type ReactElement } from "react";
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
import ThreadScreen from "../screens/ThreadScreen";
import TodayScreen from "../screens/TodayScreen";
import { type ChatMsg, ChatProvider, useChats } from "../session/ChatContext";
import { LiveProvider } from "../session/LiveContext";
import { SessionProvider } from "../session/SessionContext";
import { PAIRING, setParams } from "./helpers";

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

/** One Inbox thread row is 4 to 7 Txt; one Today row 3; a Row-based row renders as 1 Row. */
const ONE_ROW_TXT = 8;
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

/** While on, the first row of each long list reads with changed words (one row changed on the computer). */
let changeFirst = false;
const CHANGE: Record<string, (r: never) => unknown> = {
	inbox: (r: { threads: { last_text: string }[] }) => ({ threads: r.threads.map((x, i) => (i === 0 ? { ...x, last_text: `${x.last_text} (changed)` } : x)) }),
	jobs: (r: { jobs: { title: string }[] }) => ({ jobs: r.jobs.map((x, i) => (i === 0 ? { ...x, title: `${x.title} (changed)` } : x)) }),
	contacts: (r: { contacts: { name: string | null }[] }) => ({ contacts: r.contacts.map((x, i) => (i === 0 ? { ...x, name: `${x.name} (changed)` } : x)) }),
	calls: (r: { calls: { contact: string | null }[]; next_before: string | null }) => ({
		...r,
		calls: r.calls.map((x, i) => (i === 0 ? { ...x, contact: `${x.contact} (changed)` } : x)),
	}),
	today: (r: { needs_you: { title: string; detail: string }[] }) => ({
		...r,
		needs_you: r.needs_you.map((x, i) => (i === 0 ? { ...x, title: `${x.title} (changed)`, detail: `${x.detail} (changed)` } : x)),
	}),
};

function mockApi(): { api: GandalfApi; mock: MockGandalf } {
	const mock = new MockGandalf({ delayMs: 0, now: () => NOW });
	const many = withManyRows(mock, () => ROWS);
	const api = new Proxy(many, {
		get(target, prop, receiver) {
			const value = Reflect.get(target, prop, receiver);
			const change = CHANGE[prop as string];
			if (typeof value !== "function" || !change) return value;
			return async (...args: unknown[]) => {
				const r = await value.apply(target, args);
				return changeFirst ? change(r as never) : r;
			};
		},
	});
	return { mock, api };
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

async function oneRowChanged(name: string, mock: MockGandalf): Promise<Measure> {
	reset();
	changeFirst = true;
	try {
		nudge(mock);
		await wait(POLL_MS * 4);
	} finally {
		changeFirst = false;
	}
	return record(name, "1 row changed");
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
			.flatMap(([s, sc]) =>
				Object.entries(sc).map(
					([k, m]) => `${s.padEnd(9)} ${k.padEnd(12)} commits=${m.commits} txt=${m.txt} row=${m.row} icon=${m.icon} pill=${m.pill} ms=${m.ms}`,
				),
			)
			.join("\n"),
	);
});

describe("render counts on the busy screens", () => {
	it.each(LIST_SCREENS)("%s: opening, a poll tick, one row changed and a pull to refresh", async (name, C) => {
		const { api, mock } = mockApi();
		reset();
		await mount(createElement(C), api);
		record(name, "open");

		const tick = await pollTick(name, mock);
		expect({ txt: tick.txt, row: tick.row, pill: tick.pill, icon: tick.icon }).toEqual({ txt: 0, row: 0, pill: 0, icon: 0 });

		const one = await oneRowChanged(name, mock);
		expect(one.row).toBeLessThanOrEqual(1);
		expect(one.txt).toBeLessThanOrEqual(ONE_ROW_TXT);
		expect(one.row + one.txt).toBeGreaterThan(0);

		const back = await pullToRefresh(name);
		expect(back.row).toBeLessThanOrEqual(1);
		expect(back.txt).toBeLessThanOrEqual(ONE_ROW_TXT);
	});

	it("Contacts: typing in the search box", async () => {
		const { api } = mockApi();
		const { unmount } = await mount(<ContactsScreen />, api);
		reset();
		const box = screen.getByTestId("contacts-search");
		for (const v of ["A", "Av", "Ave", "Aver", "Avery"]) await fireEvent.changeText(box, v);
		expect(record("Contacts", "typing x5").row).toBe(0);
		await wait(400);
		unmount();
	});

	it("Thread: a long conversation, then typing a reply", async () => {
		const { api, mock } = mockApi();
		const th = (
			mock as unknown as {
				state: {
					threads: { contact: { id: string }; items: { id: string; channel: string; direction: string; text: string; at: string; state?: string }[] }[];
				};
			}
		).state.threads.find((x) => x.contact.id === "c_raman")!;
		const old = th.items;
		th.items = [
			...Array.from({ length: CHAT }, (_, i) => ({
				id: `ti_${i}`,
				channel: "sms",
				direction: i % 2 ? "out" : "in",
				text: `Message ${i} about the leak under the bathroom sink.`,
				at: new Date(NOW.getTime() - (CHAT - i) * 600_000).toISOString(),
				...(i % 2 ? { state: "simulated" } : {}),
			})),
			...old,
		];
		setParams({ contactId: "c_raman" });
		try {
			await mount(<ThreadScreen />, api);
			expect(screen.queryAllByText(/Message \d+ about the leak/)).toHaveLength(CHAT);
			expect((await pollTick("Thread", mock)).txt).toBe(0);
			reset();
			const box = screen.getByTestId("thread-reply-words");
			for (const v of ["O", "On", "On ", "On o", "On ou", "On our", "On our w", "On our way"]) await fireEvent.changeText(box, v);
			const typed = record("Thread", "typing x8");
			// The reply box's label and the button's words may render; no message does.
			expect(typed.txt).toBeLessThanOrEqual(8 * 3);
			expect(typed.pill).toBe(0);
		} finally {
			setParams({});
			th.items = old;
		}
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
		expect((await pollTick("Home", mock)).txt).toBe(0);
		expect((await pullToRefresh("Home")).txt).toBe(0);
		reset();
		const box = screen.getByTestId("ask-input");
		const words = "What is late";
		for (let i = 1; i <= 10; i++) await fireEvent.changeText(box, words.slice(0, i));
		const typed = record("Home", "typing x10");
		// The composer itself is not built from Txt: any Txt rendered here is the stream again.
		expect({ txt: typed.txt, pill: typed.pill }).toEqual({ txt: 0, pill: 0 });
	});
});
