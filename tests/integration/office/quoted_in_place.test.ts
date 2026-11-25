// M-1, M-2, L-1 and L-7 (security review of lane rest, 2026-11-25): a quote is worth what the
// owner's message says at that place. What is cut off beside it, and what is said about it
// around it, counts; a plain statement is still a plain statement. Through the agent's tools.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ownerAgentQuestions, ownerAgentRuns } from "../../../src/db/schema.js";
import type { LineInput } from "../../../src/services/office/lines.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import {
	bookLine,
	callTool,
	customer,
	ownerLine,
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
const OK = { status: "ok" };

async function drafted(said: string | { task: string }, line: LineInput) {
	const task =
		typeof said === "string" ? await taskSaying(deps, said) : said.task;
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
		description: "Deck",
		quantity: "1",
		unit: "job",
		amount,
		owner_words: quotes.join("\n"),
		...over,
	});
const EXEMPT = { tax_class: "exempt" as const };

let items = 0;
/** An agent saves a new price book item with this quote of what the owner said. */
async function item(said: string, quote: string, over = {}) {
	items++;
	return callTool(deps, await taskSaying(deps, said), "price_book_set_item", {
		code: `ITEM-${items}`,
		description: "Decking",
		unit: "job",
		price: "500",
		cost: "",
		tax_class: "standard",
		owner_words: quote,
		...over,
	});
}

type Case = [said: string, quote: string, amount: string];
const refuses = (cases: Case[]) =>
	test.each(cases)(
		"%j quoted as %j does not state %s",
		async (said, quote, amount) => {
			expect(await drafted(said, priced(amount, [quote]))).toMatchObject(
				REFUSED,
			);
		},
	);
const accepts = (cases: Case[]) =>
	test.each(cases)("%j quoted as %j states %s", async (said, quote, amount) => {
		expect(await drafted(said, priced(amount, [quote]))).toMatchObject(OK);
	});

describe("M-1: what is cut off beside the quote is part of the amount", () => {
	describe("the rest of the number", () => {
		refuses([
			["The deck is $2 500", "500", "500"],
			["The deck is $2 500", "The deck is $2", "2"],
			["The deck is $2 500", "500", "500"],
			["The deck is 2 500 dollars", "500 dollars", "500"],
			["The deck is 1'500", "500", "500"],
			["The deck is five hundred thousand", "The deck is five hundred", "500"],
			["The deck is 500 thousand", "The deck is 500", "500"],
			["The deck is 500 grand", "The deck is 500", "500"],
			["The deck is twenty five hundred", "five hundred", "500"],
			["The deck is one thousand five hundred", "five hundred", "500"],
			["The deck is minus 500", "500", "500"],
			["The discount is -500", "500", "500"],
		]);
	});

	describe("another unit", () => {
		refuses([
			["Mark it up 500%", "Mark it up 500", "500"],
			["Mark it up 500 percent", "Mark it up 500", "500"],
			["The screws are 500 cents", "The screws are 500", "500"],
		]);
	});

	describe("another currency, or the mark of one", () => {
		refuses([
			["It is €500", "500", "500"],
			["It is € 500", "500", "500"],
			["It is £500", "500", "500"],
			["It is 500 €", "It is 500", "500"],
			["The deck is 500 US dollars", "The deck is 500", "500"],
			["The deck is $500 US", "The deck is $500", "500"],
			["The deck is 500 American dollars", "The deck is 500", "500"],
			["The deck is US$500", "$500", "500"],
			["The deck is USD 500", "500", "500"],
			["The deck is 500 USD", "The deck is 500", "500"],
			["The deck is five hundred euros", "The deck is five hundred", "500"],
			["The deck is 500 pounds sterling", "The deck is 500", "500"],
		]);
	});

	describe("but a whole amount of ours is one, whatever else the message holds", () => {
		accepts([
			["The deck is $500", "500", "500"],
			["The deck is $2,500", "$2,500", "2500"],
			["The deck is $2,500", "The deck is $2,500", "2500"],
			["The deck is five hundred dollars", "The deck is five hundred", "500"],
			["The deck is 500 dollars", "The deck is 500", "500"],
			["The deck is 500 Canadian dollars", "The deck is 500", "500"],
			["CAD 500 for the deck", "500 for the deck", "500"],
			[
				"The deck is five hundred thousand",
				"The deck is five hundred thousand",
				"500000",
			],
			[
				"The deck is one thousand five hundred",
				"one thousand five hundred",
				"1500",
			],
			["The deck is 500. The lumber was 90 US dollars.", "500", "500"],
			[
				"He paid €90 for the lumber. The deck is 500.",
				"The deck is 500",
				"500",
			],
			["Two decks at 500", "500", "500"],
			["Stair 2: 500", "500", "500"],
			["The deck is 500 for 2000 boards", "The deck is 500", "500"],
		]);
	});
});

describe("M-2: what is said about the amount around the quote", () => {
	describe("he corrects himself", () => {
		refuses([
			["The deck is 500, actually 550", "The deck is 500", "500"],
			["The deck is 500, actually, make it 550", "The deck is 500", "500"],
			["The deck is 500. Wait, make it 550", "The deck is 500", "500"],
			["The deck is 500, I mean 550", "The deck is 500", "500"],
			["The deck is 500, sorry, 550", "The deck is 500", "500"],
			["The deck is 500, no wait, 550", "The deck is 500", "500"],
			["The deck is 500 or 550", "500", "500"],
			[
				"The deck is 500. He wants it in May. Actually, make it 550.",
				"The deck is 500",
				"500",
			],
		]);
		accepts([
			["The deck is 500, actually 550", "actually 550", "550"],
			["The deck is 500. Wait, make it 550", "make it 550", "550"],
			["The deck is 500, I mean 550", "I mean 550", "550"],
			["The deck is 500 and the stairs are 550", "The deck is 500", "500"],
			["The deck is 500, the stairs 550", "The deck is 500", "500"],
			["He actually called. The deck is 500.", "The deck is 500", "500"],
			["The deck is 500. He can wait for it.", "The deck is 500", "500"],
		]);
	});

	describe("he sets a condition", () => {
		refuses([
			[
				"If he pays cash, the deck is 500, otherwise 550",
				"the deck is 500",
				"500",
			],
			["If he pays cash, the deck is 500", "the deck is 500", "500"],
			["The deck is 500 if he pays cash", "The deck is 500", "500"],
			["The deck is 500, if he pays cash", "The deck is 500", "500"],
			["The deck is 500 unless he wants cedar", "The deck is 500", "500"],
			[
				"The deck is 500 as long as he pays this week",
				"The deck is 500",
				"500",
			],
			["The deck is 500 provided he pays cash", "The deck is 500", "500"],
		]);
		accepts([
			["Let me know if he calls. The deck is 500.", "The deck is 500", "500"],
			[
				"The deck is 500. If he calls, tell him next week.",
				"The deck is 500",
				"500",
			],
		]);
		test("a condition on the tax is not one on the price", async () => {
			const said = "Decking is 500. If he is a church, make it tax exempt";
			expect(await item(said, said, EXEMPT)).toMatchObject(REFUSED);
			expect(
				await item(
					said,
					"Decking is 500. If he is a church, make it tax exempt",
				),
			).toMatchObject(OK);
			expect(await item(said, "Decking is 500")).toMatchObject(OK);
			expect(
				await drafted(
					said,
					priced("500", ["Decking is 500", "make it tax exempt"], EXEMPT),
				),
			).toMatchObject(REFUSED);
		});
	});

	describe("he asks, without a mark", () => {
		refuses([
			["Should I charge 500 for the deck", "charge 500 for the deck", "500"],
			["Should we say 500 for the deck", "say 500 for the deck", "500"],
			["Do you think 500 is fair for the deck", "500", "500"],
			["Is the deck 500", "the deck 500", "500"],
			["Is 500 okay for the deck", "500", "500"],
			["Would 500 be enough for the deck", "500", "500"],
			["What if the deck is 500", "the deck is 500", "500"],
		]);
		accepts([
			["Should be 500 for the deck", "500 for the deck", "500"],
			["Can you put the deck down at 500", "the deck down at 500", "500"],
			["Could you charge 500 for the deck", "charge 500 for the deck", "500"],
			[
				"Do what you think is best for the rest. The deck is 500.",
				"The deck is 500",
				"500",
			],
		]);
	});

	describe("he takes it away, or sets a bound", () => {
		refuses([
			["Cancel the 500", "500", "500"],
			["Cancel the 500 for the deck", "500 for the deck", "500"],
			["Remove the 500 line", "500 line", "500"],
			["Please remove the 500 line", "500 line", "500"],
			["Take off the 500 for the deck", "500 for the deck", "500"],
			["Take the 500 off", "the 500", "500"],
			["Delete the 500 for the deck", "500 for the deck", "500"],
			["The 500 is off the table", "The 500", "500"],
			["It used to be 500", "500", "500"],
			["Less than 500 for the deck", "500 for the deck", "500"],
			["Wrong prices: deck 500", "deck 500", "500"],
			["Do not use this price.\n500", "500", "500"],
		]);
		accepts([
			["Cancel the old estimate. The deck is 500.", "The deck is 500", "500"],
			["Remove the stairs, the deck is 500", "the deck is 500", "500"],
			["Take the stairs off. Make the deck 500.", "Make the deck 500", "500"],
			["The deck is 500 and take off the stairs", "The deck is 500", "500"],
		]);
		test("in the price book, and in a markup", async () => {
			expect(
				await item("Cancel the 500 price for decking", "500 price for decking"),
			).toMatchObject(REFUSED);
			expect(
				await item("Set the 500 price for decking", "500 price for decking"),
			).toMatchObject(OK);
			const marked = (quote: string) =>
				bookLine({ markup_percent: "20", owner_words: quote });
			expect(
				await drafted("Cancel the 20 percent", marked("the 20 percent")),
			).toMatchObject(REFUSED);
			expect(
				await drafted("Add the 20 percent", marked("the 20 percent")),
			).toMatchObject(OK);
		});
	});

	describe("the tax words of another item", () => {
		test.each([
			[
				"The deck is 5000 and the shed is tax exempt",
				["The deck is 5000", "tax exempt"],
			],
			[
				"The deck is 5000 and the shed is tax exempt",
				["The deck is 5000", "the shed is tax exempt"],
			],
			[
				"The deck is 5000. The shed is tax exempt.",
				["The deck is 5000", "tax exempt"],
			],
			[
				"The deck is 5000, the shed is 300 and tax exempt",
				["The deck is 5000", "tax exempt"],
			],
			[
				"The deck is 5000 and the shed is tax exempt",
				["The deck is 5000 and the shed is tax exempt"],
			],
		])("%j quoted as %j does not exempt the deck", async (said, quotes) => {
			expect(await drafted(said, priced("5000", quotes, EXEMPT))).toMatchObject(
				REFUSED,
			);
		});
		test.each([
			[
				"The deck is 5000 and it is tax exempt",
				["The deck is 5000", "tax exempt"],
				"5000",
			],
			[
				"The deck is 5000. It is tax exempt.",
				["The deck is 5000", "It is tax exempt"],
				"5000",
			],
			[
				"The deck is 5000, tax exempt",
				["The deck is 5000, tax exempt"],
				"5000",
			],
			[
				"The shed is 300 and tax exempt, the deck is 5000",
				["The shed is 300 and tax exempt"],
				"300",
			],
			[
				"The deck is 5000. The shed is 300, no tax on the shed.",
				["The shed is 300, no tax on the shed"],
				"300",
			],
		])("%j quoted as %j is exempt at %s", async (said, quotes, amount) => {
			expect(
				await drafted(
					said,
					priced(amount, quotes, {
						...EXEMPT,
						description: amount === "300" ? "Shed" : "Deck",
					}),
				),
			).toMatchObject({
				status: "ok",
				data: { total_minor: Number(amount) * 100 },
			});
		});
		test("the other item's price is still taxed", async () => {
			expect(
				await drafted(
					"The deck is 5000 and the shed is tax exempt",
					priced("5000", ["The deck is 5000"]),
				),
			).toMatchObject({ status: "ok", data: { total_minor: 565_000 } });
		});
		test("in the price book", async () => {
			const said = "Decking is 500 and railings are tax exempt";
			expect(await item(said, said, EXEMPT)).toMatchObject(REFUSED);
			const both = "Decking is 500 and tax exempt";
			expect(await item(both, both, EXEMPT)).toMatchObject(OK);
		});
	});
});

describe("L-1: an answer to a question is the owner's last word on it", () => {
	/** The owner's request, then their answer to the agent's question a minute later. */
	async function answered(request: string, answer: string) {
		const task = await taskSaying(deps, request);
		deps.clock.advance(60_000);
		const at = deps.clock.now();
		const run_id = randomUUID();
		await deps.db.insert(ownerAgentRuns).values({
			id: run_id,
			taskId: task,
			title: "t",
			brief: "x",
			createdAt: at,
		});
		await deps.db.insert(ownerAgentQuestions).values({
			id: randomUUID(),
			taskId: task,
			runId: run_id,
			toolCallId: "q1",
			question: "What is the deck?",
			answer,
			answeredVia: "terminal",
			answeredAt: at,
			state: "answered",
			createdAt: at,
		});
		return { task };
	}
	test.each([
		["Write Pat an estimate for the deck.", "500"],
		["Write Pat an estimate. Is the deck 500 or 550? Ask me.", "500"],
		["Should I charge 500 or 550 for the deck", "500"],
		["The deck is not 500, I think. Ask me.", "500"],
		["Is the deck 500 or 550?", "Yes, 500"],
		["Is the deck 500 or 550?", "$500."],
	])(
		"%j, then %j: the answer is quoted and stands",
		async (request, answer) => {
			const said = await answered(request, answer);
			expect(await drafted(said, priced("500", [answer]))).toMatchObject(OK);
			// The other amount of the question was never his answer.
			expect(await drafted(said, priced("550", ["550"]))).toMatchObject(
				REFUSED,
			);
		},
	);
	test.each([
		["The deck is 500", "not 500, 550"],
		["500", "not 500, 550"],
		["500", "500?"],
	])("%j, then %j: a bare 500 is not his word", async (request, answer) => {
		const said = await answered(request, answer);
		expect(await drafted(said, priced("500", ["500"]))).toMatchObject(REFUSED);
	});
});

/* Each of these fails when one check of plainly_said.ts or owner_words.ts is taken out. */
describe("L-7: each check on its own", () => {
	describe("a sentence that follows takes it back", () => {
		refuses([
			["The deck is 500. No, make it 550", "The deck is 500", "500"],
			["The deck is 500. Scratch that", "The deck is 500", "500"],
			["The deck is 500. Never mind", "The deck is 500", "500"],
			["The deck is 500. That is wrong", "The deck is 500", "500"],
		]);
	});
	describe("a clause before leaves its negation hanging", () => {
		refuses([
			["It is not, to be honest, 500", "500", "500"],
			["I do not think, all in, the deck is 500", "the deck is 500", "500"],
			["Not, as he says, 500", "500", "500"],
		]);
	});
	describe("a question mark", () => {
		refuses([
			["The deck is 500?", "The deck is 500", "500"],
			["So 500 for the deck?", "500 for the deck", "500"],
		]);
		test("on the tax", async () => {
			expect(
				await item("Decking is 500. And tax exempt?", "And tax exempt", EXEMPT),
			).toMatchObject(REFUSED);
			const said = "Decking is 500 and tax exempt?";
			expect(await item(said, "tax exempt", EXEMPT)).toMatchObject(REFUSED);
		});
	});
	describe("a word before that sets it aside", () => {
		refuses([
			["Only go if the deck is 500", "the deck is 500", "500"],
			["Wait unless the deck is 500", "the deck is 500", "500"],
			["Ask whether the deck is 500", "the deck is 500", "500"],
			["Charge more instead of 500", "500", "500"],
			["Charge 550 rather than 500", "500", "500"],
			["I doubt the deck is 500", "the deck is 500", "500"],
			["Avoid charging 500", "charging 500", "500"],
			["Stop charging 500", "charging 500", "500"],
			["Forget the 500 for the deck", "500 for the deck", "500"],
		]);
	});
	describe("words that stand in several places, one of them denied", () => {
		refuses([
			["500 for the deck. Wait for Pat. I never said 500", "500", "500"],
			["The deck is 500. Not 500, 550", "The deck is 500. Not 500, 550", "500"],
			[
				"500 for the stairs and the deck is not 500",
				"500 for the stairs and the deck is not 500",
				"500",
			],
		]);
		test("the tax words", async () => {
			const said =
				"The shed is 300, tax exempt. The deck is 5000. I do not think the deck is tax exempt.";
			for (const quotes of [["The deck is 5000", "tax exempt"], [said]])
				expect(
					await drafted(said, priced("5000", quotes, EXEMPT)),
				).toMatchObject(REFUSED);
		});
	});
	const BOTH = "The deck is 500, tax free or plus tax";
	test.each([
		// The other tax words are cut in two, left out, and quoted.
		"The deck is 500, tax free or plus",
		"The deck is 500, tax free",
		BOTH,
	])(`of "${BOTH}", %j exempts nothing`, async (quote) => {
		expect(await drafted(BOTH, priced("500", [quote], EXEMPT))).toMatchObject(
			REFUSED,
		);
	});
});
