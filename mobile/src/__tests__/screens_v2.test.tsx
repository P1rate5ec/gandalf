import { createHash } from "node:crypto";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { ApiError } from "../api/client";
import { REPLAY_KEY } from "../api/field";
import { MockGandalf } from "../api/mock";
import AlertsScreen from "../screens/AlertsScreen";
import AskScreen from "../screens/AskScreen";
import AutomationsScreen from "../screens/AutomationsScreen";
import CallScreen from "../screens/CallScreen";
import CallsScreen from "../screens/CallsScreen";
import ContactScreen from "../screens/ContactScreen";
import EstimateScreen from "../screens/EstimateScreen";
import InvoiceScreen from "../screens/InvoiceScreen";
import MoneyScreen from "../screens/MoneyScreen";
import MoreScreen from "../screens/MoreScreen";
import StockIntakeScreen from "../screens/StockIntakeScreen";
import StockItemScreen from "../screens/StockItemScreen";
import StockRequestsScreen from "../screens/StockRequestsScreen";
import TasksScreen, { TASK_CHANGED } from "../screens/TasksScreen";
import ThreadScreen from "../screens/ThreadScreen";
import { renderScreen, router, setParams } from "./helpers";

jest.mock("expo-router", () => {
	const h = jest.requireActual("./helpers");
	return {
		useRouter: () => h.router,
		useLocalSearchParams: () => h.params,
		useFocusEffect: () => {},
	};
});

const U = (n: number) => `7c0f2a1e-5b3d-4e6f-8a9b-${String(n).padStart(12, "0")}`;
const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const yes = () => jest.fn(async () => ({ ok: true as const }));
const no = () => jest.fn(async () => ({ ok: false as const, reason: "cancelled" as const, message: "Not approved." }));

beforeEach(() => {
	jest.clearAllMocks();
	setParams({});
});

/** Let the 450 ms iOS sheet hand-over (0 ms off iOS) and any promise settle. */
const tick = () => act(async () => new Promise((r) => setTimeout(r, 480)));

describe("Calls", () => {
	it("lists calls and opens one with its call note and words", async () => {
		await renderScreen(<CallsScreen />);
		await fireEvent.press(await screen.findByTestId(`call-${U(501)}`));
		expect(router.push).toHaveBeenCalledWith(`/calls/${U(501)}`);
		setParams({ id: U(501) });
		await renderScreen(<CallScreen />);
		expect(await screen.findByTestId("call-note-left")).toHaveTextContent(/Urgent: owner alerted/);
		expect(screen.getByTestId("call-note-summary")).toHaveTextContent(/Water stain/);
		expect(screen.getByText("112 Ferncliff Road.")).toBeTruthy();
	});
});

describe("Contact", () => {
	it("edits notes and drafts a message that waits for approval", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const edit = jest.spyOn(api, "editContact");
		const draft = jest.spyOn(api, "draftMessage");
		setParams({ id: "c_okafor" });
		await renderScreen(<ContactScreen />, api);
		await fireEvent.press(await screen.findByTestId("contact-edit"));
		await fireEvent.changeText(screen.getByTestId("contact-notes-input"), "Gate code 4412");
		await fireEvent.press(screen.getByTestId("contact-save"));
		await waitFor(() => expect(edit).toHaveBeenCalledWith("c_okafor", { notes: "Gate code 4412" }));
		expect(await screen.findByTestId("contact-notes")).toHaveTextContent("Gate code 4412");

		await fireEvent.press(screen.getByTestId("contact-message"));
		await fireEvent.changeText(screen.getByTestId("compose-body"), "Running 10 minutes late.");
		await fireEvent.press(screen.getByTestId("compose-save"));
		await waitFor(() => expect(draft).toHaveBeenCalledWith("c_okafor", "sms", "Running 10 minutes late.", { key: expect.stringMatching(REPLAY_KEY) }));
		expect(await screen.findByTestId("contact-notice")).toHaveTextContent(/waits in Approve/);
		expect((await api.approvals()).approvals.some((a) => a.payload.endsWith("Running 10 minutes late."))).toBe(true);
	});

	it("shows the computer's refusal when the contact has no address for that channel", async () => {
		setParams({ id: "c_bellini" });
		await renderScreen(<ContactScreen />);
		await fireEvent.press(await screen.findByTestId("contact-message"));
		await fireEvent.press(screen.getByTestId("compose-channel-email"));
		await fireEvent.changeText(screen.getByTestId("compose-body"), "Hello");
		await fireEvent.press(screen.getByTestId("compose-save"));
		expect(await screen.findByTestId("compose-problem")).toHaveTextContent(/no number or email/);
	});
});

describe("Thread drafts", () => {
	const draft = U(801);
	it("sends a draft with Face ID and the digest of the words shown", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const spy = jest.spyOn(api, "answerApproval");
		const confirm = yes();
		setParams({ contactId: "c_raman" });
		await renderScreen(<ThreadScreen confirm={confirm} />, api);
		await fireEvent.press(await screen.findByTestId(`release-${draft}`));
		const shown = (await api.approvals()).approvals.find((a) => a.id === `message:${draft}`)!.payload;
		await fireEvent.press(screen.getByTestId("confirm-sheet-yes"));
		await tick();
		await waitFor(() => expect(spy).toHaveBeenCalledWith(`message:${draft}`, "approve", sha(shown)));
		expect(confirm).toHaveBeenCalled();
		expect(await screen.findByTestId("thread-notice")).toHaveTextContent(/Simulation: nothing real was sent/);
		expect((await screen.findAllByText("Simulated, not sent")).length).toBe(2);
	});

	it("changes the words by the hash of what was shown", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const spy = jest.spyOn(api, "changeMessage");
		setParams({ contactId: "c_raman" });
		await renderScreen(<ThreadScreen confirm={yes()} />, api);
		await fireEvent.press(await screen.findByTestId(`edit-${draft}`));
		const shown = String(screen.getByTestId("edit-shown").props.children);
		await fireEvent.changeText(screen.getByTestId("edit-words"), "We'll be there at 2 instead.");
		await fireEvent.press(screen.getByTestId("edit-save"));
		await waitFor(() => expect(spy).toHaveBeenCalledWith(draft, sha(shown), "We'll be there at 2 instead."));
		expect(await screen.findByTestId("thread-notice")).toHaveTextContent(/new words wait in Approve/);
	});

	it("drops a draft only after Face ID", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const spy = jest.spyOn(api, "answerApproval");
		setParams({ contactId: "c_raman" });
		await renderScreen(<ThreadScreen confirm={no()} />, api);
		await fireEvent.press(await screen.findByTestId(`drop-${draft}`));
		await fireEvent.press(screen.getByTestId("confirm-sheet-yes"));
		await tick();
		expect(await screen.findByTestId("thread-notice")).toHaveTextContent("Not approved.");
		expect(spy).not.toHaveBeenCalled();
	});
});

describe("Tasks and alerts", () => {
	it("asks for Face ID before closing an urgent task, not an ordinary one", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const close = jest.spyOn(api, "closeTask");
		const confirm = no();
		await renderScreen(<TasksScreen confirm={confirm} />, api);
		await fireEvent.press(await screen.findByTestId(`close-${U(601)}`));
		expect(await screen.findByTestId("tasks-notice")).toHaveTextContent("Not approved.");
		expect(close).not.toHaveBeenCalled();
		await fireEvent.press(screen.getByTestId(`close-${U(602)}`));
		await waitFor(() => expect(close).toHaveBeenCalledWith(U(602), { updated_at: expect.any(String) }, { key: expect.stringMatching(REPLAY_KEY) }));
		expect(confirm).toHaveBeenCalledTimes(1);
		expect(await screen.findByTestId("tasks-notice")).toHaveTextContent(/Closed/);
	});

	it("sends the task's updated_at as shown; on 409 changed says so plainly and reloads", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const { tasks } = await api.tasks();
		const shown = tasks.find((x) => x.id === U(603))!.updated_at;
		const list = jest.spyOn(api, "tasks");
		const close = jest.spyOn(api, "closeTask").mockRejectedValueOnce(new ApiError("server", "changed", "This task changed since you saw it.", 409));
		await renderScreen(<TasksScreen confirm={yes()} />, api);
		await fireEvent.press(await screen.findByTestId(`close-${U(603)}`));
		await waitFor(() => expect(close).toHaveBeenCalledWith(U(603), { updated_at: shown }, { key: expect.stringMatching(REPLAY_KEY) }));
		expect(await screen.findByTestId("tasks-notice")).toHaveTextContent(TASK_CHANGED);
		await waitFor(() => expect(list.mock.calls.length).toBeGreaterThanOrEqual(2));
	});

	it("marks an alert seen", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const ack = jest.spyOn(api, "ackAlert");
		await renderScreen(<AlertsScreen />, api);
		await fireEvent.press(await screen.findByTestId(`ack-${U(651)}`));
		await waitFor(() => expect(ack).toHaveBeenCalledWith(U(651), { key: expect.stringMatching(REPLAY_KEY) }));
		expect(await screen.findByTestId("alerts-notice")).toHaveTextContent("Marked as seen.");
	});
});

describe("Estimates", () => {
	it("approves a draft with Face ID, sending the version, number and total shown", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const step = jest.spyOn(api, "stepEstimate");
		const confirm = yes();
		setParams({ id: U(203) });
		await renderScreen(<EstimateScreen confirm={confirm} />, api);
		expect(await screen.findByTestId("estimate-total")).toHaveTextContent("$33,900.00");
		await fireEvent.press(screen.getByTestId("estimate-approve"));
		await fireEvent.press(screen.getByTestId("confirm-sheet-yes"));
		await tick();
		await waitFor(() => expect(step).toHaveBeenCalledWith(U(203), { version: 2, total_minor: 3_390_000, number: 2035 }, "approved"));
		expect(confirm).toHaveBeenCalled();
		expect(await screen.findByTestId("estimate-notice")).toHaveTextContent(/Approved/);
	});

	it("sends by email into Approve, and says so", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const send = jest.spyOn(api, "sendEstimate");
		setParams({ id: U(206) });
		await renderScreen(<EstimateScreen confirm={yes()} />, api);
		await fireEvent.press(await screen.findByTestId("estimate-send"));
		await fireEvent.press(screen.getByTestId("estimate-channel-email"));
		await fireEvent.press(screen.getByTestId("estimate-send-next"));
		await tick();
		await fireEvent.press(screen.getByTestId("confirm-sheet-yes"));
		await tick();
		await waitFor(() => expect(send).toHaveBeenCalledWith(U(206), { version: 1, total_minor: 474_600, number: 2033 }, "email", false));
		expect(await screen.findByTestId("estimate-notice")).toHaveTextContent(/waiting in Approve/);
	});

	it("does nothing when Face ID fails", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const step = jest.spyOn(api, "stepEstimate");
		setParams({ id: U(203) });
		await renderScreen(<EstimateScreen confirm={no()} />, api);
		await fireEvent.press(await screen.findByTestId("estimate-approve"));
		await fireEvent.press(screen.getByTestId("confirm-sheet-yes"));
		await tick();
		expect(await screen.findByTestId("estimate-notice")).toHaveTextContent("Not approved.");
		expect(step).not.toHaveBeenCalled();
	});
});

describe("Invoices", () => {
	it("records a payment with Face ID: the typed amount in minor units and the total shown", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const pay = jest.spyOn(api, "recordPayment");
		const confirm = yes();
		setParams({ id: U(100) });
		await renderScreen(<InvoiceScreen confirm={confirm} />, api);
		expect(await screen.findByTestId("invoice-balance")).toHaveTextContent("$3,180.00");
		await fireEvent.press(screen.getByTestId("invoice-pay"));
		await fireEvent.changeText(screen.getByTestId("pay-amount"), "1,000.50");
		await fireEvent.press(screen.getByTestId("pay-method-cheque"));
		await fireEvent.press(screen.getByTestId("pay-next"));
		await tick();
		await fireEvent.press(screen.getByTestId("confirm-sheet-yes"));
		await tick();
		await waitFor(() =>
			expect(pay).toHaveBeenCalledWith(
				U(100),
				{ total_minor: 1_060_000, number: 1043 },
				{ minor: 100_050, currency: "CAD" },
				"cheque",
				expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
			),
		);
		expect(confirm).toHaveBeenCalled();
		expect(await screen.findByTestId("invoice-notice")).toHaveTextContent(/\$2,179\.50 still owed/);
	});

	it("shows 'changed' when the invoice is not what the phone saw, and does nothing", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		jest.spyOn(api, "voidInvoice").mockRejectedValue(new ApiError("server", "changed", "That is not this invoice's total.", 409));
		setParams({ id: U(103) });
		await renderScreen(<InvoiceScreen confirm={yes()} />, api);
		await fireEvent.press(await screen.findByTestId("invoice-void"));
		await fireEvent.press(screen.getByTestId("confirm-sheet-yes"));
		await tick();
		expect(await screen.findByTestId("invoice-notice")).toHaveTextContent(/changed since you looked/);
	});

	it("issues a draft on paper without a message, Face ID first", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const issue = jest.spyOn(api, "issueInvoice");
		const confirm = yes();
		setParams({ id: U(105) });
		await renderScreen(<InvoiceScreen confirm={confirm} />, api);
		await fireEvent.press(await screen.findByTestId("invoice-issue"));
		await fireEvent.press(screen.getByTestId("issue-channel-paper"));
		await fireEvent.press(screen.getByTestId("issue-due-30"));
		await fireEvent.press(screen.getByTestId("issue-next"));
		await tick();
		await fireEvent.press(screen.getByTestId("confirm-sheet-yes"));
		await tick();
		await waitFor(() =>
			expect(issue).toHaveBeenCalledWith(U(105), { total_minor: 1_065_000, number: 1055 }, expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), "paper", true),
		);
		expect(await screen.findByTestId("invoice-notice")).toHaveTextContent(/Issued\. Simulation/);
	});

	it("shows 'Not known' for a sum the computer can't total", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		jest.spyOn(api, "money").mockResolvedValue({ owed_to_you: null, overdue: null, paid_this_month: { minor: 100, currency: "CAD" }, invoices: [] });
		await renderScreen(<MoneyScreen />, api);
		expect(await screen.findByTestId("owed")).toHaveTextContent("Not known");
	});
});

describe("Stock", () => {
	const photo = { uri: "file:///p.jpg", name: "p.jpg", type: "image/jpeg" as const, size: 120_000 };

	it("adds stock from a photo and the owner's words", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const intake = jest.spyOn(api, "stockIntake");
		const pick = jest.fn(async () => ({ ok: true as const, photo, preview: photo.uri }));
		await renderScreen(<StockIntakeScreen pick={pick} />, api);
		await fireEvent.press(screen.getByTestId("photo-camera"));
		expect(pick).toHaveBeenCalledWith("camera");
		expect(await screen.findByTestId("photo-preview")).toBeTruthy();
		await fireEvent.changeText(screen.getByTestId("intake-words"), "Oak flooring, 14 boxes");
		await fireEvent.press(screen.getByTestId("intake-send"));
		await waitFor(() => expect(intake).toHaveBeenCalledWith(photo, "Oak flooring, 14 boxes", { key: expect.stringMatching(REPLAY_KEY) }));
		expect(await screen.findByTestId("intake-notice")).toHaveTextContent(/proposal/);
	});

	it("says why a photo couldn't be used", async () => {
		const pick = jest.fn(async () => ({ ok: false as const, cancelled: false, message: "That photo is over 8 MB even after making it smaller. Try another." }));
		await renderScreen(<StockIntakeScreen pick={pick} />);
		await fireEvent.press(screen.getByTestId("photo-library"));
		expect(await screen.findByTestId("intake-notice")).toHaveTextContent(/over 8 MB/);
		expect(screen.getByTestId("intake-send")).toBeDisabled();
	});

	it("adds a photo to an item", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const add = jest.spyOn(api, "addStockPhoto");
		setParams({ id: U(1103) });
		await renderScreen(<StockItemScreen pick={async () => ({ ok: true, photo, preview: photo.uri })} />, api);
		await fireEvent.press(await screen.findByTestId("photo-library"));
		await waitFor(() => expect(add).toHaveBeenCalledWith(U(1103), photo));
		expect(await screen.findByTestId("stock-notice")).toHaveTextContent("Photo added.");
	});

	it("approves a buyer request with a hold, Face ID first, sending what was seen", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const decide = jest.spyOn(api, "decideStockRequest");
		const confirm = yes();
		await renderScreen(<StockRequestsScreen confirm={confirm} />, api);
		await fireEvent.press(await screen.findByTestId(`approve-${U(1302)}`));
		await fireEvent.press(screen.getByTestId("hold-days-7"));
		await fireEvent.press(screen.getByTestId("hold-next"));
		await tick();
		await fireEvent.press(screen.getByTestId("confirm-sheet-yes"));
		await tick();
		await waitFor(() =>
			expect(decide).toHaveBeenCalledWith(U(1302), "approve", { quantity: 1, unit_price_minor: 38_000, currency: "CAD" }, expect.any(String)),
		);
		expect(confirm).toHaveBeenCalled();
		expect(await screen.findByTestId("requests-notice")).toHaveTextContent(/Approved/);
	});

	it("asks for what waits, then shows approved holds with their end and lets one go (Face ID)", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const list = jest.spyOn(api, "stockRequests");
		const cancel = jest.spyOn(api, "cancelStockRequest");
		const confirm = yes();
		await renderScreen(<StockRequestsScreen confirm={confirm} />, api);
		expect(await screen.findByTestId(`approve-${U(1302)}`)).toBeTruthy();
		expect(list).toHaveBeenCalledWith("pending_owner_approval");
		expect(screen.queryByTestId(`cancel-${U(1303)}`)).toBeNull();
		await fireEvent.press(screen.getByTestId("requests-view-approved"));
		expect(await screen.findByTestId(`cancel-${U(1303)}`)).toBeTruthy();
		expect(list).toHaveBeenLastCalledWith("approved");
		expect(screen.getByText(/^Held until /)).toBeTruthy();
		await fireEvent.press(screen.getByTestId(`cancel-${U(1303)}`));
		await fireEvent.press(await screen.findByTestId("confirm-sheet-yes"));
		await tick();
		await waitFor(() => expect(cancel).toHaveBeenCalledWith(U(1303), { quantity: 1, unit_price_minor: 32_500, currency: "CAD" }));
		expect(confirm).toHaveBeenCalled();
		expect(await screen.findByTestId("requests-notice")).toHaveTextContent("Cancelled. 1 back on sale.");
	});
});

describe("Ask and automations", () => {
	it("answers the assistant's question", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const answer = jest.spyOn(api, "answerAskQuestion");
		await renderScreen(<AskScreen pollMs={10} />, api);
		await fireEvent.changeText(await screen.findByTestId(`answer-${U(751)}`), "Draft it, please.");
		await fireEvent.press(screen.getByTestId(`answer-send-${U(751)}`));
		await waitFor(() => expect(answer).toHaveBeenCalledWith(U(751), "Draft it, please."));
		expect(await screen.findByTestId("question-answered")).toBeTruthy();
	});

	it("tries an automation into the practice outbox, and runs what's due", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const tryIt = jest.spyOn(api, "tryAutomation");
		await renderScreen(<AutomationsScreen />, api);
		await fireEvent.press(await screen.findByTestId("try-8"));
		await waitFor(() => expect(tryIt).toHaveBeenCalledWith(8));
		expect(await screen.findByTestId("automations-result")).toHaveTextContent(/Nothing was sent/);
		await fireEvent.press(screen.getByTestId("automations-run"));
		expect(await screen.findByTestId("automations-result")).toHaveTextContent(/Ran everything/);
	});
});

describe("More", () => {
	it("reaches every v2 place in one tap", async () => {
		await renderScreen(<MoreScreen />);
		for (const key of ["calls", "contacts", "leads", "visits", "tasks", "invoices", "estimates", "intake", "requests", "unanswered", "alerts"]) {
			expect(screen.getByTestId(`more-${key}`)).toBeTruthy();
		}
		await fireEvent.press(screen.getByTestId("more-intake"));
		expect(router.push).toHaveBeenCalledWith("/stock/intake");
	});
});
