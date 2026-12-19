// Lane field (D-168): the phone in the field. The read cache (sealed at rest, never the token,
// cleared on unpair), the queue of safe actions with their replay keys (in order, stops on a
// refusal, money and urgent things never queued), and voice job notes confirmed before saving.
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { ApiError, GandalfClient } from "../api/client";
import { REPLAY_KEY } from "../api/field";
import { MockGandalf } from "../api/mock";
import { behindSwitch, type NetworkSwitch } from "../api/mockNetwork";
import type { PhotoUpload } from "../api/types";
import { ReadCache } from "../offline/cache";
import { QUEUED_WORDS } from "../offline/FieldContext";
import { blobPhotoIo, memoryKit } from "../offline/kit";
import { Connectivity } from "../offline/net";
import { cachedAt, withOffline } from "../offline/offlineApi";
import { ActionQueue, queueable, type SafeAction } from "../offline/queue";
import { MemoryRawStore, SealedStore, webCryptoCipher } from "../offline/store";
import JobScreen, { NOTE_WORDS } from "../screens/JobScreen";
import QueueScreen from "../screens/QueueScreen";
import TasksScreen, { URGENT_NEEDS_COMPUTER } from "../screens/TasksScreen";
import TodayScreen from "../screens/TodayScreen";
import { renderScreen, setParams } from "./helpers";

jest.mock("expo-router", () => {
	const h = jest.requireActual("./helpers");
	return { useRouter: () => h.router, useLocalSearchParams: () => h.params, useFocusEffect: () => {} };
});

const Audio = jest.requireMock("expo-audio");
const U = (n: number) => `7c0f2a1e-5b3d-4e6f-8a9b-${String(n).padStart(12, "0")}`;
const offlineError = () => new ApiError("offline", "offline", "Can't reach your computer right now.", null);
const decode = (b: Uint8Array) => new TextDecoder().decode(b);

function sealed() {
	const raw = new MemoryRawStore();
	return { raw, store: new SealedStore(raw, webCryptoCipher()) };
}

/** Everything the raw store holds, opened, as text. */
async function everything(raw: MemoryRawStore, store: SealedStore): Promise<string> {
	const names = [...raw.files.keys()].map((hex) => decode(new Uint8Array(hex.match(/../g)!.map((h) => parseInt(h, 16)))));
	const out: string[] = [];
	for (const n of names) {
		const b = await store.getBytes(n);
		if (b) out.push(decode(b));
	}
	return out.join("\n");
}

describe("the sealed store", () => {
	it("keeps only sealed bytes, bound to each entry's name; a moved or changed entry does not open; clear forgets the key", async () => {
		const { raw, store } = sealed();
		await store.putJson("read:today", { brief: "Okafor kitchen at 9" });
		const [file, bytes] = [...raw.files.entries()][0]!;
		expect(decode(bytes)).not.toContain("Okafor");
		expect(await store.getJson("read:today")).toEqual({ brief: "Okafor kitchen at 9" });
		// The same bytes under another name: not opened, and dropped.
		await raw.write([...new TextEncoder().encode("read:inbox")].map((b) => b.toString(16).padStart(2, "0")).join(""), bytes);
		expect(await store.getJson("read:inbox")).toBeNull();
		// One byte changed: not opened.
		const changed = bytes.slice();
		changed[changed.length - 1] = (changed[changed.length - 1] ?? 0) ^ 1;
		await raw.write(file, changed);
		expect(await store.getJson("read:today")).toBeNull();
		expect(raw.files.has(file)).toBe(false);
		// Cleared: nothing kept, and what was sealed before cannot be opened with the new key.
		await store.putJson("read:jobs", { jobs: [] });
		const before = new Map(raw.files);
		await store.clear();
		expect(raw.files.size).toBe(0);
		for (const [f, b] of before) await raw.write(f, b);
		expect(await store.getJson("read:jobs")).toBeNull();
	});
});

describe("FL-334: a clear that fails still forgets the key", () => {
	it("leaves nothing that can be opened, so the next pairing never sees the old queue or reads", async () => {
		const { raw, store } = sealed();
		await store.putJson("queue:1", { kind: "job_note", text: "old pairing's note" });
		await store.putJson("read:today", { brief: "old pairing's brief" });
		const clearFiles = jest.spyOn(raw, "clear").mockRejectedValueOnce(new Error("disk said no"));
		await expect(store.clear()).rejects.toThrow("disk said no");
		expect(clearFiles).toHaveBeenCalled();
		expect(raw.files.size).toBeGreaterThan(0);
		expect(await store.getJson("queue:1")).toBeNull();
		expect(await store.getJson("read:today")).toBeNull();
		expect(raw.files.size).toBe(0);
	});
});

describe("the read cache behind the app's calls", () => {
	it("keeps the field's reads; offline it answers them from the cache with the time they were kept", async () => {
		const net: NetworkSwitch = { offline: false };
		const { raw, store } = sealed();
		const cache = new ReadCache(store, () => new Date("2026-12-13T14:41:00Z"));
		const reach = new Connectivity();
		const api = withOffline(behindSwitch(new MockGandalf({ delayMs: 0 }), net), cache, reach);
		const live = await api.today();
		expect(cachedAt(live)).toBeUndefined();
		const jobs = await api.jobs();
		await api.job("j_okafor");
		await api.contacts("raman"); // a search: not kept
		await api.money(); // money: never kept
		await new Promise((r) => setTimeout(r, 0));
		expect(reach.current.reachable).toBe(true);
		net.offline = true;
		const kept = await api.today();
		expect(kept.brief).toBe(live.brief);
		expect(cachedAt(kept)).toBe("2026-12-13T14:41:00.000Z");
		expect(reach.current.reachable).toBe(false);
		expect((await api.jobs()).jobs).toEqual(jobs.jobs);
		expect(cachedAt((await api.jobs()).jobs)).toBe("2026-12-13T14:41:00.000Z");
		await expect(api.contacts("raman")).rejects.toMatchObject({ kind: "offline" });
		await expect(api.money()).rejects.toMatchObject({ kind: "offline" });
		await expect(api.inbox()).rejects.toMatchObject({ kind: "offline" });
		// A change is never "done" from the cache.
		await expect(api.closeTask(U(602), { updated_at: "x" })).rejects.toMatchObject({ kind: "offline" });
		expect(await everything(raw, store)).not.toMatch(/owed_to_you/);
	});

	it("never keeps the device token: every kept entry, opened, is free of it", async () => {
		const TOKEN = "device-token-abcdefghijklmnop";
		const fetch = jest.fn(async (url: string) => {
			const path = new URL(url).pathname;
			const body = path.endsWith("/today")
				? { greeting: "Morning", brief: "Quiet day", needs_you: [], counts: {} }
				: path.endsWith("/me")
					? { owner: { name: "Bobby" }, business: { name: "Birchline", timezone: "America/Toronto" } }
					: { jobs: [] };
			return new Response(JSON.stringify(body), { status: 200 });
		});
		const { raw, store } = sealed();
		const api = withOffline(
			new GandalfClient({ baseUrl: "https://office.example/m/v1", token: TOKEN, fetch: fetch as never }),
			new ReadCache(store),
			new Connectivity(),
		);
		await api.today();
		await api.me();
		await api.jobs();
		await new Promise((r) => setTimeout(r, 0));
		expect((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].headers).toMatchObject({ Authorization: `Bearer ${TOKEN}` });
		const all = await everything(raw, store);
		expect(all).toContain("Quiet day");
		expect(all).not.toContain(TOKEN);
		for (const b of raw.files.values()) expect(decode(b)).not.toContain(TOKEN);
	});

	it("keeps photos already seen, the oldest going first", async () => {
		const net: NetworkSwitch = { offline: false };
		const api = withOffline(behindSwitch(new MockGandalf({ delayMs: 0 }), net), new ReadCache(sealed().store), new Connectivity());
		const seen = await api.photo("jobs", "j_okafor", "p1");
		await new Promise((r) => setTimeout(r, 0));
		net.offline = true;
		expect(await api.photo("jobs", "j_okafor", "p1")).toEqual(seen);
		await expect(api.photo("jobs", "j_okafor", "p2")).rejects.toMatchObject({ kind: "offline" });
	});
});

describe("the client sends the replay key", () => {
	it("as Idempotency-Key on a safe action, and refuses a bad key before sending", async () => {
		const seen: RequestInit[] = [];
		const fetch = jest.fn(async (_u: string, init: RequestInit) => {
			seen.push(init);
			return new Response(JSON.stringify({ note_id: "n", job_id: "j", at: "2026-12-13T00:00:00Z" }), { status: 201 });
		});
		const c = new GandalfClient({ baseUrl: "https://office.example/m/v1", token: "t".repeat(20), fetch: fetch as never });
		await c.addJobNote("j", "Posts need longer screws", "voice", { key: "k".repeat(32) });
		expect(seen[0]!.headers).toMatchObject({ "Idempotency-Key": "k".repeat(32) });
		expect(JSON.parse(String(seen[0]!.body))).toEqual({ text: "Posts need longer screws", source: "voice" });
		await c.ackAlert("a1");
		expect(seen[1]!.headers).not.toHaveProperty("Idempotency-Key");
		await expect(c.ackAlert("a1", { key: "short" })).rejects.toMatchObject({ kind: "local", code: "bad_key" });
		expect(fetch).toHaveBeenCalledTimes(2);
	});
});

describe("the queue of safe actions", () => {
	const photo: PhotoUpload = {
		uri: "",
		name: "deck.jpg",
		type: "image/jpeg",
		size: 4,
		blob: new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0x00])], { type: "image/jpeg" }),
	};
	let n = 0;
	const key = () => `queue-key-${String(++n).padStart(12, "0")}`;

	it("never queues money, approvals or an urgent task", async () => {
		const q = new ActionQueue(sealed().store, blobPhotoIo);
		const urgent: SafeAction = { kind: "task_close", task_id: U(601), title: "Water", updated_at: "x", urgent: true };
		expect(queueable(urgent)).toBe(false);
		await expect(q.add(urgent, key())).rejects.toThrow(/never queued/);
		expect(queueable({ kind: "invoice_payment" } as unknown as SafeAction)).toBe(false);
		expect(queueable({ kind: "approval" } as unknown as SafeAction)).toBe(false);
	});

	it("sends in order with each one's key; a second replay of the same key does nothing again; the photo goes with it", async () => {
		const mock = new MockGandalf({ delayMs: 0 });
		const order: string[] = [];
		for (const m of ["addJobNote", "addJobPhoto", "closeTask", "stockIntake", "draftMessage", "ackAlert"] as const) {
			const real = (mock[m] as (...a: unknown[]) => Promise<unknown>).bind(mock);
			jest.spyOn(mock, m).mockImplementation(((...a: unknown[]) => {
				order.push(m);
				return real(...a);
			}) as never);
		}
		const { tasks } = await mock.tasks();
		const ordinary = tasks.find((t) => t.id === U(602))!;
		const q = new ActionQueue(sealed().store, blobPhotoIo);
		const keys = [key(), key(), key(), key(), key(), key()];
		await q.add({ kind: "job_note", job_id: "j_okafor", job_title: "Kitchen", text: "Order more grout", source: "typed" }, keys[0]!);
		await q.add({ kind: "job_photo", job_id: "j_okafor", job_title: "Kitchen", stage: "after", caption: "Done", photo }, keys[1]!);
		await q.add({ kind: "task_close", task_id: ordinary.id, title: ordinary.title, updated_at: ordinary.updated_at, urgent: false }, keys[2]!);
		await q.add({ kind: "stock_intake", words: "Oak flooring", photo }, keys[3]!);
		await q.add({ kind: "draft", contact_id: "c_okafor", name: "Okafor", channel: "sms", body: "On my way" }, keys[4]!);
		await q.add({ kind: "alert_ack", alert_id: U(651) }, keys[5]!);
		expect(q.items.map((i) => i.state)).toEqual(Array(6).fill("waiting"));
		expect(await q.replay(mock)).toEqual({ kind: "done", sent: 6 });
		expect(order).toEqual(["addJobNote", "addJobPhoto", "closeTask", "stockIntake", "draftMessage", "ackAlert"]);
		expect(q.items).toEqual([]);
		expect((await mock.jobNotes("j_okafor")).notes.map((x) => x.text)).toEqual(["Order more grout"]);
		const sentPhoto = (mock.addJobPhoto as jest.Mock).mock.calls[0]![1] as PhotoUpload;
		expect(new Uint8Array(await sentPhoto.blob!.arrayBuffer())).toEqual(new Uint8Array([0xff, 0xd8, 0xff, 0x00]));
		for (const call of (mock.addJobNote as jest.Mock).mock.calls) expect(call[3]).toEqual({ key: keys[0] });
		// The same key sent again (the phone was not told the first one landed): answered, not done twice.
		await mock.addJobNote("j_okafor", "Order more grout", "typed", { key: keys[0]! });
		expect((await mock.jobNotes("j_okafor")).notes).toHaveLength(1);
	});

	it("stays put while offline; stops at a refusal and asks the owner; nothing after it is sent until he decides", async () => {
		const net: NetworkSwitch = { offline: true };
		const mock = new MockGandalf({ delayMs: 0 });
		const api = behindSwitch(mock, net);
		const q = new ActionQueue(sealed().store, blobPhotoIo);
		const [a, b, c] = [key(), key(), key()];
		await q.add({ kind: "task_close", task_id: U(602), title: "Call back", updated_at: "2020-01-01T00:00:00.000Z", urgent: false }, a);
		await q.add({ kind: "job_note", job_id: "j_okafor", job_title: "Kitchen", text: "After the refusal", source: "typed" }, b);
		expect(await q.replay(api)).toEqual({ kind: "offline", sent: 0 });
		expect(q.items).toHaveLength(2);
		net.offline = false;
		const out = await q.replay(api);
		expect(out).toMatchObject({ kind: "stopped", sent: 0, at: { key: a, state: "stopped", code: "changed" } });
		expect(q.items[0]!.problem).toMatch(/changed on the computer/);
		expect((await mock.jobNotes("j_okafor")).notes).toEqual([]);
		// Added while one waits for the owner: kept behind it, in order.
		await q.add({ kind: "alert_ack", alert_id: U(651) }, c);
		expect(await q.replay(api)).toMatchObject({ kind: "stopped" });
		// He removes it: the rest goes, in order.
		await q.remove(a);
		expect(await q.replay(api)).toEqual({ kind: "done", sent: 2 });
		expect((await mock.jobNotes("j_okafor")).notes.map((x) => x.text)).toEqual(["After the refusal"]);
	});

	it("keeps what waits across a restart of the app, sealed", async () => {
		const { raw, store } = sealed();
		const q1 = new ActionQueue(store, blobPhotoIo);
		await q1.add({ kind: "job_note", job_id: "j_okafor", job_title: "Kitchen", text: "Gate code is in the truck", source: "typed" }, key());
		for (const b of raw.files.values()) expect(decode(b)).not.toContain("Gate code");
		const q2 = new ActionQueue(store, blobPhotoIo);
		expect((await q2.load()).map((i) => i.kind)).toEqual(["job_note"]);
	});
});

describe("screens in the field", () => {
	// The clock keeps running; a hold moves it on by the time held.
	let ahead = 0;
	beforeEach(() => {
		jest.clearAllMocks();
		ahead = 0;
		const real = Date.now.bind(Date);
		jest.spyOn(Date, "now").mockImplementation(() => real() + ahead);
		Audio.__recorder.uri = "file:///tmp/ExpoAudio/voice.wav";
		Audio.getRecordingPermissionsAsync.mockImplementation(async () => ({ granted: true, canAskAgain: true }));
	});
	afterEach(() => jest.restoreAllMocks());

	async function hold(testID: string, ms: number) {
		const mic = screen.getByTestId(testID);
		await act(async () => {
			fireEvent(mic, "pressIn");
		});
		ahead += ms;
		await act(async () => {
			fireEvent(mic, "pressOut");
		});
		await act(async () => {
			fireEvent.press(mic);
		});
	}

	it("Today offline shows what was kept with 'Offline, last updated', and the waiting changes", async () => {
		const net: NetworkSwitch = { offline: false };
		const kit = memoryKit();
		const api = behindSwitch(new MockGandalf({ delayMs: 0 }), net);
		const first = await renderScreen(<TodayScreen />, api, kit);
		expect(await screen.findByTestId("brief")).toBeTruthy();
		expect(screen.queryByTestId("offline-note")).toBeNull();
		await first.unmount();
		net.offline = true;
		await kit.queue.add({ kind: "alert_ack", alert_id: U(651) }, "waiting-key-000000000001");
		await renderScreen(<TodayScreen />, api, kit);
		expect(await screen.findByTestId("offline-note")).toHaveTextContent(/Offline, last updated/);
		expect(screen.getByTestId("brief")).toBeTruthy();
		expect(await screen.findByTestId("queue-bar")).toHaveTextContent(/1 change waits to be sent when your computer answers/);
	});

	it("a job note typed offline is saved on the phone, shown as waiting, and sent when the computer answers", async () => {
		setParams({ id: "j_okafor" });
		const net: NetworkSwitch = { offline: false };
		const kit = memoryKit();
		const mock = new MockGandalf({ delayMs: 0 });
		const api = behindSwitch(mock, net);
		const first = await renderScreen(<JobScreen />, api, kit);
		expect(await screen.findByText("No notes yet.")).toBeTruthy();
		await first.unmount();
		net.offline = true;
		await renderScreen(<JobScreen />, api, kit);
		expect(await screen.findByTestId("offline-note")).toBeTruthy();
		// Voice needs the computer: no mic, and the plain words.
		expect(screen.queryByTestId("job-note-voice")).toBeNull();
		expect(screen.getByTestId("job-note-offline")).toHaveTextContent(NOTE_WORDS.offline);
		await fireEvent.changeText(screen.getByTestId("job-note-input"), "Back door sticks, plane it");
		await fireEvent.press(screen.getByTestId("job-note-save"));
		expect(await screen.findByTestId("job-notice")).toHaveTextContent(QUEUED_WORDS);
		expect(await screen.findByText("Back door sticks, plane it")).toBeTruthy();
		expect(screen.getByText("Saved on this phone, waiting to send")).toBeTruthy();
		expect((await mock.jobNotes("j_okafor")).notes).toEqual([]);
		// The computer answers again: the note goes, once.
		net.offline = false;
		await act(async () => {
			await kit.queue.replay(api);
		});
		expect((await mock.jobNotes("j_okafor")).notes.map((x) => [x.text, x.source])).toEqual([["Back door sticks, plane it", "typed"]]);
		expect(kit.queue.items).toEqual([]);
	});

	it("a voice job note: hold, the words come back to check, nothing is saved until the owner saves them", async () => {
		setParams({ id: "j_okafor" });
		const mock = new MockGandalf({ delayMs: 0 });
		mock.heardWords = "Tile delivery moved to Thursday";
		const add = jest.spyOn(mock, "addJobNote");
		await renderScreen(<JobScreen />, mock);
		await screen.findByTestId("job-note-voice");
		await hold("job-note-voice", 1500);
		await waitFor(() => expect(screen.getByTestId("job-note-input").props.value).toBe("Tile delivery moved to Thursday"));
		expect(screen.getByTestId("job-note-voice-note")).toHaveTextContent(NOTE_WORDS.check);
		expect(add).not.toHaveBeenCalled();
		// He fixes a word, then saves.
		await fireEvent.changeText(screen.getByTestId("job-note-input"), "Tile delivery moved to Friday");
		await fireEvent.press(screen.getByTestId("job-note-save"));
		await waitFor(() => expect(add).toHaveBeenCalledWith("j_okafor", "Tile delivery moved to Friday", "voice", { key: expect.stringMatching(REPLAY_KEY) }));
		expect(await screen.findByTestId("job-notice")).toHaveTextContent(NOTE_WORDS.saved);
		expect(await screen.findByText("Tile delivery moved to Friday")).toBeTruthy();
	});

	it("voice that can't reach the computer says to type, and nothing is queued", async () => {
		setParams({ id: "j_okafor" });
		const mock = new MockGandalf({ delayMs: 0 });
		jest.spyOn(mock, "hear").mockRejectedValue(offlineError());
		const kit = memoryKit();
		await renderScreen(<JobScreen />, mock, kit);
		await screen.findByTestId("job-note-voice");
		await hold("job-note-voice", 1500);
		expect(await screen.findByTestId("job-note-voice-note")).toHaveTextContent(NOTE_WORDS.offline);
		expect(kit.queue.items).toEqual([]);
	});

	it("an ordinary task closes offline later; an urgent one needs the computer and is not queued", async () => {
		const net: NetworkSwitch = { offline: false };
		const kit = memoryKit();
		const mock = new MockGandalf({ delayMs: 0 });
		const api = behindSwitch(mock, net);
		const first = await renderScreen(<TasksScreen confirm={async () => ({ ok: true })} />, api, kit);
		await screen.findByTestId(`close-${U(602)}`);
		await first.unmount();
		net.offline = true;
		await renderScreen(<TasksScreen confirm={async () => ({ ok: true })} />, api, kit);
		await fireEvent.press(await screen.findByTestId(`close-${U(602)}`));
		expect(await screen.findByTestId("tasks-notice")).toHaveTextContent(`${QUEUED_WORDS} Close: Call back the 905 number`);
		expect(kit.queue.items.map((i) => i.kind)).toEqual(["task_close"]);
		// Still what the phone kept: the line stays after the change made on the phone.
		expect(screen.getByTestId("offline-note")).toHaveTextContent(/Offline, last updated/);
		await fireEvent.press(await screen.findByTestId(`close-${U(601)}`));
		expect(await screen.findByTestId("tasks-notice")).toHaveTextContent(URGENT_NEEDS_COMPUTER);
		expect(kit.queue.items).toHaveLength(1);
	});

	it("the waiting list shows a refused change with the computer's reason; the owner removes it", async () => {
		const kit = memoryKit();
		const mock = new MockGandalf({ delayMs: 0 });
		await kit.queue.add(
			{ kind: "task_close", task_id: U(602), title: "Call Okafor back", updated_at: "2020-01-01T00:00:00.000Z", urgent: false },
			"stale-close-key-00000001",
		);
		await renderScreen(<QueueScreen />, mock, kit);
		expect(await screen.findByText("Close task: Call Okafor back")).toBeTruthy();
		await fireEvent.press(screen.getByTestId("queue-send"));
		expect(await screen.findByTestId("queue-problem-stale-close-key-00000001")).toHaveTextContent(/changed on the computer/);
		expect(screen.getByTestId("queue-notice")).toHaveTextContent(/did not take one/);
		await fireEvent.press(screen.getByTestId("queue-remove-stale-close-key-00000001"));
		expect(await screen.findByText("Nothing waiting")).toBeTruthy();
	});

	it("unpairing clears the cache and the queue", async () => {
		const kit = memoryKit();
		await kit.cache.save("today", { brief: "x" });
		await kit.queue.add({ kind: "alert_ack", alert_id: U(651) }, "unpair-key-0000000000001");
		await kit.clear();
		expect(await kit.cache.load("today")).toBeNull();
		expect(kit.queue.items).toEqual([]);
		expect(await kit.queue.load()).toEqual([]);
	});
});
