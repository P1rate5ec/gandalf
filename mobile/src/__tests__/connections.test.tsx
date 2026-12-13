import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { ApiError, GandalfClient } from "../api/client";
import { MockGandalf } from "../api/mock";
import { groupsFor } from "../lib/moreMenu";
import ConnectionsScreen, { STATE_WORDS } from "../screens/ConnectionsScreen";
import { renderScreen } from "./helpers";

jest.mock("expo-router", () => {
	const h = jest.requireActual("./helpers");
	return {
		useRouter: () => h.router,
		useLocalSearchParams: () => h.params,
		useFocusEffect: () => {},
	};
});

const yes = () => jest.fn(async () => ({ ok: true as const }));
const no = () => jest.fn(async () => ({ ok: false as const, reason: "cancelled" as const, message: "Not approved." }));
const tick = () => act(async () => new Promise((r) => setTimeout(r, 480)));

beforeEach(() => jest.clearAllMocks());

describe("Connections screen", () => {
	it("lists each connection with its state in words and the connect command when not connected", async () => {
		await renderScreen(<ConnectionsScreen />);
		expect(await screen.findByText("Gmail")).toBeTruthy();
		expect(screen.getByText("Google Calendar")).toBeTruthy();
		expect(screen.getByText("QuickBooks Online")).toBeTruthy();
		expect(screen.getByText(STATE_WORDS.not_connected.label)).toBeTruthy();
		expect(screen.getByTestId("connect-how-quickbooks")).toHaveTextContent(/pnpm connect quickbooks/);
		expect(screen.queryByTestId("connect-how-gmail")).toBeNull();
		expect(screen.getByTestId("connections-how")).toHaveTextContent(/on the computer/);
		expect(screen.getByTestId("last-read-calendar")).toHaveTextContent(/4 busy times read/);
	});

	it("switches a connection on and off through the API", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const sw = jest.spyOn(api, "switchConnection");
		await renderScreen(<ConnectionsScreen />, api);
		const gmail = await screen.findByTestId("connection-switch-gmail");
		expect(gmail.props.value).toBe(false);
		await fireEvent(gmail, "valueChange", true);
		await waitFor(() => expect(screen.getByTestId("connection-switch-gmail").props.value).toBe(true));
		expect(sw).toHaveBeenCalledWith("gmail", true);
		expect(screen.getByLabelText("Gmail, on")).toBeTruthy();
	});

	it("narrows the uses, and a use not allowed at sign-in cannot be switched on", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const uses = jest.spyOn(api, "setConnectionUses");
		await renderScreen(<ConnectionsScreen />, api);
		const write = await screen.findByTestId("use-calendar-write_visits");
		expect(write.props.disabled ?? write.props.accessibilityState?.disabled).toBe(true);
		expect(screen.getByLabelText("Add visits, off, not allowed")).toBeTruthy();
		await fireEvent(screen.getByTestId("use-gmail-draft_replies"), "valueChange", false);
		await waitFor(() => expect(uses).toHaveBeenCalledWith("gmail", ["read_inquiries"]));
		await waitFor(() => expect(screen.getByTestId("use-gmail-draft_replies").props.value).toBe(false));
	});

	it("shows the server's plain words when a change is refused", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		jest.spyOn(api, "switchConnection").mockRejectedValue(new ApiError("server", "no_uses", "Turn on at least one use first.", 409));
		await renderScreen(<ConnectionsScreen />, api);
		await fireEvent(await screen.findByTestId("connection-switch-gmail"), "valueChange", true);
		expect(await screen.findByText("Turn on at least one use first. Nothing was done.")).toBeTruthy();
		expect(screen.getByTestId("connection-switch-gmail").props.value).toBe(false);
	});

	it("reads now only when on, and says what was read", async () => {
		await renderScreen(<ConnectionsScreen />);
		expect(await screen.findByTestId("sync-calendar")).toBeTruthy();
		expect(screen.queryByTestId("sync-gmail")).toBeNull();
		await fireEvent.press(screen.getByTestId("sync-calendar"));
		expect(await screen.findByTestId("connections-result")).toHaveTextContent(/Google Calendar: 4 busy times read/);
	});

	it("disconnects only after Face ID, and then shows how to connect again", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const gone = jest.spyOn(api, "disconnectConnection");
		const confirm = yes();
		await renderScreen(<ConnectionsScreen confirm={confirm} />, api);
		await fireEvent.press(await screen.findByTestId("disconnect-gmail"));
		await tick();
		// Review F-5 (D-161): said before the yes, since Google's revocation would end both.
		expect(screen.getByText(/Gmail and Google Calendar share one Google permission/)).toBeTruthy();
		await fireEvent.press(screen.getByTestId("confirm-sheet-yes"));
		await tick();
		expect(confirm).toHaveBeenCalled();
		expect(gone).toHaveBeenCalledWith("gmail");
		expect(await screen.findByTestId("connect-how-gmail")).toHaveTextContent(/pnpm connect gmail/);
	});

	it("does not disconnect when Face ID says no", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const gone = jest.spyOn(api, "disconnectConnection");
		await renderScreen(<ConnectionsScreen confirm={no()} />, api);
		await fireEvent.press(await screen.findByTestId("disconnect-gmail"));
		await tick();
		await fireEvent.press(screen.getByTestId("confirm-sheet-yes"));
		await tick();
		expect(gone).not.toHaveBeenCalled();
		expect(screen.queryByTestId("connect-how-gmail")).toBeNull();
	});
});

describe("Connections in More", () => {
	it("is listed under More", () => {
		const places = groupsFor().flatMap((g) => g.places.map((p) => p.href));
		expect(places).toContain("/connections");
	});
});

describe("GandalfClient connections", () => {
	type Call = { url: string; init: RequestInit | undefined };
	const client = (calls: Call[], body: unknown) =>
		new GandalfClient({
			baseUrl: "https://office.example",
			token: "t",
			fetch: async (url: string, init?: RequestInit) => {
				calls.push({ url, init });
				return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
			},
		});

	it("calls each connections route with the documented body", async () => {
		const calls: Call[] = [];
		const c = client(calls, {});
		await c.connections();
		await c.switchConnection("gmail", true);
		await c.setConnectionUses("calendar", ["busy_times"]);
		await c.syncConnection("quickbooks");
		await c.disconnectConnection("gmail");
		await c.quickBooksInvoices();
		expect(calls.map((x) => `${x.init?.method ?? "GET"} ${x.url.replace("https://office.example/m/v1", "")}`)).toEqual([
			"GET /connections",
			"POST /connections/gmail/switch",
			"POST /connections/calendar/uses",
			"POST /connections/quickbooks/sync",
			"POST /connections/gmail/disconnect",
			"GET /connections/quickbooks/invoices",
		]);
		expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({ on: true });
		expect(JSON.parse(String(calls[2]?.init?.body))).toEqual({ uses: ["busy_times"] });
	});
});
