// Lane settler: the phone's "Mark lead won" offer on an accepted estimate (FL-273, D-183), More >
// Usage and the low-headroom warning on Today (D-184).
import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import { GandalfClient } from "../api/client";
import { MockGandalf } from "../api/mock";
import type { Usage } from "../api/usage";
import { groupsFor } from "../lib/moreMenu";
import EstimateScreen from "../screens/EstimateScreen";
import TodayScreen, { usageWarningOf } from "../screens/TodayScreen";
import UsageScreen from "../screens/UsageScreen";
import { renderScreen, router, setParams } from "./helpers";

jest.mock("expo-router", () => {
	const h = jest.requireActual("./helpers");
	return {
		useRouter: () => h.router,
		useLocalSearchParams: () => h.params,
		useFocusEffect: () => {},
	};
});

beforeEach(() => {
	jest.clearAllMocks();
	setParams({});
});

const U = (n: number) => `7c0f2a1e-5b3d-4e6f-8a9b-${String(n).padStart(12, "0")}`;
const WARN =
	"Calls with no caller ID: 45 of 50 in the last 24 hours (90%). A call over a limit is answered by fixed lines that take a message for a callback, without the assistant.";

async function usageOf(api: MockGandalf, over: Partial<Usage> = {}): Promise<Usage> {
	return { ...(await api.usage()), ...over };
}

describe("FL-273: Mark lead won on the phone's estimate", () => {
	it("is not offered while the estimate is out; offered once accepted; one tap marks it and the offer goes", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const sent = U(205);
		const e = await api.estimate(sent);
		expect(e.suggestion).toBeNull();
		await api.stepEstimate(sent, { version: e.version, total_minor: e.total.minor, number: e.number }, "accepted");
		const won = jest.spyOn(api, "markLeadWon");
		setParams({ id: sent });
		await renderScreen(<EstimateScreen />, api);
		expect(await screen.findByTestId("estimate-suggestion")).toHaveTextContent(/Mark lead won.*accepted this estimate/);
		await fireEvent.press(screen.getByTestId("estimate-lead-won"));
		await waitFor(() => expect(won).toHaveBeenCalledWith(sent));
		expect(won).toHaveBeenCalledTimes(1);
		expect(await screen.findByTestId("estimate-notice")).toHaveTextContent("The lead is marked won.");
		await waitFor(() => expect(screen.queryByTestId("estimate-suggestion")).toBeNull());
	});

	it("an older computer that sends no suggestion shows no offer", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const real = api.estimate.bind(api);
		jest.spyOn(api, "estimate").mockImplementation(async (id) => {
			const { suggestion: _s, ...rest } = await real(id);
			return { ...rest, state: "accepted" };
		});
		setParams({ id: U(205) });
		await renderScreen(<EstimateScreen />, api);
		expect(await screen.findByTestId("estimate-total")).toBeTruthy();
		expect(screen.queryByTestId("estimate-suggestion")).toBeNull();
	});
});

describe("More > Usage", () => {
	it("is listed in More", () => {
		expect(groupsFor().flatMap((g) => g.places.map((p) => p.href))).toContain("/usage");
	});

	it("shows the computer's counts, the caps, and spend as not measured, never zero", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		await renderScreen(<UsageScreen />, api);
		expect(await screen.findByText("Calls handled")).toBeTruthy();
		expect(screen.getByText("64")).toBeTruthy();
		expect(screen.getByText("41")).toBeTruthy();
		expect(screen.getAllByText("Not measured yet")).toHaveLength(2);
		expect(screen.getByTestId("usage-spend-note")).toBeTruthy();
		expect(screen.getByTestId("usage-cap-max_calls_per_day")).toHaveTextContent(/7 of 500 \(1%\)/);
		expect(screen.queryByTestId("usage-warning")).toBeNull();
	});

	it("shows the computer's warning when a cap is close", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		jest.spyOn(api, "usage").mockResolvedValue(await usageOf(api, { warning: WARN }));
		await renderScreen(<UsageScreen />, api);
		expect(await screen.findByTestId("usage-warning")).toHaveTextContent(WARN);
	});
});

describe("Today: the low-headroom warning", () => {
	it("is shown at the top when the computer warns, and opens Usage", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		jest.spyOn(api, "usage").mockResolvedValue(await usageOf(api, { warning: WARN }));
		await renderScreen(<TodayScreen />, api);
		const card = await screen.findByTestId("today-usage-warning");
		expect(card).toHaveTextContent(/Close to a call limit.*45 of 50/);
		await fireEvent.press(card);
		expect(router.push).toHaveBeenCalledWith("/usage");
	});

	it("is not shown under the warning level, nor when /usage fails; Today still shows", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		await renderScreen(<TodayScreen />, api);
		expect(await screen.findByTestId("brief")).toBeTruthy();
		expect(screen.queryByTestId("today-usage-warning")).toBeNull();

		const old = new MockGandalf({ delayMs: 0 });
		jest.spyOn(old, "usage").mockRejectedValue(new Error("404"));
		await renderScreen(<TodayScreen />, old);
		expect(await screen.findByTestId("brief")).toBeTruthy();
		expect(screen.queryByTestId("today-usage-warning")).toBeNull();
	});

	it("usageWarningOf reads only a non-empty warning", () => {
		expect(usageWarningOf(null)).toBeNull();
		expect(usageWarningOf({ warning: null })).toBeNull();
		expect(usageWarningOf({ warning: "  " })).toBeNull();
		expect(usageWarningOf({ warning: WARN })).toBe(WARN);
	});
});

describe("GandalfClient usage and lead-won", () => {
	it("calls the documented routes", async () => {
		const calls: string[] = [];
		const c = new GandalfClient({
			baseUrl: "https://office.example",
			token: "t",
			fetch: async (url: string, init?: RequestInit) => {
				calls.push(`${init?.method ?? "GET"} ${url.replace("https://office.example/m/v1", "")}`);
				return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
			},
		});
		await c.usage();
		await c.markLeadWon("e 1");
		expect(calls).toEqual(["GET /usage", "POST /estimates/e%201/lead-won"]);
	});
});
