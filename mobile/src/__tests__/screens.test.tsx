import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { createHash } from "node:crypto";
import { Text } from "react-native";
import { GandalfClient } from "../api/client";
import { MockGandalf } from "../api/mock";
import ApproveScreen from "../screens/ApproveScreen";
import AskScreen, { VOICE_NOTE } from "../screens/AskScreen";
import ThreadScreen from "../screens/ThreadScreen";
import TodayScreen from "../screens/TodayScreen";
import { SessionProvider, useSession } from "../session/SessionContext";
import { PAIRING, renderScreen, router, setParams } from "./helpers";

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

describe("Today", () => {
	it("shows the brief, the simulation banner, and needs-you cards that go to their tab", async () => {
		await renderScreen(<TodayScreen />);
		expect(await screen.findByTestId("brief")).toHaveTextContent(/Okafor kitchen/);
		expect(await screen.findByText("Simulation: nothing real is sent")).toBeTruthy();
		await fireEvent.press(screen.getByTestId("needs-ny2"));
		expect(router.push).toHaveBeenCalledWith("/thread/c_raman");
		await fireEvent.press(screen.getByTestId("ask-mic"));
		expect(router.push).toHaveBeenCalledWith("/ask?voice=1");
	});

	it("shows an offline state with retry when the computer can't be reached", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const offline = Object.assign(Object.create(Object.getPrototypeOf(api)), api, {
			today: () => Promise.reject(new (jest.requireActual("../api/client").ApiError)("offline", "offline", "x", null)),
		});
		await renderScreen(<TodayScreen />, offline);
		expect(await screen.findByText("Can't reach your computer")).toBeTruthy();
		expect(screen.getByText("Try again")).toBeTruthy();
	});
});

describe("Inbox thread", () => {
	it("labels simulated sends honestly and never as sent", async () => {
		setParams({ contactId: "c_raman" });
		await renderScreen(<ThreadScreen />);
		expect(await screen.findByText("Simulated, not sent")).toBeTruthy();
		expect(screen.queryByText("Sent")).toBeNull();
		expect(screen.getByText("Waiting for your OK")).toBeTruthy();
		expect(screen.getByTestId("call-button")).toBeTruthy();
	});

	it("shows Sent only for real sends", async () => {
		setParams({ contactId: "c_okafor" });
		await renderScreen(<ThreadScreen />);
		expect(await screen.findByText("Sent")).toBeTruthy();
		expect(screen.queryByText("Simulated, not sent")).toBeNull();
	});
});

describe("Approve", () => {
	it("approves with the digest of the payload it showed", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const spy = jest.spyOn(api, "answerApproval");
		await renderScreen(<ApproveScreen confirm={async () => ({ ok: true })} />, api);
		const payload = await screen.findByTestId("approval-payload-ap3");
		const text = String(payload.props.children);
		await fireEvent.press(screen.getByTestId("approve-ap3"));
		await waitFor(() => expect(spy).toHaveBeenCalled());
		expect(spy).toHaveBeenCalledWith("ap3", "approve", createHash("sha256").update(text, "utf8").digest("hex"));
		expect(await screen.findByTestId("approve-notice")).toHaveTextContent(/Approved\. Simulation: nothing real was sent\./);
		await waitFor(() => expect(screen.queryByTestId("approval-ap3")).toBeNull());
	});

	it("does not approve money without the biometric check", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const spy = jest.spyOn(api, "answerApproval");
		const confirm = jest.fn(async () => ({ ok: false as const, reason: "cancelled" as const, message: "Not approved." }));
		await renderScreen(<ApproveScreen confirm={confirm} />, api);
		expect(await screen.findByTestId("approval-money-ap1")).toHaveTextContent("$11,526.00");
		await fireEvent.press(screen.getByTestId("approve-ap1"));
		expect(await screen.findByTestId("approve-notice")).toHaveTextContent("Not approved.");
		expect(confirm).toHaveBeenCalled();
		expect(spy).not.toHaveBeenCalled();
	});

	it("declines without asking for Face ID", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const confirm = jest.fn();
		await renderScreen(<ApproveScreen confirm={confirm} />, api);
		await fireEvent.press(await screen.findByTestId("decline-ap1"));
		expect(await screen.findByTestId("approve-notice")).toHaveTextContent(/Declined/);
		expect(confirm).not.toHaveBeenCalled();
	});
});

describe("Ask", () => {
	it("says voice is coming instead of pretending", async () => {
		await renderScreen(<AskScreen pollMs={10} />);
		await fireEvent.press(screen.getByTestId("ask-voice"));
		expect(screen.getByText(VOICE_NOTE)).toBeTruthy();
	});

	it("shows steps while running, then the reply", async () => {
		await renderScreen(<AskScreen pollMs={10} />);
		await fireEvent.changeText(screen.getByTestId("ask-input"), "Who owes me money?");
		await fireEvent.press(screen.getByTestId("ask-send"));
		expect(await screen.findByTestId("ask-steps")).toBeTruthy();
		expect(await screen.findByText(/You're owed \$14,862\.50/)).toBeTruthy();
	});

	it("stop everything asks first", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const spy = jest.spyOn(api, "stopEverything");
		await renderScreen(<AskScreen pollMs={10} />, api);
		await fireEvent.press(screen.getByTestId("stop-everything"));
		expect(spy).not.toHaveBeenCalled();
		await fireEvent.press(await screen.findByTestId("confirm-sheet-yes"));
		await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
		expect(await screen.findByText(/Everything stopped/)).toBeTruthy();
	});
});

describe("401 goes back to pairing", () => {
	function Status() {
		const s = useSession();
		return <Text testID="status">{s.status}</Text>;
	}
	it("forgets the pairing when the computer says unpaired", async () => {
		const client = new GandalfClient({
			baseUrl: PAIRING.baseUrl,
			token: "revoked",
			fetch: async () => new Response(JSON.stringify({ error: "unpaired" }), { status: 401 }),
		});
		// The real provider builds its own client; give it the 401 through fetch.
		const realFetch = global.fetch;
		global.fetch = (async () => new Response(JSON.stringify({ error: "unpaired" }), { status: 401 })) as typeof fetch;
		try {
			await render(
				<SessionProvider initialPairing={PAIRING} mock={false}>
					<Status />
				</SessionProvider>,
			);
			await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("unpaired"));
		} finally {
			global.fetch = realFetch;
		}
		await act(async () => {
			await expect(client.me()).rejects.toMatchObject({ kind: "unpaired" });
		});
	});
});
