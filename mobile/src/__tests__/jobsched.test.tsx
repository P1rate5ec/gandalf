// Lane jobsched (D-185, D-186): a job's checklist and the time worked on it, on the phone's job
// screen. The pure helpers (wall times in the business's zone, the clock face), the client's routes,
// the queue (a line added, a tick, clock in, clock out may wait; the rest need the computer), and the
// screen against the practice computer.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react-native";
import { GandalfClient } from "../api/client";
import { REPLAY_KEY } from "../api/field";
import { clockFace, hoursWords, parseWallMinute, wallMinute } from "../api/jobsched";
import { MockGandalf } from "../api/mock";
import { behindSwitch, type NetworkSwitch } from "../api/mockNetwork";
import { QUEUED_WORDS } from "../offline/FieldContext";
import { memoryKit } from "../offline/kit";
import { readName } from "../offline/offlineApi";
import { labelOf, queueable, type SafeAction, sendAction } from "../offline/queue";
import JobScreen from "../screens/JobScreen";
import { clockState, WORK_WORDS } from "../screens/parts/JobWork";
import { renderScreen, setParams } from "./helpers";

jest.mock("expo-router", () => {
	const h = jest.requireActual("./helpers");
	return { useRouter: () => h.router, useLocalSearchParams: () => h.params, useFocusEffect: () => {} };
});

const TZ = "America/Toronto";

describe("wall times and the clock face", () => {
	it("reads a typed wall time in the business's zone as UTC, and back", () => {
		expect(parseWallMinute("2030-01-07 10:05", TZ)).toBe("2030-01-07T15:05:00.000Z");
		expect(parseWallMinute("2030-07-07T10:05", TZ)).toBe("2030-07-07T14:05:00.000Z");
		expect(wallMinute("2030-07-07T14:05:00.000Z", TZ)).toBe("2030-07-07 10:05");
		expect(parseWallMinute("2030-01-07 10:05", "UTC")).toBe("2030-01-07T10:05:00.000Z");
	});

	it("refuses what is not a wall time, a day that does not exist and a skipped hour; a repeated hour is the earlier", () => {
		for (const bad of ["", "tomorrow", "2030-02-30 10:00", "2030-01-07 24:00", "2030-01-07 9:05", "2030-01-07 10:05:00"])
			expect(parseWallMinute(bad, TZ)).toBeNull();
		// Clocks go forward at 2:00 on 2030-03-10 in Toronto.
		expect(parseWallMinute("2030-03-10 02:30", TZ)).toBeNull();
		// And back at 2:00 on 2030-11-03: 1:30 comes twice; the first is in daylight time.
		expect(parseWallMinute("2030-11-03 01:30", TZ)).toBe("2030-11-03T05:30:00.000Z");
	});

	it("shows hours and a running face", () => {
		expect(hoursWords(0)).toBe("0 min");
		expect(hoursWords(45 * 60 + 59)).toBe("45 min");
		expect(hoursWords(2 * 3600 + 5 * 60)).toBe("2 h 05 min");
		expect(clockFace(3729)).toBe("1:02:09");
	});
});

describe("the client's routes (contract section jobsched)", () => {
	it("sends each change to its route, with the replay key on the four queueable ones", async () => {
		const calls: { url: string; init: RequestInit | undefined }[] = [];
		const c = new GandalfClient({
			baseUrl: "https://office.example",
			token: "t",
			fetch: async (url: string, init?: RequestInit) => {
				calls.push({ url, init });
				return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
			},
		});
		const key = { key: "jobsched-key-000000000001" };
		const at = "2030-01-07T15:05:00.000Z";
		await c.jobChecklist("j1");
		await c.addChecklistItem("j1", "Seal the frames", key);
		await c.tickChecklistItem("j1", "i1", true, at, key);
		await c.reorderChecklist("j1", ["i2", "i1"]);
		await c.removeChecklistItem("j1", "i1");
		await c.saveChecklistTemplate("j1");
		await c.applyChecklistTemplate("j1");
		await c.jobTime("j1");
		await c.clockIn("j1", at, key);
		await c.clockOut("j1", at, key);
		await c.editTimeEntry("j1", "e1", at, null);
		await c.removeTimeEntry("j1", "e1");
		const seen = calls.map((x) => [
			x.init?.method,
			x.url.replace("https://office.example/m/v1", ""),
			x.init?.body ?? null,
			(x.init?.headers as Record<string, string>)["Idempotency-Key"] ?? null,
		]);
		expect(seen).toEqual([
			["GET", "/jobs/j1/checklist", null, null],
			["POST", "/jobs/j1/checklist", JSON.stringify({ label: "Seal the frames" }), key.key],
			["POST", "/jobs/j1/checklist/i1/tick", JSON.stringify({ done: true, at }), key.key],
			["POST", "/jobs/j1/checklist/order", JSON.stringify({ item_ids: ["i2", "i1"] }), null],
			["POST", "/jobs/j1/checklist/i1/remove", "{}", null],
			["POST", "/jobs/j1/checklist/template/save", "{}", null],
			["POST", "/jobs/j1/checklist/template/apply", "{}", null],
			["GET", "/jobs/j1/time", null, null],
			["POST", "/jobs/j1/time/clock-in", JSON.stringify({ at }), key.key],
			["POST", "/jobs/j1/time/clock-out", JSON.stringify({ at }), key.key],
			["POST", "/jobs/j1/time/e1/edit", JSON.stringify({ started_at: at, ended_at: null }), null],
			["POST", "/jobs/j1/time/e1/remove", "{}", null],
		]);
	});
});

describe("the queue", () => {
	const at = "2030-01-07T15:05:00.000Z";
	const four: SafeAction[] = [
		{ kind: "checklist_add", job_id: "j_okafor", job_title: "Kitchen renovation", label: "Seal the frames" },
		{ kind: "checklist_tick", job_id: "j_okafor", job_title: "Kitchen renovation", item_id: "cl_0001", label: "Seal the frames", done: true, at },
		{ kind: "clock_in", job_id: "j_okafor", job_title: "Kitchen renovation", at },
		{ kind: "clock_out", job_id: "j_okafor", job_title: "Kitchen renovation", at },
	];

	it("takes a line added, a tick, clock in and clock out, each with plain words", () => {
		expect(four.map(queueable)).toEqual([true, true, true, true]);
		expect(four.map(labelOf)).toEqual([
			"Checklist on Kitchen renovation: add “Seal the frames”",
			"Checklist on Kitchen renovation: done: “Seal the frames”",
			"Clock in on Kitchen renovation",
			"Clock out of Kitchen renovation",
		]);
	});

	it("keeps the checklist and the time of a job for when the computer can't be reached", () => {
		expect(readName("jobChecklist", ["j1"])).toBe("job_checklist:j1");
		expect(readName("jobTime", ["j1"])).toBe("job_time:j1");
	});

	it("a replay with the same key and the same time does nothing twice", async () => {
		const mock = new MockGandalf({ delayMs: 0, now: () => new Date("2030-01-07T16:00:00.000Z") });
		const first = await sendAction(mock, four[2]!, "clock-in-key-00000000001");
		const again = await sendAction(mock, four[2]!, "clock-in-key-00000000001");
		expect(again).toEqual(first);
		expect((await mock.jobTime("j_okafor")).entries).toHaveLength(1);
	});

	it("the clock shows a waiting clock in or out over the computer's last word", () => {
		const time = { job_id: "j", worker: "owner" as const, now: at, running: null, running_elsewhere: null, total_seconds: 0, entries: [] };
		const waiting = { key: "k".repeat(16), queued_at: at, state: "waiting" as const };
		expect(clockState(time, []).running).toBeNull();
		expect(clockState(time, [{ ...four[2]!, ...waiting } as never]).running).toEqual({ started_at: at, waiting: true });
		expect(clockState({ ...time, running: { entry_id: "e", started_at: at } }, [{ ...four[3]!, ...waiting } as never]).running).toBeNull();
	});
});

describe("the job screen's checklist", () => {
	it("adds lines, ticks and unticks one, reorders and removes, all on the computer", async () => {
		setParams({ id: "j_okafor" });
		const mock = new MockGandalf({ delayMs: 0 });
		const add = jest.spyOn(mock, "addChecklistItem");
		await renderScreen(<JobScreen />, mock);
		expect(await screen.findByText("No lines yet.")).toBeTruthy();
		for (const words of ["Seal the frames", "Haul the old cabinets"]) {
			await fireEvent.changeText(screen.getByTestId("checklist-input"), words);
			await fireEvent.press(screen.getByTestId("checklist-add"));
			expect(await screen.findByText(words)).toBeTruthy();
		}
		expect(add).toHaveBeenCalledWith("j_okafor", "Seal the frames", { key: expect.stringMatching(REPLAY_KEY) });
		const [a, b] = (await mock.jobChecklist("j_okafor")).items.map((i) => i.id) as [string, string];
		await fireEvent.press(screen.getByTestId(`checklist-tick-${a}`));
		await waitFor(async () => expect((await mock.jobChecklist("j_okafor")).items[0]?.done).toBe(true));
		expect(await screen.findByText("Checklist (1 of 2 done)")).toBeTruthy();
		await fireEvent.press(screen.getByTestId(`checklist-tick-${a}`));
		await waitFor(async () => expect((await mock.jobChecklist("j_okafor")).items[0]?.done).toBe(false));
		await fireEvent.press(await screen.findByTestId(`checklist-up-${b}`));
		await waitFor(async () => expect((await mock.jobChecklist("j_okafor")).items.map((i) => i.id)).toEqual([b, a]));
		await fireEvent.press(await screen.findByTestId(`checklist-remove-${a}`));
		await waitFor(async () => expect((await mock.jobChecklist("j_okafor")).items.map((i) => i.id)).toEqual([b]));
		await waitFor(() => expect(screen.queryByText("Seal the frames")).toBeNull());
	});

	it("a card number is never sent as a line", async () => {
		setParams({ id: "j_okafor" });
		const mock = new MockGandalf({ delayMs: 0 });
		const add = jest.spyOn(mock, "addChecklistItem");
		await renderScreen(<JobScreen />, mock);
		await screen.findByText("No lines yet.");
		await fireEvent.changeText(screen.getByTestId("checklist-input"), "Card 4111 1111 1111 1111");
		expect(screen.getByText(WORK_WORDS.card)).toBeTruthy();
		await fireEvent.press(screen.getByTestId("checklist-add"));
		expect(add).not.toHaveBeenCalled();
	});

	it("saves a job's lines for its type and puts them on another job of that type; nothing is offered before", async () => {
		const mock = new MockGandalf({ delayMs: 0 });
		setParams({ id: "j_cho" });
		const other = await renderScreen(<JobScreen />, mock);
		await screen.findByText("No lines yet.");
		expect(screen.queryByTestId("checklist-template-apply")).toBeNull();
		await other.unmount();
		await mock.addChecklistItem("j_okafor", "Seal the frames");
		setParams({ id: "j_okafor" });
		const first = await renderScreen(<JobScreen />, mock);
		await fireEvent.press(await screen.findByTestId("checklist-template-save"));
		expect(await screen.findByTestId("checklist-notice")).toHaveTextContent("Saved 1 lines for Remodel jobs.");
		await first.unmount();
		setParams({ id: "j_cho" });
		await renderScreen(<JobScreen />, mock);
		await fireEvent.press(await screen.findByTestId("checklist-template-apply"));
		expect(await screen.findByText("Seal the frames")).toBeTruthy();
		expect((await mock.jobChecklist("j_cho")).items.map((i) => i.label)).toEqual(["Seal the frames"]);
	});

	it("a job with no type offers no saved list", async () => {
		const mock = new MockGandalf({ delayMs: 0 });
		await mock.addChecklistItem("j_raman", "Find the leak");
		setParams({ id: "j_raman" });
		await renderScreen(<JobScreen />, mock);
		await screen.findByText("Find the leak");
		expect(screen.queryByTestId("checklist-template-save")).toBeNull();
		expect(screen.queryByTestId("checklist-template-apply")).toBeNull();
	});
});

describe("the job screen's clock", () => {
	it("clocks in, shows the running face, clocks out and adds to the total", async () => {
		setParams({ id: "j_okafor" });
		let now = Date.parse("2030-01-07T15:00:00.000Z");
		const mock = new MockGandalf({ delayMs: 0, now: () => new Date(now) });
		jest.spyOn(Date, "now").mockImplementation(() => now);
		try {
			await renderScreen(<JobScreen />, mock);
			expect(await screen.findByTestId("clock-total")).toHaveTextContent("Total on this job: 0 min");
			await waitFor(() => expect(screen.getByTestId("clock-in")).toBeEnabled());
			await fireEvent.press(screen.getByTestId("clock-in"));
			expect(await screen.findByTestId("clock-face")).toHaveTextContent("0:00:00");
			expect(screen.getByTestId("clock-since")).toHaveTextContent("Running since 10:00 a.m.");
			now += 90 * 60 * 1000;
			await act(async () => {
				await new Promise((r) => setTimeout(r, 1100));
			});
			expect(screen.getByTestId("clock-face")).toHaveTextContent("1:30:00");
			await fireEvent.press(screen.getByTestId("clock-out"));
			expect(await screen.findByTestId("clock-stopped")).toHaveTextContent("The clock is not running.");
			expect(screen.getByTestId("clock-total")).toHaveTextContent("Total on this job: 1 h 30 min");
			const time = await mock.jobTime("j_okafor");
			expect(time.entries.map((e) => [e.started_at, e.ended_at])).toEqual([["2030-01-07T15:00:00.000Z", "2030-01-07T16:30:00.000Z"]]);
		} finally {
			jest.restoreAllMocks();
		}
	});

	it("one clock at a time: another job's clock says so and offers no clock in", async () => {
		const mock = new MockGandalf({ delayMs: 0 });
		await mock.clockIn("j_cho", new Date().toISOString());
		setParams({ id: "j_okafor" });
		await renderScreen(<JobScreen />, mock);
		expect(await screen.findByTestId("clock-elsewhere")).toHaveTextContent(WORK_WORDS.elsewhere);
		expect(screen.getByTestId("clock-in")).toBeDisabled();
	});

	it("the owner corrects an entry's times in the business's zone; the computer keeps them in UTC", async () => {
		setParams({ id: "j_okafor" });
		const mock = new MockGandalf({ delayMs: 0 });
		const start = new Date(Date.now() - 3 * 3600_000);
		start.setUTCSeconds(0, 0);
		await mock.clockIn("j_okafor", start.toISOString());
		await mock.clockOut("j_okafor", new Date(start.getTime() + 3600_000).toISOString());
		const [entry] = (await mock.jobTime("j_okafor")).entries;
		await renderScreen(<JobScreen />, mock);
		await fireEvent.press(await screen.findByTestId(`time-correct-${entry!.id}`));
		const box = screen.getByTestId(`time-edit-${entry!.id}`);
		expect(within(box).getByTestId("time-edit-start").props.value).toBe(wallMinute(start.toISOString(), TZ));
		const earlier = new Date(start.getTime() - 30 * 60_000).toISOString();
		await fireEvent.changeText(within(box).getByTestId("time-edit-start"), wallMinute(earlier, TZ));
		await fireEvent.press(within(box).getByTestId("time-edit-save"));
		expect(await screen.findByTestId("clock-notice")).toHaveTextContent(/Times corrected/);
		const after = (await mock.jobTime("j_okafor")).entries[0]!;
		expect([after.started_at, after.seconds, after.edited]).toEqual([earlier, 5400, true]);
		expect(await screen.findByText("Corrected")).toBeTruthy();
	});

	it("a time that is not a wall time is refused on the phone; nothing is sent", async () => {
		setParams({ id: "j_okafor" });
		const mock = new MockGandalf({ delayMs: 0 });
		await mock.clockIn("j_okafor", new Date(Date.now() - 3600_000).toISOString());
		await mock.clockOut("j_okafor", new Date().toISOString());
		const edit = jest.spyOn(mock, "editTimeEntry");
		const [entry] = (await mock.jobTime("j_okafor")).entries;
		await renderScreen(<JobScreen />, mock);
		await fireEvent.press(await screen.findByTestId(`time-correct-${entry!.id}`));
		await fireEvent.changeText(screen.getByTestId("time-edit-start"), "yesterday morning");
		await fireEvent.press(screen.getByTestId("time-edit-save"));
		expect(await screen.findByTestId("clock-notice")).toHaveTextContent(WORK_WORDS.badTime);
		expect(edit).not.toHaveBeenCalled();
	});
});

describe("the job screen offline", () => {
	it("a tick, a new line and clock in wait on the phone, shown as waiting, and go once when the computer answers", async () => {
		setParams({ id: "j_okafor" });
		const net: NetworkSwitch = { offline: false };
		const kit = memoryKit();
		const mock = new MockGandalf({ delayMs: 0 });
		const { item_id } = await mock.addChecklistItem("j_okafor", "Seal the frames");
		const api = behindSwitch(mock, net);
		const first = await renderScreen(<JobScreen />, api, kit);
		expect(await screen.findByText("Seal the frames")).toBeTruthy();
		await screen.findByTestId("clock-in");
		await first.unmount();
		net.offline = true;
		await renderScreen(<JobScreen />, api, kit);
		expect(await screen.findByText("Seal the frames")).toBeTruthy();
		expect(screen.getByTestId("checklist-offline")).toHaveTextContent(WORK_WORDS.needsComputer);
		expect(screen.queryByTestId(`checklist-remove-${item_id}`)).toBeNull();
		await fireEvent.press(screen.getByTestId(`checklist-tick-${item_id}`));
		expect(await screen.findByTestId("checklist-notice")).toHaveTextContent(QUEUED_WORDS);
		expect(await screen.findByText("Checklist (1 of 1 done)")).toBeTruthy();
		await fireEvent.changeText(screen.getByTestId("checklist-input"), "Haul the old cabinets");
		await fireEvent.press(screen.getByTestId("checklist-add"));
		expect(await screen.findByText("Haul the old cabinets")).toBeTruthy();
		await fireEvent.press(await screen.findByTestId("clock-in"));
		expect(await screen.findByTestId("clock-since")).toHaveTextContent(new RegExp(WORK_WORDS.waiting));
		expect(kit.queue.items.map((i) => i.kind)).toEqual(["checklist_tick", "checklist_add", "clock_in"]);
		expect((await mock.jobChecklist("j_okafor")).items).toHaveLength(1);
		net.offline = false;
		await act(async () => {
			await kit.queue.replay(api);
		});
		expect(kit.queue.items).toEqual([]);
		const list = await mock.jobChecklist("j_okafor");
		expect(list.items.map((i) => [i.label, i.done])).toEqual([
			["Seal the frames", true],
			["Haul the old cabinets", false],
		]);
		const time = await mock.jobTime("j_okafor");
		expect(time.running).not.toBeNull();
		expect(time.entries).toHaveLength(1);
	});
});
