// Money in the currency's own minor units (contract v2 "Minor units", 2026-12-13): never /100.
import { fireEvent, screen } from "@testing-library/react-native";
import { ApiError } from "../api/client";
import { MockGandalf } from "../api/mock";
import { amountText, formatMoney, minorDigits, parseAmount } from "../lib/format";
import { REFUSAL_WORDS, refusalWords } from "../lib/refusals";
import InvoiceScreen from "../screens/InvoiceScreen";
import { renderScreen, setParams } from "./helpers";

jest.mock("expo-router", () => {
	const h = jest.requireActual("./helpers");
	return { useRouter: () => h.router, useLocalSearchParams: () => h.params, useFocusEffect: () => {} };
});

const U = (n: number) => `7c0f2a1e-5b3d-4e6f-8a9b-${String(n).padStart(12, "0")}`;

describe("minor units by currency", () => {
	it("knows each currency's own digits", () => {
		expect(minorDigits("CAD")).toBe(2);
		expect(minorDigits("usd")).toBe(2);
		expect(minorDigits("JPY")).toBe(0);
		expect(minorDigits("KWD")).toBe(3);
		expect(minorDigits("NOPE1")).toBeNull();
	});

	it("formats with those digits, never by dividing by 100", () => {
		expect(formatMoney({ minor: 1234, currency: "JPY" })).toMatch(/1,234$/);
		expect(formatMoney({ minor: 1234, currency: "KWD" })).toMatch(/1\.234$/);
		expect(formatMoney({ minor: 1234, currency: "CAD" })).toBe("$12.34");
		expect(formatMoney({ minor: 1234, currency: "NOPE1" })).toBe("Amount unclear");
	});

	it("prefills and reads typed amounts in the same digits", () => {
		expect(amountText({ minor: 1234, currency: "JPY" })).toBe("1234");
		expect(amountText({ minor: 1234, currency: "KWD" })).toBe("1.234");
		expect(amountText({ minor: -1234, currency: "CAD" })).toBe("-12.34");
		expect(parseAmount("1.234", "KWD")).toEqual({ minor: 1234, currency: "KWD" });
		expect(parseAmount("12.5", "JPY")).toBeNull();
	});

	it("the practice computer's payload words use the currency's digits", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const { approvals } = await api.approvals();
		const withDoc = approvals.find((a) => /total CAD /.test(a.payload));
		expect(withDoc?.payload).toMatch(/total CAD \d+\.\d{2}\b/);
	});
});

describe("unsupported_currency (422)", () => {
	it("has plain words", () => {
		expect(refusalWords(new ApiError("server", "unsupported_currency", "x", 422))).toBe(REFUSAL_WORDS.unsupported_currency);
	});

	it("the invoice screen sends nobody to record a payment the office can't keep", async () => {
		setParams({ id: U(100) });
		const api = new MockGandalf({ delayMs: 0 });
		const inv = await api.invoice(U(100));
		const yen = (m: { minor: number; currency: string }) => ({ ...m, currency: "JPY" });
		jest.spyOn(api, "invoice").mockResolvedValue({
			...inv,
			total: yen(inv.total),
			balance: yen(inv.balance),
			paid: yen(inv.paid),
			subtotal: yen(inv.subtotal),
			credited: yen(inv.credited),
			tax: inv.tax ? yen(inv.tax) : null,
		});
		const pay = jest.spyOn(api, "recordPayment");
		await renderScreen(<InvoiceScreen confirm={async () => ({ ok: true })} />, api);
		await fireEvent.press(await screen.findByTestId("invoice-pay"));
		expect(await screen.findByTestId("invoice-notice")).toHaveTextContent(REFUSAL_WORDS.unsupported_currency!);
		expect(screen.queryByTestId("pay-amount")).toBeNull();
		expect(pay).not.toHaveBeenCalled();
	});

	it("the practice computer refuses a payment that isn't in hundredths", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const inv = await api.invoice(U(100));
		await expect(
			api.recordPayment(U(100), { total_minor: inv.total.minor, number: inv.number }, { minor: 500, currency: "KWD" }, "cash", "2026-12-13"),
		).rejects.toMatchObject({ code: "unsupported_currency", status: 422 });
	});
});
