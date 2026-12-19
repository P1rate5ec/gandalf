// Lane phoneroutes (D-177, D-178): the drawer's Recent is read from the computer (FL-301), a chat is
// read again when it is opened (FL-302), and Home's "Job note" saves the note on the job (FL-307).
import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import { View } from "react-native";
import { ApiError, GandalfClient } from "../api/client";
import { MockGandalf } from "../api/mock";
import { QUEUED_WORDS } from "../offline/FieldContext";
import HomeScreen from "../screens/HomeScreen";
import { JOB_NOTE_SHEET } from "../screens/parts/JobNoteSheet";
import { chatOfTurns } from "../session/ChatContext";
import { DrawerPanel } from "../ui/Drawer";
import { renderScreen, setParams } from "./helpers";

jest.mock("expo-router", () => {
	const h = jest.requireActual("./helpers");
	return { useRouter: () => h.router, useLocalSearchParams: () => h.params, useFocusEffect: () => {} };
});

const offlineError = () => new ApiError("offline", "offline", "Can't reach your computer right now.", null);
const DAY = "What does my day look like?";

beforeEach(() => {
	jest.clearAllMocks();
	setParams({});
});

/** Polls the practice computer until it has finished a question, as its own runner would. */
async function finish(api: MockGandalf, taskId: string): Promise<string> {
	for (let i = 0; i < 20; i++) {
		const tk = await api.askTask(taskId);
		if (tk.state === "done") return tk.reply ?? "";
	}
	throw new Error("the practice computer did not finish");
}

const both = (pollMs: number) => (
	<View style={{ flex: 1 }}>
		<HomeScreen pollMs={pollMs} />
		<DrawerPanel visible onClose={() => {}} onNavigate={() => {}} />
	</View>
);

describe("Recent chats come from the computer", () => {
	it("FL-301: after the app was closed, the drawer lists the computer's chats and one opens with its words", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		// Asked before this app session: nothing of it is in the phone's memory.
		const asked = await api.ask(DAY);
		const reply = await finish(api, asked.task_id);
		await renderScreen(both(60_000), api);
		await fireEvent.press(await screen.findByLabelText(`Open chat: ${DAY}`));
		expect(await screen.findByLabelText(`You: ${DAY}`)).toBeTruthy();
		expect(await screen.findByLabelText(`Gandalf: ${reply}`)).toBeTruthy();
	});

	it("FL-301: a follow-up in a chat opened from the list goes on in the same conversation", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const asked = await api.ask(DAY);
		await finish(api, asked.task_id);
		const ask = jest.spyOn(api, "ask");
		await renderScreen(both(60_000), api);
		await fireEvent.press(await screen.findByLabelText(`Open chat: ${DAY}`));
		await screen.findByLabelText(`You: ${DAY}`);
		await fireEvent.changeText(screen.getByTestId("ask-input"), "And tomorrow?");
		await fireEvent.press(await screen.findByTestId("ask-send"));
		await waitFor(() => expect(ask).toHaveBeenCalledWith("And tomorrow?", asked.conversation_id));
		// Still one chat in the list, not two.
		expect(screen.getAllByLabelText(/^Open chat: /)).toHaveLength(1);
	});

	it("FL-301: when the computer can't list chats, this session's chats are still listed and open", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		jest.spyOn(api, "askConversations").mockRejectedValue(offlineError());
		jest.spyOn(api, "askConversation").mockRejectedValue(new ApiError("server", "not_found", "There is no such chat.", 404));
		await renderScreen(both(10), api);
		expect(await screen.findByText("Your chats from this session show here.")).toBeTruthy();
		await fireEvent.press(await screen.findByTestId("chip-check-day"));
		const recent = await screen.findByLabelText(`Open chat: ${DAY}`);
		await fireEvent.press(screen.getByTestId("drawer-new-chat"));
		await waitFor(() => expect(screen.queryByLabelText(`You: ${DAY}`)).toBeNull());
		await fireEvent.press(recent);
		expect(await screen.findByLabelText(`You: ${DAY}`)).toBeTruthy();
	});

	it("FL-301: older chats are asked for with the page marker", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		for (let i = 0; i < 3; i++) await api.ask(`Question ${i}`);
		const real = api.askConversations.bind(api);
		const list = jest.spyOn(api, "askConversations").mockImplementation((opts) => real({ ...opts, limit: 2 }));
		await renderScreen(<DrawerPanel visible onClose={() => {}} onNavigate={() => {}} />, api);
		await waitFor(() => expect(screen.getAllByLabelText(/^Open chat: /)).toHaveLength(2));
		await fireEvent.press(screen.getByTestId("drawer-older-chats"));
		await waitFor(() => expect(screen.getAllByLabelText(/^Open chat: /)).toHaveLength(3));
		expect(list.mock.calls[1]?.[0]?.before).toEqual(expect.any(String));
		expect(screen.queryByTestId("drawer-older-chats")).toBeNull();
	});

	it("the client asks the routes of the contract", async () => {
		const seen: string[] = [];
		const fetchImpl = async (url: string) => {
			seen.push(String(url));
			return new Response(JSON.stringify({ conversations: [], next_before: null, turns: [], more: false, conversation_id: "c" }), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		};
		const client = new GandalfClient({ baseUrl: "https://office.example", token: "t", fetch: fetchImpl });
		await client.askConversations();
		await client.askConversations({ before: "2026-12-19T10:00:00.000Z_7c0f2a1e-5b3d-4e6f-8a9b-000000000001", limit: 5 });
		await client.askConversation("7c0f2a1e-5b3d-4e6f-8a9b-000000000001");
		expect(seen).toEqual([
			"https://office.example/m/v1/ask/conversations",
			"https://office.example/m/v1/ask/conversations?limit=5&before=2026-12-19T10%3A00%3A00.000Z_7c0f2a1e-5b3d-4e6f-8a9b-000000000001",
			"https://office.example/m/v1/ask/conversations/7c0f2a1e-5b3d-4e6f-8a9b-000000000001",
		]);
	});
});

describe("A chat is read again when it is opened", () => {
	it("FL-302: the answer that came while another chat was open is there on reopening", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const ask = jest.spyOn(api, "ask");
		// A poll so slow that this screen never sees the answer itself.
		await renderScreen(both(600_000), api);
		await fireEvent.press(await screen.findByTestId("chip-check-day"));
		const recent = await screen.findByLabelText(`Open chat: ${DAY}`);
		await waitFor(() => expect(ask).toHaveBeenCalled());
		const { task_id } = await ask.mock.results[0]!.value;
		await fireEvent.press(screen.getByTestId("drawer-new-chat"));
		await waitFor(() => expect(screen.queryByLabelText(`You: ${DAY}`)).toBeNull());
		// The computer finishes it meanwhile.
		const reply = await finish(api, task_id);
		await fireEvent.press(recent);
		expect(await screen.findByLabelText(`Gandalf: ${reply}`)).toBeTruthy();
		expect(screen.getAllByLabelText(`You: ${DAY}`)).toHaveLength(1);
	});

	it("FL-302: a question the computer is still on is watched again, and its answer shows once", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const asked = await api.ask(DAY);
		await renderScreen(both(10), api);
		await fireEvent.press(await screen.findByLabelText(`Open chat: ${DAY}`));
		expect(await screen.findByLabelText(`You: ${DAY}`)).toBeTruthy();
		const done = await api.askConversation(asked.conversation_id);
		await waitFor(() => expect(screen.getAllByLabelText(/^Gandalf: /)).toHaveLength(1));
		expect(done.turns).toHaveLength(1);
		expect(screen.getByTestId("ask-voice")).toBeTruthy();
	});

	it("turns become the chat: questions and answers in order, the live one last, no card number", () => {
		const at = "2026-12-19T10:00:00.000Z";
		const out = chatOfTurns([
			{ task_id: "a", text: "Charge 4242 4242 4242 4242", asked_at: at, state: "done", reply: "No.", finished_at: at },
			{ task_id: "b", text: "Stop that", asked_at: at, state: "stopped", reply: null, finished_at: at },
			{ task_id: "c", text: "Book Pat", asked_at: at, state: "waiting_approval", reply: null, finished_at: null },
		]);
		expect(out.msgs.map((m) => [m.who, m.id])).toEqual([
			["me", "q_a"],
			["gandalf", "r_a:done"],
			["me", "q_b"],
			["system", "r_b:stopped"],
			["me", "q_c"],
			["system", "r_c:waiting_approval"],
		]);
		expect(JSON.stringify(out.msgs)).not.toContain("4242 4242");
		expect(out.live?.task_id).toBe("c");
		expect(out.settled).toEqual(["a:done", "b:stopped", "c:waiting_approval"]);
		expect(chatOfTurns([{ task_id: "a", text: "Hi", asked_at: at, state: "done", reply: "Hello.", finished_at: at }]).live).toBeNull();
	});
});

describe("Job note from Home", () => {
	async function openSheet(api: MockGandalf) {
		await renderScreen(<HomeScreen pollMs={60_000} />, api);
		await fireEvent.press(screen.getByTestId("composer-plus"));
		await fireEvent.press(await screen.findByTestId("plus-job-note"));
		const jobs = (await api.jobs()).jobs;
		await screen.findByTestId(`job-note-sheet-job-${jobs[0]!.id}`);
		return jobs;
	}

	it("FL-307: pick the job, write, save: the note goes to the job, not to the assistant", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const ask = jest.spyOn(api, "ask");
		const add = jest.spyOn(api, "addJobNote");
		const jobs = await openSheet(api);
		const job = jobs[1] ?? jobs[0]!;
		// Nothing can be saved before a job is picked and words are written.
		expect(screen.getByTestId("job-note-sheet-save")).toBeDisabled();
		await fireEvent.changeText(screen.getByTestId("job-note-sheet-input"), "  Gate code changed, ask Ada.  ");
		expect(screen.getByTestId("job-note-sheet-save")).toBeDisabled();
		await fireEvent.press(screen.getByTestId(`job-note-sheet-job-${job.id}`));
		await fireEvent.press(screen.getByTestId("job-note-sheet-save"));
		expect(await screen.findByTestId("home-job-note-saved")).toHaveTextContent(JOB_NOTE_SHEET.saved(job.title));
		expect(add).toHaveBeenCalledTimes(1);
		expect(add.mock.calls[0]?.slice(0, 3)).toEqual([job.id, "Gate code changed, ask Ada.", "typed"]);
		expect(add.mock.calls[0]?.[3]?.key).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
		expect(ask).not.toHaveBeenCalled();
		expect(screen.queryByTestId("job-note-sheet-input")).toBeNull();
		expect((await api.jobNotes(job.id)).notes[0]).toMatchObject({ text: "Gate code changed, ask Ada.", source: "typed" });
	});

	it("FL-307: with no connection the note waits on the phone, and the owner is told", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const jobs = await openSheet(api);
		jest.spyOn(api, "addJobNote").mockRejectedValue(offlineError());
		await fireEvent.press(screen.getByTestId(`job-note-sheet-job-${jobs[0]!.id}`));
		await fireEvent.changeText(screen.getByTestId("job-note-sheet-input"), "Left the key with the neighbour.");
		await fireEvent.press(screen.getByTestId("job-note-sheet-save"));
		expect(await screen.findByTestId("home-job-note-saved")).toHaveTextContent(JOB_NOTE_SHEET.queued(jobs[0]!.title));
		expect(JOB_NOTE_SHEET.queued("x")).toContain(QUEUED_WORDS);
	});

	it("FL-307: a card number can't be saved; a refusal keeps the words and says why", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const add = jest.spyOn(api, "addJobNote");
		const jobs = await openSheet(api);
		await fireEvent.press(screen.getByTestId(`job-note-sheet-job-${jobs[0]!.id}`));
		await fireEvent.changeText(screen.getByTestId("job-note-sheet-input"), "Card 4242 4242 4242 4242");
		expect(screen.getByTestId("job-note-sheet-card")).toBeTruthy();
		expect(screen.getByTestId("job-note-sheet-save")).toBeDisabled();
		add.mockRejectedValueOnce(new ApiError("server", "not_found", "There is no such job.", 404));
		await fireEvent.changeText(screen.getByTestId("job-note-sheet-input"), "Bring the long ladder.");
		await fireEvent.press(screen.getByTestId("job-note-sheet-save"));
		expect(await screen.findByTestId("job-note-sheet-problem")).toBeTruthy();
		expect(screen.getByTestId("job-note-sheet-input").props.value).toBe("Bring the long ladder.");
		expect(screen.queryByTestId("home-job-note-saved")).toBeNull();
	});
});
