// The redesign (D-170): Home is the conversation, a side drawer replaces the tab bar, what needs the
// owner shows in the stream, and the composer changes with what is happening.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react-native";
import { View } from "react-native";
import { MockGandalf } from "../api/mock";
import type { Today } from "../api/types";
import { CORE_PLACES, drawerPlaces, drawerSections, PINNED_KEYS } from "../lib/drawerMenu";
import { hrefFor } from "../lib/links";
import { MORE_GROUPS, MORE_PLACES } from "../lib/moreMenu";
import { pushHref } from "../lib/push";
import { levelOf } from "../lib/voice";
import HomeScreen, { CHIPS, MORE_SUGGESTIONS, STREAM_APPROVALS } from "../screens/HomeScreen";
import { DrawerPanel } from "../ui/Drawer";
import { DARK, LIGHT, paletteFor } from "../ui/theme";
import { renderScreen, router, setParams } from "./helpers";

jest.mock("expo-router", () => {
	const h = jest.requireActual("./helpers");
	return { useRouter: () => h.router, useLocalSearchParams: () => h.params, useFocusEffect: () => {} };
});

const Audio = jest.requireMock("expo-audio") as {
	__recorder: { uri: string | null; getStatus?: () => { metering?: number } };
};
const Haptics = jest.requireMock("expo-haptics") as { impactAsync: jest.Mock; notificationAsync: jest.Mock };

const U = (n: number) => `7c0f2a1e-5b3d-4e6f-8a9b-${String(n).padStart(12, "0")}`;
const _FOLLOW_UP = `follow_up:${U(804)}`;
const DEPOSIT = `message:${U(802)}`;

beforeEach(() => {
	jest.clearAllMocks();
	setParams({});
});
afterEach(() => {
	delete Audio.__recorder.getStatus;
});

// --- navigation ------------------------------------------------------------------------------

const APP = join(__dirname, "..", "app");

/** Every route file under src/app as a pattern ("/jobs/[id]"), and its Stack name ("jobs/[id]"). */
function routes(): { pattern: string; name: string }[] {
	const out: { pattern: string; name: string }[] = [];
	const walk = (dir: string) => {
		for (const f of readdirSync(dir)) {
			const full = join(dir, f);
			if (statSync(full).isDirectory()) walk(full);
			else if (f.endsWith(".tsx") && !f.startsWith("_")) {
				const name = relative(APP, full).replace(/\.tsx$/, "");
				const pattern = `/${name.replace(/(^|\/)index$/, "")}`.replace(/\/$/, "") || "/";
				out.push({ pattern, name });
			}
		}
	};
	walk(APP);
	return out;
}

/** The route a link opens, or null when no route file serves it. */
function routeFor(href: string): string | null {
	const path = href.split("?")[0]!;
	const parts = path.split("/").filter(Boolean);
	for (const r of routes()) {
		const rp = r.pattern.split("/").filter(Boolean);
		if (rp.length !== parts.length) continue;
		if (rp.every((seg, i) => (seg.startsWith("[") && seg.endsWith("]") ? parts[i]!.length > 0 : seg === parts[i]))) return r.name;
	}
	return null;
}

describe("navigation: the drawer replaces the tab bar", () => {
	it("lists the core three, then the pinned places in Bobby's order, then every other place once", () => {
		const places = drawerPlaces([1, 2]);
		const keys = places.map((p) => p.key);
		expect(keys.slice(0, 3)).toEqual(["today", "inbox", "approvals"]);
		expect(keys.slice(3, 3 + PINNED_KEYS.length)).toEqual([...PINNED_KEYS]);
		// Every place in moreMenu.ts is reachable, and none twice.
		for (const p of MORE_PLACES) expect(keys).toContain(p.key);
		expect(new Set(keys).size).toBe(keys.length);
		expect(keys).toHaveLength(MORE_PLACES.length + CORE_PLACES.length);
	});

	it("shows a place another branch adds to moreMenu.ts without touching the drawer", () => {
		const group = MORE_GROUPS[1]!;
		group.places.push({ key: "warranty", title: "Warranty claims", detail: "x", icon: "shield-outline", href: "/warranty", needs: 2 });
		try {
			expect(drawerPlaces([1, 2]).map((p) => p.key)).toContain("warranty");
			expect(
				drawerSections([1, 2])
					.find((s) => s.title === group.title)
					?.places.map((p) => p.key),
			).toContain("warranty");
		} finally {
			group.places.pop();
		}
	});

	it("follows the computer's versions: a v1-only computer gets only its places; a computer without v1 loses the core", () => {
		const v1 = drawerPlaces([1]).map((p) => p.key);
		expect(v1).toEqual([
			"today",
			"inbox",
			"approvals",
			...MORE_PLACES.filter((p) => p.needs === 1 && (PINNED_KEYS as readonly string[]).includes(p.key)).map((p) => p.key),
			...MORE_PLACES.filter((p) => p.needs === 1 && !(PINNED_KEYS as readonly string[]).includes(p.key)).map((p) => p.key),
		]);
		expect(drawerPlaces([2]).map((p) => p.key)).not.toContain("today");
	});

	it("every place in the drawer opens a screen that exists and is registered behind pairing", () => {
		const layout = readFileSync(join(APP, "_layout.tsx"), "utf8");
		const protectedBlock = layout.slice(layout.indexOf("<Stack.Protected guard={paired}>"), layout.indexOf("<Stack.Protected guard={!paired}>"));
		for (const p of drawerPlaces([1, 2])) {
			const name = routeFor(p.href);
			expect([p.key, name]).toEqual([p.key, expect.any(String)]);
			expect(protectedBlock).toContain(`<Stack.Screen name="${name}" />`);
		}
		// And every route file but pairing is behind pairing.
		for (const r of routes().filter((x) => x.name !== "pair")) expect(protectedBlock).toContain(`<Stack.Screen name="${r.name}" />`);
		expect(routeFor("/")).toBe("index");
	});

	it("deep links and tapped alerts still open the right screens", () => {
		const links: [string, string][] = [
			[hrefFor({ tab: "approve" }), "approve"],
			[hrefFor({ tab: "inbox" }), "inbox"],
			[hrefFor({ tab: "inbox", id: "c_raman" }), "thread/[contactId]"],
			[hrefFor({ tab: "jobs" }), "jobs/index"],
			[hrefFor({ tab: "jobs", id: "j1" }), "jobs/[id]"],
			[hrefFor({ tab: "money" }), "money"],
			[hrefFor({ tab: "money", id: "i1" }), "invoices/[id]"],
			[hrefFor({ tab: "ask" }), "ask"],
			[hrefFor({ tab: "tasks" }), "tasks"],
			[hrefFor({ tab: "alerts" }), "alerts"],
			[hrefFor({ tab: "unanswered" }), "unanswered"],
			[hrefFor({ tab: "somewhere_new" as never }), "index"],
			[pushHref({ link: { tab: "answer", id: U(1) } }), "ask"],
			[pushHref({ link: { tab: "approve", id: DEPOSIT } }), "approve"],
			[pushHref(null), "index"],
		];
		for (const [href, route] of links) expect([href, routeFor(href)]).toEqual([href, route]);
	});

	it("the drawer reaches every place, shows the approvals badge, and closes on the way", async () => {
		const onNavigate = jest.fn();
		const onClose = jest.fn();
		await renderScreen(<DrawerPanel visible onClose={onClose} onNavigate={onNavigate} />);
		expect(await screen.findByLabelText("Approvals, 6 waiting")).toBeTruthy();
		expect(screen.getByTestId("drawer-approvals-badge")).toHaveTextContent("6");
		await waitFor(() => expect(screen.getByTestId("drawer-connections")).toBeTruthy());
		for (const p of drawerPlaces([1, 2])) {
			await fireEvent.press(screen.getByTestId(`drawer-${p.key}`));
			expect(onNavigate).toHaveBeenLastCalledWith(p.href);
		}
		expect(onClose).toHaveBeenCalledTimes(drawerPlaces([1, 2]).length);
		expect(screen.getByTestId("drawer-no-chats")).toBeTruthy();
	});

	it("New chat and Recent: a chat asked on Home is listed and opens again; New chat starts empty", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		await renderScreen(
			<View style={{ flex: 1 }}>
				<HomeScreen pollMs={10} />
				<DrawerPanel visible onClose={() => {}} onNavigate={() => {}} />
			</View>,
			api,
		);
		await fireEvent.press(await screen.findByTestId("chip-check-day"));
		expect(await screen.findByLabelText("You: What does my day look like?")).toBeTruthy();
		const recent = await screen.findByLabelText("Open chat: What does my day look like?");
		await fireEvent.press(screen.getByTestId("drawer-new-chat"));
		await waitFor(() => expect(screen.queryByLabelText("You: What does my day look like?")).toBeNull());
		await fireEvent.press(recent);
		expect(await screen.findByLabelText("You: What does my day look like?")).toBeTruthy();
	});

	it("Home has the menu button and the edge to swipe from", async () => {
		await renderScreen(<HomeScreen pollMs={60_000} />);
		expect(screen.getByLabelText("Open menu")).toBeTruthy();
		expect(screen.getByTestId("drawer-edge", { includeHiddenElements: true })).toBeTruthy();
	});

	it("the /ask page (an alert's answer) has Back instead of the menu", async () => {
		await renderScreen(<HomeScreen pollMs={60_000} standalone />);
		expect(screen.queryByLabelText("Open menu")).toBeNull();
		await fireEvent.press(screen.getByLabelText("Back"));
		expect(router.back).toHaveBeenCalled();
	});
});

// --- the stream ------------------------------------------------------------------------------

/** Where each testID first appears in the rendered tree, in reading order. */
function order(...ids: string[]): number[] {
	const seen: string[] = [];
	const walk = (n: unknown) => {
		if (!n || typeof n !== "object") return;
		if (Array.isArray(n)) return n.forEach(walk);
		const node = n as { props?: { testID?: unknown }; children?: unknown };
		if (typeof node.props?.testID === "string") seen.push(node.props.testID);
		walk(node.children);
	};
	walk(screen.toJSON());
	return ids.map((id) => seen.indexOf(id));
}

describe("Home: the stream", () => {
	it("puts the brief first as Gandalf's message, then what waits for an OK, then what needs you", async () => {
		await renderScreen(<HomeScreen pollMs={60_000} />);
		expect(await screen.findByTestId("brief")).toHaveTextContent(/Okafor kitchen/);
		await screen.findByTestId("home-needs-label");
		await screen.findByTestId("home-approvals-label");
		const [hero = -1, brief = -1, approvals = -1, needs = -1] = order("home-hero", "stream-brief", "home-approvals-label", "home-needs-label");
		expect(hero).toBeGreaterThan(-1);
		expect(brief).toBeGreaterThan(hero);
		expect(approvals).toBeGreaterThan(brief);
		expect(needs).toBeGreaterThan(approvals);
		expect(screen.getByLabelText(/^Gandalf, your brief:/)).toBeTruthy();
		expect(screen.getByText("Simulation: nothing real is sent")).toBeTruthy();
	});

	it("shows needs-you cards with one action each; approvals and the assistant's questions are not doubled", async () => {
		await renderScreen(<HomeScreen pollMs={60_000} />);
		const alert = await screen.findByTestId(`home-need-alert:${U(651)}`);
		expect(within(alert).getByText("Open alert")).toBeTruthy();
		await fireEvent.press(screen.getByTestId(`need-alert:${U(651)}`));
		expect(router.push).toHaveBeenLastCalledWith("/alerts");
		await fireEvent.press(screen.getByTestId(`need-task:${U(601)}`));
		expect(router.push).toHaveBeenLastCalledWith("/tasks");
		expect(screen.queryByTestId("home-need-approvals")).toBeNull();
		expect(screen.queryByTestId(/^home-need-question:/)).toBeNull();
		expect(await screen.findByTestId("assistant-questions")).toBeTruthy();
		// More than fit: the rest are one tap away on Today, and on Approvals.
		await fireEvent.press(screen.getByTestId("home-see-today"));
		expect(router.push).toHaveBeenLastCalledWith("/today");
		await fireEvent.press(screen.getByTestId("home-more-approvals"));
		expect(router.push).toHaveBeenLastCalledWith("/approve");
		expect(screen.getAllByTestId(/^home-approval-/)).toHaveLength(STREAM_APPROVALS);
	});

	it("is calm when there is nothing: the greeting and 'How can I help you today?'", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const quiet: Today = {
			greeting: "Good morning",
			brief: "",
			needs_you: [],
			appointments: [],
			counts: { calls_today: 0, new_leads: 0, approvals: 0, unpaid_invoices: 0 },
		};
		jest.spyOn(api, "today").mockResolvedValue(quiet);
		jest.spyOn(api, "approvals").mockResolvedValue({ approvals: [] });
		jest.spyOn(api, "askQuestions").mockResolvedValue({ questions: [] });
		await renderScreen(<HomeScreen pollMs={60_000} />, api);
		expect(await screen.findByText("Good morning")).toBeTruthy();
		expect(screen.getByText("How can I help you today?")).toBeTruthy();
		expect(screen.queryByTestId("stream-brief")).toBeNull();
		expect(screen.queryByTestId("home-needs-label")).toBeNull();
		expect(screen.getByTestId("home-chips")).toBeTruthy();
	});

	it.each(CHIPS.map((c) => [c.label, c] as const))("the chip %s asks exactly its words", async (_label, c) => {
		const api = new MockGandalf({ delayMs: 0 });
		const ask = jest.spyOn(api, "ask");
		await renderScreen(<HomeScreen pollMs={60_000} />, api);
		await fireEvent.press(await screen.findByTestId(`chip-${c.key}`));
		await waitFor(() => expect(ask).toHaveBeenCalledWith(c.ask, undefined));
		// Once asked, the chips step aside.
		await waitFor(() => expect(screen.queryByTestId("home-chips")).toBeNull());
	});

	it("the More chip offers more questions", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const ask = jest.spyOn(api, "ask");
		await renderScreen(<HomeScreen pollMs={60_000} />, api);
		await fireEvent.press(await screen.findByTestId("chip-more"));
		await fireEvent.press(await screen.findByTestId("more-suggestion-0"));
		await waitFor(() => expect(ask).toHaveBeenCalledWith(MORE_SUGGESTIONS[0], undefined));
	});

	it("an approval in the stream shows its words before Approve, hashes exactly what was shown, and needs Face ID", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const answer = jest.spyOn(api, "answerApproval");
		const confirm = jest.fn(async () => ({ ok: true as const }));
		await renderScreen(<HomeScreen pollMs={60_000} confirm={confirm} />, api);
		await screen.findByTestId(`home-approval-${DEPOSIT}`);
		// Compact first: a preview, no Approve until every word is on screen.
		expect(screen.getByTestId(`approval-preview-${DEPOSIT}`)).toBeTruthy();
		expect(screen.queryByTestId(`approve-${DEPOSIT}`)).toBeNull();
		await fireEvent.press(screen.getByTestId(`review-${DEPOSIT}`));
		const shown = String(screen.getByTestId(`approval-payload-${DEPOSIT}`).props.children);
		await fireEvent.press(screen.getByTestId(`approve-${DEPOSIT}`));
		await waitFor(() => expect(answer).toHaveBeenCalled());
		expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/^Approve: /));
		expect(answer).toHaveBeenCalledWith(DEPOSIT, "approve", createHash("sha256").update(shown, "utf8").digest("hex"));
		expect(await screen.findByTestId("home-approve-notice")).toHaveTextContent(/Approved\. Simulation: nothing real was sent\./);
		await waitFor(() => expect(screen.queryByTestId(`home-approval-${DEPOSIT}`)).toBeNull());
	});

	it("an approval in the stream is not approved when Face ID says no; Decline asks nothing", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const answer = jest.spyOn(api, "answerApproval");
		const confirm = jest.fn(async () => ({ ok: false as const, reason: "cancelled" as const, message: "Not approved." }));
		await renderScreen(<HomeScreen pollMs={60_000} confirm={confirm} />, api);
		await fireEvent.press(await screen.findByTestId(`review-${DEPOSIT}`));
		await fireEvent.press(screen.getByTestId(`approve-${DEPOSIT}`));
		expect(await screen.findByTestId("home-approve-notice")).toHaveTextContent("Not approved.");
		expect(answer).not.toHaveBeenCalled();
		confirm.mockClear();
		await fireEvent.press(screen.getByTestId(`decline-${DEPOSIT}`));
		expect(await screen.findByTestId("home-approve-notice")).toHaveTextContent(/Declined/);
		expect(confirm).not.toHaveBeenCalled();
		expect(answer).toHaveBeenCalledWith(DEPOSIT, "decline", expect.stringMatching(/^[0-9a-f]{64}$/));
	});

	it("shows Gandalf's steps as status lines while running, then folds them into the answer", async () => {
		await renderScreen(<HomeScreen pollMs={10} />);
		await fireEvent.changeText(screen.getByTestId("ask-input"), "Who owes me money?");
		await fireEvent.press(screen.getByTestId("ask-send"));
		expect(await screen.findByTestId("ask-steps")).toBeTruthy();
		expect(await screen.findByText(/You're owed \$14,862\.50/)).toBeTruthy();
		expect(screen.queryByTestId("ask-steps")).toBeNull();
		const toggle = screen.getByTestId(/^steps-toggle-/);
		expect(toggle.props.accessibilityState).toMatchObject({ expanded: false });
		await fireEvent.press(toggle);
		expect(screen.getByTestId(/^steps-toggle-/).props.accessibilityState).toMatchObject({ expanded: true });
	});
});

// --- the composer ----------------------------------------------------------------------------

describe("Home: the composer", () => {
	it("mic when empty, send arrow while typing, Stop while running", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const stop = jest.spyOn(api, "stopAsk");
		await renderScreen(<HomeScreen pollMs={60_000} />, api);
		expect(screen.getByTestId("ask-voice")).toBeTruthy();
		expect(screen.queryByTestId("ask-send")).toBeNull();
		await fireEvent.changeText(screen.getByTestId("ask-input"), "Any new leads?");
		expect(screen.getByTestId("ask-send")).toBeTruthy();
		expect(screen.queryByTestId("ask-voice")).toBeNull();
		await fireEvent.press(screen.getByTestId("ask-send"));
		expect(Haptics.impactAsync).toHaveBeenCalled();
		expect(await screen.findByTestId("ask-stop")).toBeTruthy();
		expect(screen.queryByTestId("ask-send")).toBeNull();
		await fireEvent.press(screen.getByTestId("ask-stop"));
		await waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
		expect(await screen.findByText("Stopped. Nothing more will be done.")).toBeTruthy();
		expect(screen.getByTestId("ask-voice")).toBeTruthy();
	});

	it("+ offers a stock photo, a job photo and a job note; the note opens its own composer, nothing is asked", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const ask = jest.spyOn(api, "ask");
		await renderScreen(<HomeScreen pollMs={60_000} />, api);
		await fireEvent.press(screen.getByTestId("composer-plus"));
		await fireEvent.press(await screen.findByTestId("plus-stock"));
		expect(router.push).toHaveBeenLastCalledWith("/stock/intake");
		await fireEvent.press(screen.getByTestId("composer-plus"));
		await fireEvent.press(await screen.findByTestId("plus-job-photo"));
		expect(router.push).toHaveBeenLastCalledWith("/jobs");
		await fireEvent.press(screen.getByTestId("composer-plus"));
		await fireEvent.press(await screen.findByTestId("plus-job-note"));
		// Since D-178 (FL-307) the note has its own composer with a job picker (phoneroutes.test.tsx).
		expect(await screen.findByTestId("job-note-sheet-input")).toBeTruthy();
		expect(screen.getByTestId("ask-input").props.value).toBe("");
		expect(ask).not.toHaveBeenCalled();
	});

	it("holding the mic shows the full-screen voice state with the level; its Stop hears the words, sends nothing", async () => {
		Audio.__recorder.getStatus = () => ({ metering: -30 });
		const api = new MockGandalf({ delayMs: 0 });
		const hear = jest.spyOn(api, "hear");
		const ask = jest.spyOn(api, "ask");
		await renderScreen(<HomeScreen pollMs={60_000} />, api);
		await act(async () => {
			fireEvent(screen.getByTestId("ask-voice"), "pressIn");
		});
		expect(await screen.findByTestId("voice-live")).toHaveTextContent(/Listening/);
		await act(async () => {
			await new Promise((r) => setTimeout(r, 200));
		});
		await fireEvent.press(screen.getByTestId("voice-stop"));
		await waitFor(() => expect(hear).toHaveBeenCalled());
		await waitFor(() => expect(screen.queryByTestId("voice-live")).toBeNull());
		expect(screen.getByTestId("ask-input").props.value).toBe("What's on tomorrow?");
		expect(ask).not.toHaveBeenCalled();
	});

	it("the level shown is the recorder's metering mapped to 0..1, or nothing when it has none", () => {
		expect(levelOf(-60)).toBe(0);
		expect(levelOf(0)).toBe(1);
		expect(levelOf(-30)).toBe(0.5);
		expect(levelOf(-120)).toBe(0);
		expect(levelOf(undefined)).toBeNull();
		expect(levelOf(Number.NaN)).toBeNull();
	});
});

describe("design system", () => {
	it("is dark first: light only when the phone says light", () => {
		expect(paletteFor("light")).toBe(LIGHT);
		expect(paletteFor("dark")).toBe(DARK);
		expect(paletteFor(null)).toBe(DARK);
		expect(paletteFor(undefined)).toBe(DARK);
	});

	it("keeps one quiet accent (D-171): white in dark, a soft pastel in light", () => {
		expect(DARK.accent).toBe(DARK.text);
		expect(LIGHT.accent).not.toBe(LIGHT.text);
		// Primary actions are neutral ink, not a second brand colour.
		expect(DARK.primary).toBe(DARK.text);
		expect(LIGHT.primary).toBe(LIGHT.text);
	});
});
