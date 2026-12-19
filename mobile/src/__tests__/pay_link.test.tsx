// Online payment by link (contract section "payments", D-181): "Send pay link" and the link's state.
import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import { ApiError, GandalfClient } from "../api/client";
import { MockGandalf } from "../api/mock";
import type { PayLink } from "../api/types";
import { REFUSAL_WORDS, refusalWords } from "../lib/refusals";
import InvoiceScreen, { payLinkWords } from "../screens/InvoiceScreen";
import { renderScreen, setParams } from "./helpers";

jest.mock("expo-router", () => {
	const h = jest.requireActual("./helpers");
	return { useRouter: () => h.router, useLocalSearchParams: () => h.params, useFocusEffect: () => {} };
});

const U = (n: number) => `7c0f2a1e-5b3d-4e6f-8a9b-${String(n).padStart(12, "0")}`;
const yes = () => jest.fn(async () => ({ ok: true as const }));
const tick = () => new Promise((r) => setTimeout(r, 0));
const link = (over: Partial<PayLink>): PayLink => ({
	state: "none",
	available: true,
	amount: null,
	created_at: null,
	expires_at: null,
	settled_at: null,
	seen: true,
	...over,
});

beforeEach(() => {
	jest.clearAllMocks();
	setParams({});
});

describe("pay link", () => {
	it("sends a pay link for what is still owed, Face ID first; it waits in Approve", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const send = jest.spyOn(api, "sendPayLink");
		const confirm = yes();
		setParams({ id: U(100) });
		await renderScreen(<InvoiceScreen confirm={confirm} />, api);
		expect(await screen.findByTestId("invoice-pay-link-state")).toHaveTextContent("No pay link");
		await fireEvent.press(screen.getByTestId("invoice-send-pay-link"));
		await fireEvent.press(screen.getByTestId("pay-link-channel-email"));
		await fireEvent.press(screen.getByTestId("pay-link-next"));
		await tick();
		await fireEvent.press(await screen.findByTestId("confirm-sheet-yes"));
		await tick();
		await waitFor(() => expect(send).toHaveBeenCalledWith(U(100), { total_minor: 1_060_000, number: 1043 }, 318_000, "email"));
		expect(confirm).toHaveBeenCalled();
		expect(await screen.findByTestId("invoice-notice")).toHaveTextContent(/waiting in Approve/);
		expect(await screen.findByTestId("invoice-pay-link-state")).toHaveTextContent("Pay link waiting in Approve");
	});

	it("no button when the computer has no payment provider; older computers show nothing", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const inv = await api.invoice(U(100));
		jest.spyOn(api, "invoice").mockResolvedValue({ ...inv, pay_link: link({ available: false }) });
		setParams({ id: U(100) });
		await renderScreen(<InvoiceScreen confirm={yes()} />, api);
		expect(await screen.findByTestId("invoice-pay-link-state")).toBeTruthy();
		expect(screen.queryByTestId("invoice-send-pay-link")).toBeNull();
		const { pay_link: _gone, ...older } = inv;
		jest.spyOn(api, "invoice").mockResolvedValue(older as never);
		await renderScreen(<InvoiceScreen confirm={yes()} />, api);
		expect(screen.queryByTestId("invoice-pay-link-state")).toBeNull();
	});

	it("paid online is shown, and marked seen once opened", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const inv = await api.invoice(U(100));
		const amount = { minor: 318_000, currency: "CAD" };
		jest.spyOn(api, "invoice").mockResolvedValue({ ...inv, pay_link: link({ state: "paid_online", amount, seen: false }) });
		const seen = jest.spyOn(api, "payLinkSeen");
		setParams({ id: U(100) });
		await renderScreen(<InvoiceScreen confirm={yes()} />, api);
		expect(await screen.findByTestId("invoice-pay-link-state")).toHaveTextContent("Paid online");
		await waitFor(() => expect(seen).toHaveBeenCalledWith(U(100)));
	});

	it("words for every state; money not recorded is a warning", () => {
		const amount = { minor: 5_000, currency: "CAD" };
		expect(payLinkWords(link({ state: "sent", amount }), "UTC").title).toBe("Pay link sent");
		expect(payLinkWords(link({ state: "expired" }), "UTC").title).toBe("Pay link expired");
		expect(payLinkWords(link({ state: "paid_unapplied", amount }), "UTC")).toMatchObject({ title: "Paid online, not recorded", tone: "danger" });
		expect(payLinkWords(link({ state: "approved", amount }), "UTC").title).toBe("Pay link approved");
	});

	it("refusals have plain words", () => {
		expect(refusalWords(new ApiError("server", "payments_off", "x", 409))).toBe(REFUSAL_WORDS.payments_off);
		expect(refusalWords(new ApiError("server", "provider_failed", "x", 502))).toBe(REFUSAL_WORDS.provider_failed);
	});

	it("the client posts what the phone saw to the contract's route", async () => {
		const calls: { url: string; body: unknown }[] = [];
		const fetchImpl = async (url: string, init?: RequestInit) => {
			calls.push({ url, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
			return new Response(JSON.stringify({ seen: 0 }), { status: 200, headers: { "content-type": "application/json" } });
		};
		const client = new GandalfClient({ baseUrl: "https://office.example.ts.net", token: "t", fetch: fetchImpl as never });
		await client.sendPayLink(U(100), { total_minor: 10, number: 7 }, 5, "sms");
		await client.payLinkSeen(U(100));
		expect(calls[0]).toEqual({
			url: expect.stringMatching(/\/m\/v1\/invoices\/[^/]+\/pay-link$/),
			body: { total_minor: 10, number: 7, balance_minor: 5, channel: "sms" },
		});
		expect(calls[1]?.url).toMatch(/\/pay-link\/seen$/);
	});
});
