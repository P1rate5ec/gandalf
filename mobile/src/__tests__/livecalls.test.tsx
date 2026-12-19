import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import { ApiError, GandalfClient } from "../api/client";
import { MockGandalf } from "../api/mock";
import { MORE_PLACES } from "../lib/moreMenu";
import LiveCallScreen, { liveRefusal, mergeTurns } from "../screens/LiveCallScreen";
import LiveScreen, { whoIsOn } from "../screens/LiveScreen";
import TextBackScreen from "../screens/TextBackScreen";
import ThreadScreen from "../screens/ThreadScreen";
import { renderScreen, setParams } from "./helpers";

jest.mock("expo-router", () => {
	const h = jest.requireActual("./helpers");
	const react = jest.requireActual("react");
	return {
		useRouter: () => h.router,
		useLocalSearchParams: () => h.params,
		// Runs the screen's focus work once, as on first showing.
		useFocusEffect: (cb: () => undefined | (() => void)) => react.useEffect(cb, [cb]),
	};
});

// Each screen asks once on showing and again after each act; the timed asking is not run here.
const NO_POLL = 3_600_000;
const yes = () => jest.fn(async () => ({ ok: true as const }));

beforeEach(() => {
	jest.clearAllMocks();
	setParams({});
});

describe("Live now", () => {
	it("lists the calls and chats in progress, with what they seem to want", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const [call] = (await api.live()).calls;
		await renderScreen(<LiveScreen pollMs={NO_POLL} />, api);
		expect(await screen.findByTestId(`live-intent-${call!.id}`)).toHaveTextContent("Wants: gutter cleaning");
		expect(screen.getByText("Someone on the website")).toBeTruthy();
	});

	it("an older computer without live calls says so plainly", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		jest.spyOn(api, "live").mockRejectedValue(new ApiError("server", "not_found", "There is nothing here.", 404));
		await renderScreen(<LiveScreen pollMs={NO_POLL} />, api);
		expect(await screen.findByText(/doesn't have live calls yet/)).toBeTruthy();
	});

	it("names who is on the line", () => {
		expect(whoIsOn({ contact: null, from: "+15550100142", channel: "call" })).toBe("+15550100142");
		expect(whoIsOn({ contact: null, from: null, channel: "call" })).toBe("Unknown caller");
	});
});

describe("One live call", () => {
	it("asks Face ID once, then sends a line the receptionist says at its next turn", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const [call] = (await api.live()).calls;
		setParams({ id: call!.id });
		const confirm = yes();
		const say = jest.spyOn(api, "liveSay");
		await renderScreen(<LiveCallScreen pollMs={NO_POLL} confirm={confirm} />, api);
		expect(await screen.findByTestId("live-turn-2")).toHaveTextContent(/gutters are overflowing/);
		await fireEvent.changeText(screen.getByTestId("live-line"), "Someone can come Tuesday morning.");
		await fireEvent.press(screen.getByTestId("live-say"));
		await waitFor(() => expect(say).toHaveBeenCalledWith(call!.id, "Someone can come Tuesday morning."));
		expect(confirm).toHaveBeenCalledTimes(1);
		expect(await screen.findByTestId("live-notice")).toHaveTextContent(/when the caller next stops talking/);
		expect(await screen.findByText(/I have a message from the team: Someone can come Tuesday morning\./)).toBeTruthy();
		// The second line needs no second Face ID.
		await fireEvent.changeText(screen.getByTestId("live-line"), "Thanks for waiting.");
		await fireEvent.press(screen.getByTestId("live-say"));
		await waitFor(() => expect(say).toHaveBeenCalledTimes(2));
		expect(confirm).toHaveBeenCalledTimes(1);
	});

	it("Face ID refused sends nothing", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const [call] = (await api.live()).calls;
		setParams({ id: call!.id });
		const no = jest.fn(async () => ({ ok: false as const, reason: "cancelled" as const, message: "Not approved." }));
		const say = jest.spyOn(api, "liveSay");
		await renderScreen(<LiveCallScreen pollMs={NO_POLL} confirm={no} />, api);
		await fireEvent.changeText(await screen.findByTestId("live-line"), "Hello");
		await fireEvent.press(screen.getByTestId("live-say"));
		expect(await screen.findByTestId("live-notice")).toHaveTextContent("Not approved.");
		expect(say).not.toHaveBeenCalled();
	});

	it("a figure is refused in the computer's own words", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const [call] = (await api.live()).calls;
		setParams({ id: call!.id });
		await renderScreen(<LiveCallScreen pollMs={NO_POLL} confirm={yes()} />, api);
		await fireEvent.changeText(await screen.findByTestId("live-line"), "It will cost $450.");
		await fireEvent.press(screen.getByTestId("live-say"));
		expect(await screen.findByTestId("live-notice")).toHaveTextContent(/Send the figure in a quote instead/);
	});

	it("I'll call them back: confirmed, the receptionist wraps up and the call ends", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const [call] = (await api.live()).calls;
		setParams({ id: call!.id });
		const back = jest.spyOn(api, "liveCallback");
		await renderScreen(<LiveCallScreen pollMs={NO_POLL} confirm={yes()} />, api);
		await fireEvent.press(await screen.findByTestId("live-callback"));
		expect(back).not.toHaveBeenCalled();
		await fireEvent.press(screen.getByTestId("confirm-sheet-yes"));
		await waitFor(() => expect(back).toHaveBeenCalledWith(call!.id), { timeout: 3000 });
		expect(await screen.findByTestId("live-ended")).toBeTruthy();
		expect(screen.getByText(/going to call you back shortly/)).toBeTruthy();
	});

	it("a web chat is taken over, then handed back", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const chat = (await api.live()).calls.find((c) => c.channel === "web_chat");
		setParams({ id: chat!.id });
		await renderScreen(<LiveCallScreen pollMs={NO_POLL} confirm={yes()} />, api);
		await fireEvent.press(await screen.findByTestId("live-take-over"));
		await fireEvent.press(screen.getByTestId("confirm-sheet-yes"));
		expect(await screen.findByTestId("live-hand-back", {}, { timeout: 3000 })).toBeTruthy();
		expect(await screen.findByText(/has joined this chat/)).toBeTruthy();
	});

	it("shows new words once each", () => {
		const a = { seq: 1, role: "caller" as const, text: "a", at: "" };
		const b = { seq: 2, role: "assistant" as const, text: "b", at: "" };
		expect(mergeTurns([a], [a, b])).toEqual([a, b]);
		expect(liveRefusal(new ApiError("server", "not_chat", "Only a web chat can be taken over.", 409))).toBe("Only a web chat can be taken over.");
	});
});

describe("Missed-call text-back", () => {
	it("is off and waits for a yes by default; saving words asks Face ID", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const confirm = yes();
		const saveWords = jest.spyOn(api, "saveTextBackWords");
		await renderScreen(<TextBackScreen confirm={confirm} />, api);
		expect(await screen.findByLabelText("Text back missed calls, off")).toBeTruthy();
		expect(screen.getByTestId("text-back-blocker-no_words")).toBeTruthy();
		expect(screen.getByLabelText("Each text waits for my yes").props.accessibilityState).toMatchObject({ selected: true });
		await fireEvent.changeText(screen.getByTestId("text-back-words"), "Sorry we missed you.");
		await fireEvent.press(screen.getByTestId("text-back-save"));
		expect(await screen.findByTestId("text-back-notice")).toHaveTextContent(/business_name/);
		await fireEvent.changeText(screen.getByTestId("text-back-words"), "Hi, {{business_name}} here. Sorry we missed your call. Reply STOP to opt out.");
		await fireEvent.press(screen.getByTestId("text-back-save"));
		await waitFor(() => expect(saveWords).toHaveBeenCalledTimes(2));
		expect(confirm).toHaveBeenCalledTimes(2);
		expect(await screen.findByTestId("text-back-notice")).toHaveTextContent(/Saved/);
	});

	it("sending by itself takes a confirm and Face ID", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const set = jest.spyOn(api, "setTextBack");
		const confirm = yes();
		await renderScreen(<TextBackScreen confirm={confirm} />, api);
		await fireEvent.press(await screen.findByTestId("text-back-sending-automatic"));
		expect(set).not.toHaveBeenCalled();
		await fireEvent.press(screen.getByTestId("confirm-sheet-yes"));
		await waitFor(() => expect(set).toHaveBeenCalledWith({ sending: "automatic" }), { timeout: 3000 });
		expect(confirm).toHaveBeenCalledTimes(1);
	});
});

describe("Reply by text from a thread", () => {
	it("drafts a reply that waits for the owner's yes", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const threads = (await api.inbox()).threads;
		let texted: string | null = null;
		for (const t of threads) {
			const th = await api.thread(t.contact_id);
			if (th.items.some((it) => it.direction === "in" && it.channel === "sms") && th.contact.phone) texted = t.contact_id;
		}
		setParams({ contactId: texted! });
		const reply = jest.spyOn(api, "replyInThread");
		await renderScreen(<ThreadScreen confirm={yes()} />, api);
		await fireEvent.changeText(await screen.findByTestId("thread-reply-words"), "Yes, turn the water off at the main.");
		await fireEvent.press(screen.getByTestId("thread-reply-send"));
		await waitFor(() => expect(reply).toHaveBeenCalledWith(texted, "Yes, turn the water off at the main."));
		expect(await screen.findByTestId("thread-notice")).toHaveTextContent(/nothing goes out until you do/);
	});
});

describe("plumbing", () => {
	it("is on More, for computers serving v2", () => {
		expect(MORE_PLACES.find((p) => p.key === "live")).toMatchObject({ href: "/live", needs: 2 });
		expect(MORE_PLACES.find((p) => p.key === "text-back")).toMatchObject({ href: "/text-back", needs: 2 });
	});

	it("the client asks for new words only and sends the line as written", async () => {
		const calls: { url: string; body: unknown }[] = [];
		const client = new GandalfClient({
			baseUrl: "https://office.example/m/v1",
			token: "t".repeat(20),
			fetch: async (url, init) => {
				calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
				return new Response(JSON.stringify({ request_id: "r", state: "waiting" }), { status: 200, headers: { "content-type": "application/json" } });
			},
		});
		await client.liveCall("abc", 7);
		await client.liveSay("abc", "On my way.");
		await client.replyInThread("c1", "Thanks");
		expect(calls.map((c) => c.url)).toEqual([
			"https://office.example/m/v1/live/abc?after=7",
			"https://office.example/m/v1/live/abc/say",
			"https://office.example/m/v1/inbox/c1/reply",
		]);
		expect(calls[1]!.body).toEqual({ text: "On my way." });
		expect(calls[2]!.body).toEqual({ body: "Thanks" });
	});
});
