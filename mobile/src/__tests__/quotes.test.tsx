import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import { GandalfClient } from "../api/client";
import { MockGandalf } from "../api/mock";
import { bpsText, needsPrice, percentToBps } from "../api/quotes";
import { hrefFor } from "../lib/links";
import { pushHref } from "../lib/push";
import EstimateScreen from "../screens/EstimateScreen";
import QuoteAnswersScreen from "../screens/QuoteAnswersScreen";
import QuoteBuilderScreen, { builderLinesOf, type EditLine } from "../screens/QuoteBuilderScreen";
import QuotePreviewScreen from "../screens/QuotePreviewScreen";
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

const line = (over: Partial<EditLine> = {}): EditLine => ({
	key: "k",
	item_code: null,
	description: "Labour",
	unit: "hour",
	quantity: "8",
	priceText: "85",
	markupText: "",
	tax_class: "standard",
	book_price: null,
	note: null,
	...over,
});

describe("quote helpers: what is typed becomes what is sent, nothing is added up", () => {
	it("reads a markup percent as basis points, and shows it back", () => {
		expect(percentToBps("12.5")).toBe(1250);
		expect(percentToBps("15%")).toBe(1500);
		expect(percentToBps("")).toBe(0);
		expect(percentToBps("abc")).toBeNull();
		expect(percentToBps("-5")).toBeNull();
		expect(bpsText(1250)).toBe("12.5");
		expect(bpsText(1500)).toBe("15");
		expect(bpsText(1205)).toBe("12.05");
	});

	it("sends the owner's price as minor units and a price book line with no price", () => {
		const built = builderLinesOf([line(), line({ item_code: "DECK", priceText: "", description: "", unit: "sqft", quantity: "10", markupText: "10" })], "CAD");
		expect(built).toEqual({
			ok: true,
			lines: [
				{ item_code: null, description: "Labour", quantity: "8", unit: "hour", unit_price_minor: 8500, markup_bps: 0, tax_class: "standard" },
				{ item_code: "DECK", description: "", quantity: "10", unit: "sqft", unit_price_minor: null, markup_bps: 1000, tax_class: "standard" },
			],
		});
	});

	it("names the line that needs a price, a bad quantity or a bad markup", () => {
		expect(builderLinesOf([line({ priceText: "" })], "CAD")).toEqual({ ok: false, message: expect.stringMatching(/^Line 1 needs a price: Labour/) });
		expect(builderLinesOf([line({ quantity: "lots" })], "CAD")).toEqual({ ok: false, message: expect.stringMatching(/Line 1: type the quantity/) });
		expect(builderLinesOf([line({ markupText: "ten" })], "CAD")).toEqual({ ok: false, message: expect.stringMatching(/markup as a percent/) });
		expect(builderLinesOf([], "CAD").ok).toBe(false);
		expect(
			needsPrice([{ item_code: null, description: "Haul away", quantity: "1", unit: "", unit_price_minor: null, markup_bps: 0, tax_class: "standard" }]),
		).toMatch(/Haul away/);
	});
});

describe("the estimate builder", () => {
	it("builds from the price book with the computer's totals, then creates the estimate", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const price = jest.spyOn(api, "priceQuote");
		const create = jest.spyOn(api, "createQuote");
		setParams({ contact: "c_cho", name: "Hannah Cho" });
		await renderScreen(<QuoteBuilderScreen priceDelayMs={0} />, api);
		await fireEvent.changeText(await screen.findByTestId("quote-title"), "Back deck");
		await fireEvent.press(screen.getByTestId("quote-add-book"));
		await fireEvent.press(await screen.findByTestId("quote-book-DECK-CEDAR", {}, { timeout: 4000 }));
		await fireEvent.changeText(await screen.findByTestId("quote-line-qty-1"), "10");
		await fireEvent.changeText(screen.getByTestId("quote-line-markup-1"), "10");
		// 10 x 12.50 x 1.10 = 137.50, plus 13% tax = 155.38: the mock computer's numbers, shown as given.
		await waitFor(() => expect(screen.getByTestId("quote-total")).toHaveTextContent(/155\.38/), { timeout: 4000 });
		expect(price).toHaveBeenLastCalledWith([
			{ item_code: "DECK-CEDAR", description: "", quantity: "10", unit: "sqft", unit_price_minor: null, markup_bps: 1000, tax_class: "standard" },
		]);
		await fireEvent.press(screen.getByTestId("quote-save"));
		await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
		expect(create.mock.calls[0]![0]).toMatchObject({ contact_id: "c_cho", lead_id: "lead_c_cho", job_id: null, title: "Back deck" });
		await waitFor(() => expect(router.replace).toHaveBeenCalledWith(expect.stringMatching(/^\/estimates\//)));
	});

	it("an own line without a price is flagged and the estimate is not created", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const create = jest.spyOn(api, "createQuote");
		setParams({ contact: "c_cho", name: "Hannah Cho" });
		await renderScreen(<QuoteBuilderScreen priceDelayMs={0} />, api);
		await fireEvent.changeText(await screen.findByTestId("quote-title"), "Haul away");
		await fireEvent.press(screen.getByTestId("quote-add-own"));
		await fireEvent.changeText(await screen.findByTestId("quote-line-desc-1"), "Haul away old deck");
		expect(await screen.findByText("Needs a price")).toBeTruthy();
		await fireEvent.press(screen.getByTestId("quote-save"));
		expect(await screen.findByTestId("quote-notice")).toHaveTextContent(/Line 1 needs a price/);
		expect(create).not.toHaveBeenCalled();
	});

	it("draft it for me: proposed lines come from the price book; the rest needs a price", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const draft = jest.spyOn(api, "draftQuote");
		setParams({ contact: "c_cho", name: "Hannah Cho" });
		await renderScreen(<QuoteBuilderScreen priceDelayMs={0} />, api);
		await fireEvent.press(await screen.findByTestId("quote-draft-open"));
		await fireEvent.changeText(screen.getByTestId("quote-draft-words"), "200 sq ft cedar deck, railing, and haul away the old one");
		await fireEvent.press(screen.getByTestId("quote-draft-go"));
		await waitFor(() => expect(draft).toHaveBeenCalledTimes(1));
		expect(await screen.findByTestId("quote-draft-result")).toBeTruthy();
		expect(screen.getByText(/Haul.*needs a price/)).toBeTruthy();
		await fireEvent.press(screen.getByTestId("quote-draft-take"));
		expect(await screen.findByTestId("quote-notice")).toHaveTextContent(/1 needs a price from you/);
		// Nothing is saved by drafting.
		expect(screen.getByTestId("quote-line-qty-1")).toBeTruthy();
	});

	it("a refusal from the drafting help is shown in its own words", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		jest
			.spyOn(api, "draftQuote")
			.mockRejectedValue(
				new (jest.requireActual("../api/client").ApiError)(
					"server",
					"drafter_off",
					"Drafting help is off on the computer. Build the estimate from the price book.",
					503,
				),
			);
		setParams({ contact: "c_cho", name: "Hannah Cho" });
		await renderScreen(<QuoteBuilderScreen priceDelayMs={0} />, api);
		await fireEvent.press(await screen.findByTestId("quote-draft-open"));
		await fireEvent.changeText(screen.getByTestId("quote-draft-words"), "A deck");
		await fireEvent.press(screen.getByTestId("quote-draft-go"));
		expect(await screen.findByTestId("quote-draft-problem")).toHaveTextContent(/Drafting help is off/);
	});

	it("starts from a template at today's prices", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		setParams({ contact: "c_cho", name: "Hannah Cho" });
		await renderScreen(<QuoteBuilderScreen priceDelayMs={0} />, api);
		await fireEvent.press(await screen.findByTestId("quote-templates-open"));
		const { templates } = await api.quoteTemplates();
		await fireEvent.press(await screen.findByTestId(`quote-template-${templates[0]!.id}`));
		await waitFor(() => expect(screen.getByTestId("quote-line-qty-3")).toBeTruthy());
		expect(screen.getByTestId("quote-title").props.value).toBe("Cedar deck");
		expect(screen.getByTestId("quote-terms").props.value).toMatch(/Half before we start/);
	});

	it("removes a template from the list; the others stay", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const archive = jest.spyOn(api, "archiveQuoteTemplate");
		setParams({ contact: "c_cho", name: "Hannah Cho" });
		await renderScreen(<QuoteBuilderScreen priceDelayMs={0} />, api);
		const before = (await api.quoteTemplates()).templates;
		const gone = before[0]!;
		await fireEvent.press(await screen.findByTestId("quote-templates-open"));
		await fireEvent.press(await screen.findByTestId(`quote-template-remove-${gone.id}`));
		await waitFor(() => expect(archive).toHaveBeenCalledWith(gone.id));
		expect(await screen.findByTestId("quote-template-removed")).toHaveTextContent(`Template ${gone.name} removed.`);
		await waitFor(() => expect(screen.queryByTestId(`quote-template-${gone.id}`)).toBeNull());
		const after = (await api.quoteTemplates()).templates;
		expect(after.map((t) => t.id)).toEqual(before.slice(1).map((t) => t.id));
		for (const t of after) expect(screen.getByTestId(`quote-template-${t.id}`)).toBeTruthy();
	});

	it("changing a sent estimate makes a new version back in draft, with the version seen", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const revise = jest.spyOn(api, "reviseQuote");
		const sent = (await api.estimates()).estimates.find((e) => e.state === "sent")!;
		setParams({ estimate: sent.id });
		await renderScreen(<QuoteBuilderScreen priceDelayMs={0} />, api);
		expect(await screen.findByText(/Saving makes version 2, back in draft/)).toBeTruthy();
		await fireEvent.press(screen.getByTestId("quote-save"));
		await waitFor(() => expect(revise).toHaveBeenCalledTimes(1));
		expect(revise.mock.calls[0]![1]).toMatchObject({ version: 1, reopen: true });
		expect((await api.estimate(sent.id)).state).toBe("draft");
	});
});

describe("preview, answers and links", () => {
	it("the preview hides a marked-up line's unit price and says how the link goes out", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const made = await api.createQuote({
			contact_id: "c_cho",
			lead_id: null,
			job_id: null,
			title: "Deck",
			notes: "",
			terms: "Paid on completion.",
			valid_until: "",
			lines: [{ item_code: "DECK-CEDAR", description: "", quantity: "10", unit: "", unit_price_minor: null, markup_bps: 1000, tax_class: "standard" }],
		});
		setParams({ id: made.estimate_id });
		await renderScreen(<QuotePreviewScreen />, api);
		expect(await screen.findByText("10 sqft")).toBeTruthy();
		expect(screen.queryByText(/× \$12\.50/)).toBeNull();
		expect(screen.getByText("Paid on completion.")).toBeTruthy();
		expect(screen.getByTestId("quote-link-state")).toHaveTextContent(/once the estimate is sent/);
	});

	it("lists new answers and marks them seen", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const seen = jest.spyOn(api, "markQuoteAnswersSeen");
		await renderScreen(<QuoteAnswersScreen />, api);
		expect(await screen.findByText("Could the railing be black instead of white?")).toBeTruthy();
		await fireEvent.press(screen.getByTestId("quote-answers-seen"));
		await waitFor(() => expect(seen).toHaveBeenCalledTimes(1));
		expect(await screen.findByText("No new answers")).toBeTruthy();
	});

	it("the estimate page opens the builder, the preview and saves a template", async () => {
		const api = new MockGandalf({ delayMs: 0 });
		const save = jest.spyOn(api, "saveQuoteTemplate");
		const draft = (await api.estimates()).estimates.find((e) => e.state === "approved")!;
		setParams({ id: draft.id });
		await renderScreen(<EstimateScreen confirm={async () => ({ ok: true })} />, api);
		await fireEvent.press(await screen.findByTestId("estimate-change"));
		expect(router.push).toHaveBeenCalledWith(`/quotes/new?estimate=${encodeURIComponent(draft.id)}`);
		await fireEvent.press(screen.getByTestId("estimate-preview"));
		expect(router.push).toHaveBeenCalledWith(`/quotes/preview/${encodeURIComponent(draft.id)}`);
		await fireEvent.press(screen.getByTestId("estimate-template"));
		await fireEvent.changeText(screen.getByTestId("estimate-template-name"), "Powder room");
		await fireEvent.press(screen.getByTestId("estimate-template-save"));
		await fireEvent.press(await screen.findByTestId("confirm-sheet-yes"));
		await waitFor(() => expect(save).toHaveBeenCalledWith(draft.id, "Powder room"));
	});

	it("a quotes link opens the estimate, or the answers", () => {
		expect(hrefFor({ tab: "quotes", id: "e1" })).toBe("/estimates/e1");
		expect(hrefFor({ tab: "quotes" })).toBe("/quotes/answers");
		expect(pushHref({ link: { tab: "quotes", id: "abc-123" } })).toBe("/estimates/abc-123");
	});
});

describe("the client speaks the contract", () => {
	it("sends the routes and shapes of section quotes", async () => {
		const calls: { url: string; init: RequestInit }[] = [];
		const fetch = jest.fn(async (url: string, init?: RequestInit) => {
			calls.push({ url, init: init ?? {} });
			return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
		});
		const c = new GandalfClient({ baseUrl: "https://office.example/m/v1", token: "t", fetch: fetch as never });
		await c.quotePriceBook("cedar deck");
		await c.priceQuote([]);
		await c.quoteAnswers({ unseen: true });
		await c.quoteAnswers({ estimate_id: "e/1" });
		await c.reviseQuote("e1", { version: 2, title: "x", notes: "", terms: "", valid_until: "", lines: [], reopen: false });
		expect(calls.map((x) => `${x.init.method} ${x.url}`)).toEqual([
			"GET https://office.example/m/v1/quotes/price-book?q=cedar%20deck",
			"POST https://office.example/m/v1/quotes/price",
			"GET https://office.example/m/v1/quotes/answers?unseen=1",
			"GET https://office.example/m/v1/quotes/answers?estimate_id=e%2F1",
			"POST https://office.example/m/v1/quotes/e1/revise",
		]);
		expect(JSON.parse(String(calls[4]!.init.body))).toMatchObject({ version: 2, reopen: false });
	});
});
