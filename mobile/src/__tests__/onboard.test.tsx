import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { GandalfClient } from "../api/client";
import { MockGandalf } from "../api/mock";
import type { WebsiteFact } from "../api/onboard";
import { groupsFor } from "../lib/moreMenu";
import ImportWebsiteScreen from "../screens/ImportWebsiteScreen";
import PracticeCallScreen from "../screens/PracticeCallScreen";
import SetupScreen from "../screens/SetupScreen";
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

describe("More > Setup (D-164)", () => {
	it("is listed under Gandalf", () => {
		const gandalf = groupsFor([1, 2]).find((g) => g.title === "Gandalf");
		expect(gandalf?.places.map((p) => p.key)).toContain("setup");
	});

	it("shows each step with its state, and goes where a step is done", async () => {
		await renderScreen(<SetupScreen />);
		expect(await screen.findByTestId("setup-progress")).toHaveTextContent("1 of 6 steps done");
		expect(screen.getByLabelText(/^Phone paired: Done/)).toBeTruthy();
		expect(screen.getByLabelText(/^Connections, optional: To do/)).toBeTruthy();
		await fireEvent.press(screen.getByTestId("setup-go-business"));
		expect(router.push).toHaveBeenCalledWith("/setup/import");
		await fireEvent.press(screen.getByTestId("setup-practice"));
		expect(router.push).toHaveBeenCalledWith("/setup/practice");
	});
});

describe("Import from website", () => {
	it("reads the site, shows each fact beside its words and page, and accepts or rejects one by one", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const accept = jest.spyOn(api, "acceptFact");
		await renderScreen(<ImportWebsiteScreen />, api);
		await fireEvent.changeText(await screen.findByTestId("import-address"), "www.birchline.example.com");
		await fireEvent.press(screen.getByTestId("import-read"));
		expect(await screen.findByTestId("import-notice")).toHaveTextContent(/6 facts found\. Nothing is saved until you accept it\./);
		expect(screen.getByTestId("fact-quote-topics.warranty")).toHaveTextContent("“Every job comes with a two-year workmanship warranty on labour.”");
		expect(screen.getAllByText("on https://www.birchline.example.com/").length).toBeGreaterThan(0);

		await fireEvent.press(screen.getByTestId("fact-accept-topics.warranty"));
		const sent = accept.mock.calls[0]?.[0] as WebsiteFact;
		expect(sent.path).toBe("topics.warranty");
		expect(sent.value_json).toContain("two-year workmanship warranty");
		expect(await screen.findByTestId("import-notice")).toHaveTextContent(/Saved: Warranty\. .*next restart/);
		expect(screen.queryByTestId("fact-accept-topics.warranty")).toBeNull();

		await fireEvent.press(screen.getByTestId("fact-reject-business.name"));
		expect(await screen.findByTestId("import-notice")).toHaveTextContent("Not saved: Business name. Your business file is unchanged.");
		expect((await api.setup()).steps.find((s) => s.key === "business")?.state).toBe("todo");
	});

	it("says in plain words why an address is not read", async () => {
		await renderScreen(<ImportWebsiteScreen />);
		await fireEvent.changeText(await screen.findByTestId("import-address"), "http://192.168.1.10/admin");
		await fireEvent.press(screen.getByTestId("import-read"));
		expect(await screen.findByTestId("import-notice")).toHaveTextContent(/not an address Gandalf reads/);
	});

	it("an accept of a value that changed is refused and nothing is saved", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const read = await api.importWebsite("birchline.example.com");
		const f = read.facts[0] as WebsiteFact;
		await expect(api.acceptFact({ ...f, value_json: '"Someone Else"' })).rejects.toMatchObject({ code: "changed" });
		expect((await api.websiteImport()).facts.find((x) => x.proposal_id === f.proposal_id)?.state).toBe("proposed");
	});
});

describe("Practice call", () => {
	it("is labelled practice, shows the lines one by one, and says what was just accepted", async () => {
		jest.useFakeTimers();
		try {
			const api = new MockGandalf({ delayMs: 0 });
			await renderScreen(<PracticeCallScreen />, api);
			expect(await screen.findByTestId("practice-label")).toHaveTextContent(/PRACTICE/);
			await fireEvent.press(screen.getByTestId("practice-ask-warranty"));
			expect(await screen.findByTestId("practice-line-0")).toBeTruthy();
			expect(screen.queryByTestId("practice-line-2")).toBeNull();
			await act(async () => {
				jest.advanceTimersByTime(2000);
			});
			expect(screen.getByLabelText(/^Receptionist: I don't have that information/)).toBeTruthy();
			expect(screen.getByTestId("practice-note")).toHaveTextContent(/Nothing reached a phone line or a customer/);

			const read = await api.importWebsite("birchline.example.com");
			await api.acceptFact(read.facts.find((f) => f.path === "topics.warranty") as WebsiteFact);
			await fireEvent.press(screen.getByTestId("practice-ask-warranty"));
			await waitFor(() => expect(screen.getByTestId("practice-show-all")).toBeTruthy());
			await fireEvent.press(screen.getByTestId("practice-show-all"));
			expect(screen.getByLabelText("Caller: What warranty do you give?")).toBeTruthy();
			expect(screen.getByLabelText("Receptionist: Every job comes with a two-year workmanship warranty on labour.")).toBeTruthy();
		} finally {
			jest.useRealTimers();
		}
	});
});

describe("the client", () => {
	it("calls the onboard routes with the exact value shown", async () => {
		const calls: { url: string; init?: RequestInit }[] = [];
		const fetch = async (url: string, init?: RequestInit) => {
			calls.push({ url, ...(init ? { init } : {}) });
			return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
		};
		const c = new GandalfClient({ baseUrl: "https://office.example/m/v1", token: "t".repeat(20), fetch });
		const fact = { proposal_id: "00000000-0000-4000-8000-000000000001", path: "business.name", value_json: '"Birchline"' } as WebsiteFact;
		await c.setup();
		await c.websiteImport();
		await c.importWebsite("birchline.example.com");
		await c.acceptFact(fact);
		await c.rejectFact(fact.proposal_id);
		await c.practiceQuestions();
		await c.practiceCall("warranty");
		expect(calls.map((x) => `${x.init?.method} ${x.url.replace("https://office.example/m/v1", "")} ${x.init?.body ?? ""}`)).toEqual([
			"GET /onboard/setup ",
			"GET /onboard/import ",
			'POST /onboard/import {"address":"birchline.example.com"}',
			'POST /onboard/facts/00000000-0000-4000-8000-000000000001/accept {"path":"business.name","value_json":"\\"Birchline\\""}',
			"POST /onboard/facts/00000000-0000-4000-8000-000000000001/reject ",
			"GET /onboard/practice ",
			'POST /onboard/practice {"name":"warranty"}',
		]);
	});
});
