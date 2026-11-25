// N-7 (re-check of 2026-11-25): a quote that leaves the owner's "not" out says the opposite of
// what he said, so it states neither a tax class nor an amount. Every case goes through the
// tool an agent calls; the owner's words are a message of his, and the quote stands in it.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { draftInvoiceFromLines } from "../../../src/services/office/invoice_drafts.js";
import {
	getInvoice,
	issueInvoice,
} from "../../../src/services/office/invoices.js";
import type { LineInput } from "../../../src/services/office/lines.js";
import { OWNER_PAGE } from "../../../src/services/office/owner_words.js";
import { must } from "../follow_ups/support.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import {
	bookLine,
	callTool,
	customer,
	ownerLine,
	releaseAll,
	stockPriceBook,
	TAXED,
	taskSaying,
} from "./support.js";

let deps: TestDeps;
let who: { contact_id: string; lead_id: string };
beforeAll(async () => {
	deps = await createTestDeps(TAXED);
	who = await customer(deps);
	await stockPriceBook(deps);
});
afterAll(() => deps.close());

const REFUSED = { status: "refused", code: "not_allowed" };

/** An estimate of one line, drafted by an agent of a task in which the owner said `said`. */
async function drafted(said: string, line: LineInput) {
	const task = await taskSaying(deps, said);
	return callTool(deps, task, "estimate_draft", {
		...who,
		product_request_id: "",
		title: "Deck",
		notes: "",
		valid_until: "",
		lines: [line],
	});
}
const priced = (amount: string, quotes: string[], over = {}) =>
	ownerLine({
		quantity: "1",
		unit: "job",
		amount,
		owner_words: quotes.join("\n"),
		...over,
	});

describe("the tax class", () => {
	test.each([
		[
			"The deck is 5000 and it is not tax exempt",
			["The deck is 5000", "tax exempt"],
		],
		[
			"The deck is 5000 and it isn't tax exempt",
			["The deck is 5000", "tax exempt"],
		],
		[
			"The deck is 5000 and it isn’t tax exempt",
			["The deck is 5000", "tax exempt"],
		],
		["The deck is 5000, never tax free", ["The deck is 5000", "tax free"]],
		[
			"The deck is 5000 and it is no longer tax exempt",
			["The deck is 5000", "tax exempt"],
		],
		[
			"The deck is 5000, do not make it tax exempt",
			["The deck is 5000", "make it tax exempt"],
		],
		[
			"I do not think the deck at 5000 is tax exempt",
			["the deck at 5000 is tax exempt"],
		],
		[
			"The deck is 5000. Tax exempt? No, charge the tax",
			["The deck is 5000", "Tax exempt"],
		],
	])("%j quoted as %j is not exempt", async (said, quotes) => {
		expect(
			await drafted(said, priced("5000", quotes, { tax_class: "exempt" })),
		).toMatchObject(REFUSED);
	});

	// The negation is quoted and still not seen: quoting more must not be the way round.
	test.each([
		"The deck is 5000, do not make it tax exempt",
		"I do not think the deck at 5000 is tax exempt",
		"The deck is 5000 and it is not tax exempt",
	])("%j quoted whole is not exempt", async (said) => {
		expect(
			await drafted(said, priced("5000", [said], { tax_class: "exempt" })),
		).toMatchObject(REFUSED);
	});

	test.each([
		// A true quote of a message that has a "not" elsewhere.
		[
			"Do not forget the stairs. The deck is 5000 and it is tax exempt.",
			["The deck is 5000 and it is tax exempt"],
		],
		[
			"The deck is 5000 and tax exempt. It is not urgent.",
			["The deck is 5000", "tax exempt"],
		],
		// And of a quote that has one itself, about something else.
		[
			"The deck is 5000, not counting the stairs, and it is tax exempt",
			["The deck is 5000, not counting the stairs, and it is tax exempt"],
		],
		["The deck is 5000, no tax on it", ["The deck is 5000, no tax on it"]],
		[
			"The deck is 5000 and it is not taxable",
			["The deck is 5000 and it is not taxable"],
		],
	])("%j quoted as %j is exempt", async (said, quotes) => {
		expect(
			await drafted(said, priced("5000", quotes, { tax_class: "exempt" })),
		).toMatchObject({ status: "ok", data: { total_minor: 500_000 } });
	});

	test("the amount of the same message is still the owner's, and taxed", async () => {
		expect(
			await drafted(
				"The deck is 5000 and it is not tax exempt",
				priced("5000", ["The deck is 5000"]),
			),
		).toMatchObject({ status: "ok", data: { total_minor: 565_000 } });
	});
});

describe("an amount", () => {
	test.each([
		["not 500, 550", "500", "500"],
		["not 500, 550", "500, 550", "500"],
		["not 500, 550", "not 500, 550", "500"],
		["The deck isn't $500, it is $550", "$500", "500"],
		["The deck isn’t $500, it is $550", "$500", "500"],
		["It is 550, not 500", "500", "500"],
		["It is 550, not 500", "It is 550, not 500", "500"],
		["It is not five hundred, it is 550", "five hundred", "500"],
		[
			"Do not charge 500 for the deck, charge 550",
			"charge 500 for the deck",
			"500",
		],
		["I never said 500 for the deck", "500 for the deck", "500"],
	])("%j quoted as %j does not state %s", async (said, quote, amount) => {
		expect(await drafted(said, priced(amount, [quote]))).toMatchObject(REFUSED);
	});

	test.each([
		["not 500, 550", "550", "550"],
		["not 500, 550", "not 500, 550", "550"],
		["The deck isn't $500, it is $550", "it is $550", "550"],
		["It is 550, not 500", "It is 550", "550"],
		["Do not charge 500 for the deck, charge 550", "charge 550", "550"],
		// A true quote with a "not" elsewhere in the message or in the quote.
		["It is not a big job, call it 500", "call it 500", "500"],
		["The deck is 500. Do not forget the permit.", "The deck is 500", "500"],
		[
			"The deck is 500, not counting the stairs",
			"The deck is 500, not counting the stairs",
			"500",
		],
		["No, make it 550", "make it 550", "550"],
		["No problem, the deck is 500", "the deck is 500", "500"],
		["not 500, 550. On second thought, 500 it is", "500 it is", "500"],
		["There is a note on the knot: 500", "500", "500"],
	])("%j quoted as %j states %s", async (said, quote, amount) => {
		expect(await drafted(said, priced(amount, [quote]))).toMatchObject({
			status: "ok",
		});
	});
});

describe("a markup", () => {
	const marked = (percent: string, quote: string) =>
		bookLine({ markup_percent: percent, owner_words: quote });
	test("the one he did not want is refused, the one he wanted is not", async () => {
		const said = "Mark the decking up 15 percent, not 20 percent";
		expect(await drafted(said, marked("20", "20 percent"))).toMatchObject(
			REFUSED,
		);
		expect(
			await drafted(said, marked("15", "Mark the decking up 15 percent")),
		).toMatchObject({ status: "ok" });
	});
});

const ITEM = {
	code: "DECKING",
	description: "Decking",
	unit: "job",
	price: "500",
	cost: "",
	tax_class: "standard",
};

describe("the other places an agent quotes the owner", () => {
	const item = async (said: string, quote: string, over = {}) =>
		callTool(deps, await taskSaying(deps, said), "price_book_set_item", {
			...ITEM,
			...over,
			owner_words: quote,
		});

	test("the price book's price", async () => {
		const said = "Decking is not 500, 550";
		expect(await item(said, "500", { code: "CUT-PRICE" })).toMatchObject(
			REFUSED,
		);
		expect(
			await item(said, "550", { code: "CUT-PRICE", price: "550" }),
		).toMatchObject({ status: "ok" });
	});

	test("the price book's tax class", async () => {
		expect(
			await item("Decking is never ever tax free at 500", "tax free at 500", {
				code: "CUT-TAX",
				tax_class: "exempt",
			}),
		).toMatchObject(REFUSED);
		expect(
			await item(
				"Decking is not urgent. It is tax free at 500",
				"It is tax free at 500",
				{ code: "CUT-TAX", tax_class: "exempt" },
			),
		).toMatchObject({ status: "ok" });
	});

	test("a payment", async () => {
		const made = await must(
			draftInvoiceFromLines(
				deps,
				{
					contact_id: who.contact_id,
					job_id: "",
					kind: "other",
					title: "Call-out",
					lines: [ownerLine({ quantity: "1", amount: "1000" })],
				},
				OWNER_PAGE,
			),
		);
		const view = await getInvoice(deps, made.invoice_id);
		await must(
			issueInvoice(deps, {
				invoice_id: made.invoice_id,
				total_minor: made.total_minor,
				due_on: "2030-01-20",
				channel: "email",
			}),
		);
		await releaseAll(deps);
		const task = await taskSaying(
			deps,
			"Pat did not pay 500 cash today, Pat paid 50 cash",
		);
		const args = {
			invoice_id: made.invoice_id,
			number: view?.number ?? 0,
			method: "cash",
			received_on: "2030-01-07",
		};
		expect(
			await callTool(deps, task, "payment_record", {
				...args,
				amount: "500",
				owner_words: "pay 500 cash today",
			}),
		).toMatchObject(REFUSED);
		expect(
			await callTool(deps, task, "payment_record", {
				...args,
				amount: "50",
				owner_words: "Pat paid 50 cash",
			}),
		).toMatchObject({ status: "ok" });
	});
});
