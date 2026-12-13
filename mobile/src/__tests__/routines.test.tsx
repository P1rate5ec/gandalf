import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import { createHash } from "node:crypto";
import { ApiError, GandalfClient } from "../api/client";
import { MockGandalf } from "../api/mock";
import { mockRead } from "../api/mockRoutines";
import type { Routine } from "../api/routines";
import { MORE_PLACES } from "../lib/moreMenu";
import RoutineScreen, { runHow } from "../screens/RoutineScreen";
import RoutinesScreen, { routineLine } from "../screens/RoutinesScreen";
import { renderScreen, router, setParams } from "./helpers";

jest.mock("expo-router", () => {
	const h = jest.requireActual("./helpers");
	return {
		useRouter: () => h.router,
		useLocalSearchParams: () => h.params,
		useFocusEffect: () => {},
	};
});

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

beforeEach(() => {
	jest.clearAllMocks();
	setParams({});
});

describe("Routines list", () => {
	it("adds one by a sentence: the computer's read-back is confirmed before saving", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const propose = jest.spyOn(api, "proposeRoutine");
		const save = jest.spyOn(api, "saveRoutine");
		await renderScreen(<RoutinesScreen />, api);
		await fireEvent.press(await screen.findByTestId("routines-add"));
		await fireEvent.changeText(screen.getByTestId("routine-words"), "every weekday at 4pm send me tomorrow's visits");
		await fireEvent.press(screen.getByTestId("routine-read"));
		await waitFor(() => expect(propose).toHaveBeenCalledWith("every weekday at 4pm send me tomorrow's visits"));
		expect(await screen.findByText("Every weekday (Monday to Friday) at 4:00 PM Toronto time: send me tomorrow's visits. Save?")).toBeTruthy();
		expect(save).not.toHaveBeenCalled();
		await fireEvent.press(screen.getByTestId("confirm-sheet-yes"));
		await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
		const sent = save.mock.calls[0]![0];
		expect(sent.read_back_sha256).toBe(sha(sent.read_back));
		expect(await screen.findByTestId("routines-notice")).toHaveTextContent(/Saved\./);
	});

	it("shows the computer's question word for word and saves nothing", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const save = jest.spyOn(api, "saveRoutine");
		await renderScreen(<RoutinesScreen />, api);
		await fireEvent.press(await screen.findByTestId("routines-add"));
		await fireEvent.changeText(screen.getByTestId("routine-words"), "every Monday at 4, check invoices");
		await fireEvent.press(screen.getByTestId("routine-read"));
		expect(await screen.findByTestId("routine-question")).toHaveTextContent("4 in the morning or in the afternoon? Say 4 AM or 4 PM.");
		expect(save).not.toHaveBeenCalled();
	});

	it("pauses and runs now", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const pause = jest.spyOn(api, "pauseRoutine");
		const run = jest.spyOn(api, "runRoutine");
		await renderScreen(<RoutinesScreen />, api);
		const [first] = (await api.routines()).routines;
		await fireEvent.press(await screen.findByTestId(`routine-toggle-${first!.id}`));
		await waitFor(() => expect(pause).toHaveBeenCalledWith(first!.id));
		expect(await screen.findByText("Paused · Last: Done", { exact: false })).toBeTruthy();
		await fireEvent.press(screen.getByTestId(`routine-run-${first!.id}`));
		await waitFor(() => expect(run).toHaveBeenCalledWith(first!.id));
		expect(await screen.findByTestId("routines-notice")).toHaveTextContent(/waits in Approve/);
		// Twice: the computer says it is already waiting.
		await fireEvent.press(screen.getByTestId(`routine-run-${first!.id}`));
		expect(await screen.findByTestId("routines-notice")).toHaveTextContent(/already running/);
	});

	it("an older computer without routines says so plainly", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		jest.spyOn(api, "routines").mockRejectedValue(new ApiError("server", "not_found", "There is nothing here.", 404));
		await renderScreen(<RoutinesScreen />, api);
		expect(await screen.findByText(/doesn't have routines yet/)).toBeTruthy();
	});

	it("says why a routine is not moving", () => {
		const r = { attention_words: "Its time has passed and it hasn't run: the clock (pnpm clock) is not running on the computer." } as Routine;
		expect(routineLine(r, "America/Toronto")).toMatch(/pnpm clock/);
	});
});

describe("One routine", () => {
	it("shows its history and deletes after a confirm", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const [first] = (await api.routines()).routines;
		setParams({ id: first!.id });
		const remove = jest.spyOn(api, "deleteRoutine");
		await renderScreen(<RoutineScreen />, api);
		expect(await screen.findByText(/Two invoices are unpaid/)).toBeTruthy();
		expect(screen.getByText("On schedule")).toBeTruthy();
		await fireEvent.press(screen.getByTestId("routine-delete"));
		expect(remove).not.toHaveBeenCalled();
		await fireEvent.press(screen.getByTestId("confirm-sheet-yes"));
		await waitFor(() => expect(remove).toHaveBeenCalledWith(first!.id));
		expect(router.back).toHaveBeenCalled();
	});

	it("says a late run ran once", () => {
		expect(runHow({ trigger: "schedule", missed: 3 } as never)).toMatch(/run once, not repeated/);
		expect(runHow({ trigger: "run_now", missed: 0 } as never)).toBe("You asked to run it now");
	});
});

describe("plumbing", () => {
	it("is on More, for computers serving v2", () => {
		expect(MORE_PLACES.find((p) => p.key === "routines")).toMatchObject({ href: "/routines", needs: 2 });
	});

	it("the client sends exactly what was proposed", async () => {
		const calls: { url: string; init?: RequestInit }[] = [];
		const client = new GandalfClient({
			baseUrl: "https://office.example/m/v1",
			token: "t".repeat(20),
			fetch: async (url, init) => {
				calls.push({ url, ...(init ? { init } : {}) });
				return new Response(JSON.stringify({ routine: {} }), { status: 201, headers: { "content-type": "application/json" } });
			},
		});
		await client.saveRoutine({
			schedule: { kind: "weekly", days: [1], time: "08:00" },
			timezone: "America/Toronto",
			instruction: "check invoices",
			read_back: "x",
			question: "x Save?",
			read_back_sha256: "a".repeat(64),
			first_run_at: "2030-01-14T13:00:00.000Z",
		});
		expect(calls[0]!.url).toBe("https://office.example/m/v1/routines");
		expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({
			schedule: { kind: "weekly", days: [1], time: "08:00" },
			instruction: "check invoices",
			read_back_sha256: "a".repeat(64),
		});
		await client.runRoutine("abc/../x");
		expect(calls[1]!.url).toBe("https://office.example/m/v1/routines/abc%2F..%2Fx/run");
	});

	it("the mock asks rather than guesses", () => {
		expect(() => mockRead("check invoices")).toThrow(/When should I do this/);
		expect(mockRead("every Monday at 8, check invoices")).toEqual({ schedule: { kind: "weekly", days: [1], time: "08:00" }, instruction: "check invoices" });
	});
});
