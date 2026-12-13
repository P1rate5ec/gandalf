import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { ApiError, GandalfClient } from "../api/client";
import { MockGandalf } from "../api/mock";
import { groupsFor } from "../lib/moreMenu";
import StyleScreen, { formOf, overridesOf } from "../screens/StyleScreen";
import { renderScreen, setParams } from "./helpers";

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

describe("More > Your writing style", () => {
	it("is listed under Gandalf", () => {
		const gandalf = groupsFor([1, 2]).find((g) => g.title === "Gandalf");
		expect(gandalf?.places.map((p) => p.key)).toContain("style");
	});

	it("shows off and nothing learned at first, then switches on", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const flip = jest.spyOn(api, "switchStyle");
		await renderScreen(<StyleScreen />, api);
		expect(await screen.findByTestId("style-evidence")).toHaveTextContent(/needs 3 more/);
		expect(screen.getByTestId("style-part-greeting")).toHaveTextContent(/Not learned yet/);
		expect(screen.getByLabelText("Use my style, off")).toBeTruthy();
		await act(async () => {
			fireEvent(screen.getByTestId("style-switch"), "valueChange", true);
		});
		expect(flip).toHaveBeenCalledWith(true);
		expect(await screen.findByTestId("style-notice")).toHaveTextContent("Your style is on.");
		expect(screen.getByLabelText("Use my style, on")).toBeTruthy();
	});

	it("keeps settings typed in, and shows a refusal in plain words", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const save = jest.spyOn(api, "saveStyle");
		await renderScreen(<StyleScreen />, api);
		await fireEvent.changeText(await screen.findByTestId("style-greeting"), "Hey {name},");
		await fireEvent.changeText(screen.getByTestId("style-sign-off"), "none");
		await fireEvent.press(screen.getByTestId("style-tone-casual"));
		await fireEvent.changeText(screen.getByTestId("style-avoid"), "kindly, regarding");
		await fireEvent.press(screen.getByTestId("style-save"));
		expect(save).toHaveBeenCalledWith({ greeting: "Hey {name},", sign_off: null, formality: "casual", avoid: ["kindly", "regarding"] });
		expect(await screen.findByTestId("style-notice")).toHaveTextContent("Your settings are kept.");
		expect(screen.getByTestId("style-part-greeting")).toHaveTextContent(/Hey \{name\},.*Set by you/);

		await fireEvent.changeText(screen.getByTestId("style-sign-off"), "Call 555 0100");
		await fireEvent.press(screen.getByTestId("style-save"));
		expect(await screen.findByTestId("style-notice")).toHaveTextContent(/no numbers/);
	});

	it("shows before and after without changing anything", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		await api.saveStyle({ greeting: "Hey {name},", sign_off: "Thanks!" });
		await renderScreen(<StyleScreen />, api);
		await fireEvent.press(await screen.findByTestId("style-try"));
		expect(await screen.findByTestId("style-before")).toHaveTextContent("Your visit is on Tuesday at 9. Reply STOP to opt out.");
		expect(screen.getByTestId("style-after")).toHaveTextContent("Hey Sam, your visit is on Tuesday at 9. Thanks! Reply STOP to opt out.");
		expect(screen.getByText(/Added your greeting; Added your sign-off.*style is off/)).toBeTruthy();
	});

	it("learns from pasted messages, then forgets after a confirmation", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const reset = jest.spyOn(api, "resetStyle");
		await renderScreen(<StyleScreen />, api);
		for (const text of ["Hey Sam, all good. Thanks!", "Hey Jo, done. Thanks!", "Hey Lee, on our way. Thanks!"]) {
			await fireEvent.changeText(await screen.findByTestId("style-sample"), text);
			await fireEvent.press(screen.getByTestId("style-sample-send"));
			await waitFor(() => expect(screen.getByTestId("style-notice")).toHaveTextContent("Learned from it."));
		}
		expect(screen.getByTestId("style-evidence")).toHaveTextContent(/3 pasted/);
		expect(screen.getByTestId("style-part-greeting")).toHaveTextContent(/Hey \{name\},.*Learned/);
		await fireEvent.press(screen.getByTestId("style-reset"));
		expect(reset).not.toHaveBeenCalled();
		await fireEvent.press(await screen.findByTestId("confirm-sheet-yes"));
		expect(reset).toHaveBeenCalled();
		expect(await screen.findByTestId("style-notice")).toHaveTextContent("Your style is forgotten.");
		expect(screen.getByTestId("style-evidence")).toHaveTextContent(/0 pasted/);
	});

	it("an older computer without the style section shows an error with a retry", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		jest.spyOn(api, "style").mockRejectedValue(new ApiError("server", "not_found", "There is nothing here.", 404));
		await renderScreen(<StyleScreen />, api);
		expect(await screen.findByText(/nothing here/i)).toBeTruthy();
	});
});

describe("the form and the client", () => {
	it("empty boxes are learned; none is none; lists split on commas", () => {
		const f = formOf({ greeting: null, phrases: ["no worries"] });
		expect(f).toMatchObject({ greeting: "none", sign_off: "", formality: "learned", phrases: "no worries" });
		expect(overridesOf({ ...f, avoid: "kindly, , regarding" })).toEqual({ greeting: null, phrases: ["no worries"], avoid: ["kindly", "regarding"] });
	});

	it("speaks the style routes of the contract", async () => {
		const calls: { url: string; init?: RequestInit }[] = [];
		const fetch = jest.fn(async (url: string, init?: RequestInit) => {
			calls.push({ url, init });
			return new Response(JSON.stringify({ enabled: true }), { status: 200 });
		});
		const c = new GandalfClient({ baseUrl: "https://office.example/m/v1", token: "t".repeat(20), fetch });
		await c.style();
		await c.saveStyle({ greeting: "Hi {name}," });
		await c.switchStyle(false);
		await c.resetStyle();
		await c.addStyleSample("Hi there");
		await c.previewStyle("Your visit", "sms");
		expect(calls.map((x) => `${x.init?.method} ${x.url.replace("https://office.example/m/v1", "")} ${x.init?.body ?? ""}`)).toEqual([
			"GET /style ",
			'POST /style {"overrides":{"greeting":"Hi {name},"}}',
			'POST /style/switch {"on":false}',
			'POST /style/reset {"confirm":true}',
			'POST /style/samples {"text":"Hi there"}',
			'POST /style/preview {"text":"Your visit","channel":"sms"}',
		]);
	});
});
