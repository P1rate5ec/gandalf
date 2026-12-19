// Lane pushvoice (D-158): push alerts and hold-to-talk on the phone, against the practice computer
// and the Jest doubles of expo-notifications and expo-audio (jest.setup.ts).
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { ApiError, GandalfClient, HEAR_TIMEOUT_MS } from "../api/client";
import { MockGandalf } from "../api/mock";
import { PUSH_WORDS, pushHref, turnOnPush } from "../lib/push";
import { soundsLikeApproval, uploadOf, VOICE_WORDS } from "../lib/voice";
import AskScreen, { HEARD_NOTE, NO_SPOKEN_APPROVAL, VOICE_NOTE } from "../screens/AskScreen";
import { ALERT_WORDS } from "../screens/parts/AlertsAndVoice";
import SettingsScreen from "../screens/SettingsScreen";
import TodayScreen from "../screens/TodayScreen";
import { loadPrefs } from "../session/prefs";
import { renderScreen, router, setParams } from "./helpers";

const mockProject: { id: string | null } = { id: null };
jest.mock("expo-constants", () => ({
	__esModule: true,
	default: {
		easConfig: null,
		get expoConfig() {
			return { name: "Gandalf", slug: "gandalf", ...(mockProject.id ? { extra: { eas: { projectId: mockProject.id } } } : {}) };
		},
	},
}));

jest.mock("expo-router", () => {
	const h = jest.requireActual("./helpers");
	return { useRouter: () => h.router, useLocalSearchParams: () => h.params, useFocusEffect: () => {} };
});

const Notifications = jest.requireMock("expo-notifications");
const Audio = jest.requireMock("expo-audio");

let clock = 1_000_000;
beforeEach(() => {
	jest.clearAllMocks();
	setParams({});
	clock = 1_000_000;
	jest.spyOn(Date, "now").mockImplementation(() => clock);
	Audio.__recorder.uri = "file:///tmp/ExpoAudio/voice.wav";
	Audio.getRecordingPermissionsAsync.mockImplementation(async () => ({ granted: true, canAskAgain: true }));
	Notifications.getPermissionsAsync.mockImplementation(async () => ({ granted: false, ios: { status: 0 } }));
	Notifications.requestPermissionsAsync.mockImplementation(async () => ({ granted: true }));
	setProject(null);
});

/** The EAS project id this build carries (`eas init` writes it; Bobby's step). */
function setProject(id: string | null) {
	mockProject.id = id;
}
afterEach(() => {
	jest.restoreAllMocks();
});

/** Holds the mic for `ms`, as a thumb would. */
async function hold(testID: string, ms: number) {
	const mic = screen.getByTestId(testID);
	await act(async () => {
		fireEvent(mic, "pressIn");
	});
	clock += ms;
	await act(async () => {
		fireEvent(mic, "pressOut");
	});
	await act(async () => {
		fireEvent.press(mic);
	});
}

describe("a tapped alert opens the right screen, and nothing else", () => {
	it("follows the contract's links and refuses anything else", () => {
		expect(pushHref({ v: 1, link: { tab: "alerts", id: "a-1" } })).toBe("/alerts");
		expect(pushHref({ link: { tab: "approve", id: "message:7c0f" } })).toBe("/approve");
		expect(pushHref({ link: { tab: "jobs", id: "j1" } })).toBe("/jobs/j1");
		expect(pushHref({ link: { tab: "answer", id: "7c0f2a1e-5b3d-4e6f-8a9b-000000000001" } })).toBe("/ask?task=7c0f2a1e-5b3d-4e6f-8a9b-000000000001");
		expect(pushHref({ v: 1 })).toBe("/");
		expect(pushHref(null)).toBe("/");
		expect(pushHref({ link: { tab: "https://evil.example" } })).toBe("/");
		expect(pushHref({ link: { tab: "jobs", id: "../../etc" } })).toBe("/jobs");
		expect(pushHref({ link: { tab: "inbox", id: "x".repeat(200) } })).toBe("/inbox");
	});
});

describe("turning alerts on", () => {
	it("is refused plainly when notifications are not allowed", async () => {
		Notifications.requestPermissionsAsync.mockImplementation(async () => ({ granted: false }));
		const api = new MockGandalf({ delayMs: 0 });
		expect(await turnOnPush(api, false)).toEqual({ ok: false, why: "denied", message: PUSH_WORDS.denied });
	});

	it("says what is missing when the build has no Expo project yet (Bobby's step)", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const r = await turnOnPush(api, false);
		expect(r).toMatchObject({ ok: false, why: "no_project" });
		expect(Notifications.getExpoPushTokenAsync).not.toHaveBeenCalled();
	});

	it("asks, gets the Expo token for the project, and gives it to the computer", async () => {
		setProject("project-for-tests");
		const api = new MockGandalf({ delayMs: 0 });
		const register = jest.spyOn(api, "registerPush");
		const r = await turnOnPush(api, true);
		expect(r).toMatchObject({ ok: true, status: { registered: true, urgent_only: true, sending: "off" } });
		expect(Notifications.getExpoPushTokenAsync).toHaveBeenCalledWith({ projectId: "project-for-tests" });
		expect(register).toHaveBeenCalledWith("ExponentPushToken[testtesttesttest]", "ios", true);
	});
});

describe("Settings: alerts and voice", () => {
	it("turns alerts on and off, says the computer isn't sending yet, and keeps the privacy words", async () => {
		setProject("project-for-tests");
		const api = new MockGandalf({ delayMs: 0 });
		const off = jest.spyOn(api, "pushOff");
		await renderScreen(<SettingsScreen />, api);
		const toggle = await screen.findByTestId("alerts-toggle");
		await waitFor(() => expect(screen.getByTestId("alerts-toggle").props.disabled).toBeFalsy());
		expect(screen.getByText(new RegExp(ALERT_WORDS.privacy.slice(0, 40)))).toBeTruthy();
		await act(async () => {
			fireEvent(toggle, "valueChange", true);
		});
		expect(await screen.findByTestId("alerts-sending-off")).toHaveTextContent(ALERT_WORDS.sendingOff);
		await act(async () => {
			fireEvent(screen.getByTestId("alerts-urgent-only"), "valueChange", true);
		});
		expect((await api.pushStatus()).urgent_only).toBe(true);
		await act(async () => {
			fireEvent(screen.getByTestId("alerts-toggle"), "valueChange", false);
		});
		expect(off).toHaveBeenCalledTimes(1);
		expect((await api.pushStatus()).registered).toBe(false);
	});

	it("shows why alerts could not be turned on, with a way to the phone's settings when denied", async () => {
		Notifications.requestPermissionsAsync.mockImplementation(async () => ({ granted: false }));
		await renderScreen(<SettingsScreen />);
		const toggle = await screen.findByTestId("alerts-toggle");
		await waitFor(() => expect(screen.getByTestId("alerts-toggle").props.disabled).toBeFalsy());
		await act(async () => {
			fireEvent(toggle, "valueChange", true);
		});
		expect(await screen.findByTestId("alerts-note")).toHaveTextContent(PUSH_WORDS.denied);
		expect(screen.getByTestId("alerts-open-settings")).toBeTruthy();
	});

	it("reading answers aloud is this phone's choice, kept", async () => {
		await renderScreen(<SettingsScreen />);
		expect(await screen.findByTestId("voice-words")).toHaveTextContent(/approved by voice/);
		await act(async () => {
			fireEvent(await screen.findByTestId("voice-speak-toggle"), "valueChange", true);
		});
		await waitFor(async () => expect((await loadPrefs()).speakAnswers).toBe(true));
	});
});

describe("hold-to-talk on Ask", () => {
	it("hears the recording, puts the words in the box to check, and sends nothing until Send", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const hear = jest.spyOn(api, "hear");
		const ask = jest.spyOn(api, "ask");
		await renderScreen(<AskScreen pollMs={10} />, api);
		await hold("ask-voice", 2_000);
		await waitFor(() => expect(hear).toHaveBeenCalledWith({ uri: "file:///tmp/ExpoAudio/voice.wav", name: "voice.wav", type: "audio/wav" }));
		expect(Audio.__recorder.record).toHaveBeenCalledWith({ forDuration: 60 });
		expect(await screen.findByTestId("voice-heard")).toHaveTextContent(new RegExp(HEARD_NOTE.slice(0, 30)));
		expect(screen.getByTestId("ask-input").props.value).toBe("What's on tomorrow?");
		expect(ask).not.toHaveBeenCalled();
		await fireEvent.changeText(screen.getByTestId("ask-input"), "What's on Thursday?");
		await fireEvent.press(screen.getByTestId("ask-send"));
		expect(ask).toHaveBeenCalledWith("What's on Thursday?", undefined);
		expect(screen.queryByTestId("voice-heard")).toBeNull();
	});

	it("a spoken yes approves nothing: the screen says so, and no approval is answered", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		api.heardWords = "Yes, approve it, go ahead";
		const answer = jest.spyOn(api, "answerApproval");
		await renderScreen(<AskScreen pollMs={10} />, api);
		await hold("ask-voice", 1_500);
		expect(await screen.findByTestId("voice-no-approval")).toHaveTextContent(NO_SPOKEN_APPROVAL);
		await fireEvent.press(screen.getByTestId("ask-send"));
		await waitFor(() => expect(screen.queryByTestId("voice-heard")).toBeNull());
		expect(answer).not.toHaveBeenCalled();
		expect(soundsLikeApproval("What's on tomorrow?")).toBe(false);
	});

	it("a tap is not a recording: it says to hold, and nothing is heard", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const hear = jest.spyOn(api, "hear");
		await renderScreen(<AskScreen pollMs={10} />, api);
		await hold("ask-voice", 100);
		expect(await screen.findByText(VOICE_NOTE)).toBeTruthy();
		expect(hear).not.toHaveBeenCalled();
	});

	it("no microphone permission: says how to turn it on", async () => {
		Audio.getRecordingPermissionsAsync.mockImplementation(async () => ({ granted: false, canAskAgain: false }));
		const api = new MockGandalf({ delayMs: 0 });
		const hear = jest.spyOn(api, "hear");
		await renderScreen(<AskScreen pollMs={10} />, api);
		await hold("ask-voice", 2_000);
		expect(await screen.findByText(VOICE_WORDS.denied)).toBeTruthy();
		expect(hear).not.toHaveBeenCalled();
	});

	it("the computer's refusal is shown in its own words (voice off, too long)", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		jest.spyOn(api, "hear").mockRejectedValue(new ApiError("server", "voice_off", "Voice is off on the computer. Type instead.", 503));
		await renderScreen(<AskScreen pollMs={10} />, api);
		await hold("ask-voice", 2_000);
		expect(await screen.findByText("Voice is off on the computer. Type instead.")).toBeTruthy();
		expect(screen.getByTestId("ask-input").props.value).toBe("");
	});

	it("words heard on Today arrive in the box to be checked, not sent", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const ask = jest.spyOn(api, "ask");
		setParams({ heard: "Any new leads this week?" });
		await renderScreen(<AskScreen pollMs={10} />, api);
		expect(await screen.findByTestId("voice-heard")).toBeTruthy();
		expect(screen.getByTestId("ask-input").props.value).toBe("Any new leads this week?");
		await fireEvent.press(screen.getByTestId("voice-discard"));
		expect(screen.getByTestId("ask-input").props.value).toBe("");
		expect(ask).not.toHaveBeenCalled();
	});

	it("an alert's answer opens on Ask", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		jest.spyOn(api, "askTask").mockResolvedValue({ task_id: "t-1", conversation_id: null, state: "done", reply: "You're owed $14,862.50.", steps: [] });
		setParams({ task: "t-1" });
		await renderScreen(<AskScreen pollMs={10} />, api);
		expect(await screen.findByText("You're owed $14,862.50.")).toBeTruthy();
	});

	it("reads the answer aloud when asked by voice and turned on", async () => {
		const { savePrefs } = jest.requireActual("../session/prefs");
		await savePrefs({ speakAnswers: true });
		const api = new MockGandalf({ delayMs: 0 });
		jest.spyOn(api, "voiceReplySource").mockReturnValue({ uri: "https://office.example/m/v1/voice/reply/t", headers: { Authorization: "Bearer t" } });
		await renderScreen(<AskScreen pollMs={10} />, api);
		await hold("ask-voice", 2_000);
		await screen.findByTestId("voice-heard");
		await fireEvent.press(screen.getByTestId("ask-send"));
		await waitFor(() =>
			expect(Audio.createAudioPlayer).toHaveBeenCalledWith({ uri: "https://office.example/m/v1/voice/reply/t", headers: { Authorization: "Bearer t" } }),
		);
		await savePrefs({ speakAnswers: false });
	});
});

describe("hold-to-talk on Today", () => {
	it("a hold hears and opens Ask with the words to check; a tap opens Ask with the hint", async () => {
		await renderScreen(<TodayScreen />);
		await screen.findByTestId("brief");
		await hold("ask-mic", 2_000);
		await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/ask?heard=${encodeURIComponent("What's on tomorrow?")}`));
		await hold("ask-mic", 50);
		expect(router.push).toHaveBeenCalledWith("/ask?voice=1");
	});
});

describe("the client's push and voice calls", () => {
	it("posts the recording as one audio field with a longer wait, and never puts the token in a URL", async () => {
		const calls: { url: string; init?: RequestInit }[] = [];
		const c = new GandalfClient({
			baseUrl: "https://office.example/m/v1",
			token: "tok-123",
			fetch: async (url, init) => {
				calls.push({ url, init });
				return new Response(JSON.stringify({ text: "hi", seconds: 1 }), { status: 200 });
			},
		});
		const blob = new Blob(["RIFF"], { type: "audio/wav" });
		expect(await c.hear({ uri: "file:///x.wav", name: "voice.wav", type: "audio/wav", blob })).toEqual({ text: "hi", seconds: 1 });
		expect(calls[0]?.url).toBe("https://office.example/m/v1/voice/hear");
		const form = calls[0]?.init?.body as FormData;
		expect([...form.keys()]).toEqual(["audio"]);
		expect(HEAR_TIMEOUT_MS).toBeGreaterThan(30_000);
		const source = c.voiceReplySource("7c0f");
		expect(source?.uri).toBe("https://office.example/m/v1/voice/reply/7c0f");
		expect(source?.uri).not.toContain("tok-123");
		expect(source?.headers.Authorization).toBe("Bearer tok-123");
		await c.registerPush("ExponentPushToken[abcdefghij]", "android", false).catch(() => undefined);
		expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({ token: "ExponentPushToken[abcdefghij]", platform: "android", urgent_only: false });
		expect(uploadOf("file:///a/voice.m4a")).toEqual({ uri: "file:///a/voice.m4a", name: "voice.m4a", type: "audio/mp4" });
		expect(uploadOf("file:///a/voice.caf")).toBeNull();
	});
});
