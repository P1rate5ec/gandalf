import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ScriptedEstimateDrafter } from "../../../src/adapters/estimate_drafter/scripted.js";
import {
	auditEvents,
	estimateAnswerOutcomes,
	estimateAnswers,
	estimates,
	jobs,
	leads,
} from "../../../src/db/schema.js";
import { priceDocument, priceLine } from "../../../src/domain/pricing/index.js";
import { getEstimate } from "../../../src/services/office/estimate_views.js";
import {
	reviseEstimate,
	sendEstimate,
	stepEstimate,
} from "../../../src/services/office/estimates.js";
import { OWNER_PAGE } from "../../../src/services/office/owner_words.js";
import { setPriceBookItemActive } from "../../../src/services/office/price_book.js";
import {
	listAnswers,
	markAnswersSeen,
	settleAnswers,
} from "../../../src/services/office/quote_answers.js";
import {
	type BuilderLine,
	createQuote,
	priceBuilderLines,
	reviseQuote,
} from "../../../src/services/office/quote_builder.js";
import { draftFromWords } from "../../../src/services/office/quote_draft.js";
import {
	archiveTemplate,
	getTemplate,
	listTemplates,
	saveTemplateFromEstimate,
} from "../../../src/services/office/quote_templates.js";
import { answerEstimate } from "../../../src/services/quotes/answers.js";
import { createEstimateLinks } from "../../../src/services/quotes/links.js";
import { must } from "../follow_ups/support.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { CONFIG, customer, stockPriceBook, TAXED } from "./support.js";

const SECRET = "a-test-only-link-key-of-forty-characters!";
const SITE = { ...CONFIG, website: { address: "https://example.test" } };

let deps: TestDeps;
let who: { contact_id: string; lead_id: string };
const start = async (config: unknown) => {
	const base = await createTestDeps(config);
	deps = { ...base, estimate_links: createEstimateLinks(base.config, SECRET) };
	who = await customer(deps);
	await stockPriceBook(deps);
};
beforeEach(() => start(SITE));
afterEach(async () => {
	await deps.close();
});

const book = (over: Partial<BuilderLine> = {}): BuilderLine => ({
	item_code: "DECK",
	description: "",
	quantity: "10",
	unit: "",
	unit_price_minor: null,
	markup_bps: 0,
	tax_class: "standard",
	...over,
});
const own = (over: Partial<BuilderLine> = {}): BuilderLine => ({
	item_code: null,
	description: "Labour",
	quantity: "8",
	unit: "hour",
	unit_price_minor: 8500,
	markup_bps: 0,
	tax_class: "standard",
	...over,
});
const quote = (lines: BuilderLine[], over = {}) =>
	createQuote(deps, {
		contact_id: who.contact_id,
		lead_id: who.lead_id,
		job_id: null,
		product_request_id: null,
		title: "Cedar deck",
		notes: "Gate on the north side.",
		terms: "Half before we start.",
		valid_until: "2030-03-31",
		lines,
		...over,
	});

/** Made, approved and handed over in person: out with the customer. */
async function sentQuote(lines = [book(), own()]) {
	const made = await must(quote(lines));
	const seen = {
		estimate_id: made.estimate_id,
		version: made.version,
		total_minor: made.total_minor,
	};
	await must(stepEstimate(deps, { ...seen, to: "approved" }));
	await must(sendEstimate(deps, { ...seen, channel: "in_person" }));
	return made;
}

const tokenFor = async (estimate_id: string) => {
	const row = await getEstimate(deps, estimate_id);
	const link = deps.estimate_links?.linkFor(
		estimate_id,
		row?.version ?? 0,
		new Date("2030-02-01T00:00:00Z"),
	);
	return link?.slice(link.lastIndexOf("/") + 1) ?? "";
};

describe("the phone's builder prices through the office only", () => {
	test("totals are the pricing domain's, in integer minor units", async () => {
		const priced = await must(
			priceBuilderLines(deps, [book({ markup_bps: 1500 }), own()]),
		);
		// 10 x 12.50 x 1.15 = 143.75; 8 x 85 = 680
		const a = priceLine({ quantity: "10", unit_minor: 1250, markup_bps: 1500 });
		const b = priceLine({ quantity: "8", unit_minor: 8500, markup_bps: 0 });
		expect(a.ok && b.ok).toBe(true);
		if (!a.ok || !b.ok) return;
		expect(priced.lines.map((l) => l.amount_minor)).toEqual([a.value, b.value]);
		const totals = priceDocument(
			priced.lines.map((l) => ({
				amount_minor: l.amount_minor,
				tax_class: l.tax_class,
			})),
			deps.config.pricing.tax,
		);
		expect(totals.ok && totals.value.total_minor).toBe(priced.total_minor);
		expect(priced.total_minor).toBe(14_375 + 68_000);
	});

	test("a configured tax is added by pricing, not by the phone", async () => {
		await deps.close();
		await start({ ...TAXED, website: SITE.website });
		const priced = await must(
			priceBuilderLines(deps, [
				own({ quantity: "1", unit_price_minor: 10_000 }),
			]),
		);
		expect(priced).toMatchObject({
			tax_status: "added",
			tax_minor: 1300,
			total_minor: 11_300,
		});
	});

	test("a line with neither an item nor a price needs one, and nothing is made", async () => {
		const refused = await quote([
			book(),
			own({ unit_price_minor: null, description: "Railing" }),
		]);
		expect(refused.ok).toBe(false);
		if (!refused.ok)
			expect(refused.error.message).toContain(
				'Line 2 needs a price: "Railing"',
			);
		expect(await deps.db.select().from(estimates)).toEqual([]);
	});

	test("a price book line never carries a price from the phone", async () => {
		const refused = await priceBuilderLines(deps, [
			book({ unit_price_minor: 1 }),
		]);
		expect(refused.ok).toBe(false);
	});

	test("an unknown or retired item is refused", async () => {
		expect(
			(await priceBuilderLines(deps, [book({ item_code: "NOPE" })])).ok,
		).toBe(false);
		await must(setPriceBookItemActive(deps, { code: "DECK", active: false }));
		expect((await priceBuilderLines(deps, [book()])).ok).toBe(false);
	});

	test("a markup above the business's ceiling is refused", async () => {
		await deps.close();
		await start({
			...SITE,
			pricing: { max_markup_percent: 20 },
		});
		expect(
			(await priceBuilderLines(deps, [book({ markup_bps: 2000 })])).ok,
		).toBe(true);
		const over = await priceBuilderLines(deps, [book({ markup_bps: 2001 })]);
		expect(over.ok).toBe(false);
		if (!over.ok) expect(over.error.message).toContain("20 percent");
	});

	test("an estimate for a job takes the job's lead and names the job", async () => {
		const [job] = await deps.db
			.insert(jobs)
			.values({ contactId: who.contact_id, leadId: who.lead_id })
			.returning({ id: jobs.id });
		const made = await must(
			quote([book()], { lead_id: null, job_id: job?.id ?? "" }),
		);
		const [row] = await deps.db
			.select()
			.from(estimates)
			.where(eq(estimates.id, made.estimate_id));
		expect(row).toMatchObject({
			leadId: who.lead_id,
			jobId: job?.id,
			terms: "Half before we start.",
		});
		const other = await customer(deps, { phoneE164: "+14165550999" });
		expect(
			(
				await quote([book()], {
					contact_id: other.contact_id,
					lead_id: null,
					job_id: job?.id ?? "",
				})
			).ok,
		).toBe(false);
	});

	test("a revision names the version seen; terms stay unless given", async () => {
		const made = await must(quote([book()]));
		const stale = await reviseQuote(deps, {
			estimate_id: made.estimate_id,
			version: 2,
			title: "Cedar deck",
			notes: "",
			terms: "",
			valid_until: "",
			lines: [book()],
			reopen: false,
		});
		expect(stale.ok).toBe(false);
		const v2 = await must(
			reviseQuote(deps, {
				estimate_id: made.estimate_id,
				version: 1,
				title: "Cedar deck, bigger",
				notes: "",
				terms: "Paid on completion.",
				valid_until: "",
				lines: [book({ quantity: "20" })],
				reopen: false,
			}),
		);
		expect(v2).toMatchObject({ version: 2, total_minor: 25_000 });
		// The computer's own form leaves the terms out: they are kept.
		await must(
			reviseEstimate(
				deps,
				{
					estimate_id: made.estimate_id,
					title: "Cedar deck",
					notes: "",
					valid_until: "",
					lines: [
						{
							item_code: "DECK",
							description: "",
							quantity: "1",
							unit: "",
							amount: "",
							tax_class: "standard",
							markup_percent: "",
							owner_words: "",
						},
					],
					reopen: false,
				},
				OWNER_PAGE,
			),
		);
		expect((await getEstimate(deps, made.estimate_id))?.terms).toBe(
			"Paid on completion.",
		);
	});
});

describe("templates", () => {
	test("saved from an estimate without its customer or notes; priced again when used", async () => {
		const made = await must(quote([book({ markup_bps: 1000 }), own()]));
		const saved = await must(
			saveTemplateFromEstimate(deps, {
				estimate_id: made.estimate_id,
				name: "Standard deck",
			}),
		);
		expect((await listTemplates(deps)).map((t) => t.name)).toEqual([
			"Standard deck",
		]);
		expect(
			(
				await saveTemplateFromEstimate(deps, {
					estimate_id: made.estimate_id,
					name: "standard DECK",
				})
			).ok,
		).toBe(false);
		const t = await getTemplate(deps, saved.template_id);
		expect(t).toMatchObject({
			title: "Cedar deck",
			terms: "Half before we start.",
		});
		expect(JSON.stringify(t)).not.toContain("Gate on the north side");
		expect(JSON.stringify(t)).not.toContain(who.contact_id);
		expect(t?.lines).toMatchObject([
			{
				item_code: "DECK",
				quantity: "10",
				markup_bps: 1000,
				unit_price_minor: null,
				book_price_minor: 1250,
				status: "priced",
			},
			{
				item_code: null,
				description: "Labour",
				unit_price_minor: 8500,
				status: "priced",
			},
		]);
		// The price book changes: the template's book line follows it.
		await must(
			(
				await import("../../../src/services/office/price_book.js")
			).savePriceBookItem(deps, {
				code: "DECK",
				description: "Cedar decking",
				unit: "sqft",
				price: "13.00",
				cost: "4.10",
				tax_class: "standard",
			}),
		);
		expect(
			(await getTemplate(deps, saved.template_id))?.lines[0],
		).toMatchObject({ book_price_minor: 1300 });
		await must(setPriceBookItemActive(deps, { code: "DECK", active: false }));
		expect(
			(await getTemplate(deps, saved.template_id))?.lines[0],
		).toMatchObject({
			item_code: null,
			status: "needs_price",
			unit_price_minor: null,
		});
		await must(archiveTemplate(deps, saved.template_id));
		expect(await listTemplates(deps)).toEqual([]);
		expect(await getTemplate(deps, saved.template_id)).toBeUndefined();
	});
});

describe("draft it for me: the model proposes, the price book decides", () => {
	const proposal = (
		lines: { item_code: string; description: string; quantity: string }[],
	) => ({
		title: "Back deck",
		lines,
		questions: ["Is there a gate?"],
	});

	test("only price book codes are priced; the rest need a price; no markup comes from the model", async () => {
		const drafter = new ScriptedEstimateDrafter([
			proposal([
				{
					item_code: "deck",
					description: "whatever the model says",
					quantity: "12",
				},
				{ item_code: "RAIL-99", description: "Railing", quantity: "6" },
				{ item_code: "", description: "Haul away for $300", quantity: "1" },
				{ item_code: "", description: "Stairs", quantity: "about three" },
			]),
		]);
		const out = await draftFromWords(
			deps,
			drafter,
			"A 12 square foot cedar deck with railing and stairs",
		);
		expect(out.ok).toBe(true);
		if (!out.ok) return;
		expect(out.draft.lines).toEqual([
			expect.objectContaining({
				item_code: "DECK",
				description: "",
				quantity: "12",
				unit: "sqft",
				book_price_minor: 1250,
				unit_price_minor: null,
				markup_bps: 0,
				status: "priced",
			}),
			expect.objectContaining({
				item_code: null,
				description: "Railing",
				unit_price_minor: null,
				book_price_minor: null,
				status: "needs_price",
			}),
			// "Haul away for $300" stated a price: the line is dropped, never priced from it.
			expect.objectContaining({
				item_code: null,
				description: "Stairs",
				quantity: "1",
				status: "needs_price",
				note: expect.stringContaining("Check the quantity."),
			}),
		]);
		expect(out.draft.lines).toHaveLength(3);
		// Lines that need a price cannot become an estimate until the owner gives one.
		const asSent = out.draft.lines.map((l) => ({
			item_code: l.item_code,
			description: l.description,
			quantity: l.quantity,
			unit: l.unit,
			unit_price_minor: l.unit_price_minor,
			markup_bps: l.markup_bps,
			tax_class: l.tax_class,
		}));
		expect((await priceBuilderLines(deps, asSent)).ok).toBe(false);
	});

	test("the drafter is sent codes, descriptions and units: no price, cost or card", async () => {
		const drafter = new ScriptedEstimateDrafter([proposal([])]);
		await draftFromWords(
			deps,
			drafter,
			"Deck for Pat, card 4111 1111 1111 1111",
		);
		expect(drafter.requests).toHaveLength(1);
		const sent = JSON.stringify(drafter.requests[0]);
		expect(drafter.requests[0]?.catalogue).toEqual([
			{ code: "DECK", description: "Cedar decking", unit: "sqft" },
		]);
		expect(sent).not.toContain("1250");
		expect(sent).not.toContain("410");
		expect(sent).not.toContain("4111 1111 1111 1111");
	});

	test("off, empty price book, failures: plain refusals, nothing stored", async () => {
		expect(await draftFromWords(deps, undefined, "A deck")).toEqual({
			ok: false,
			code: "drafter_off",
		});
		expect(
			await draftFromWords(
				deps,
				new ScriptedEstimateDrafter([{ fail: "timeout" }]),
				"A deck",
			),
		).toEqual({ ok: false, code: "timeout" });
		expect(
			await draftFromWords(
				deps,
				new ScriptedEstimateDrafter([{ nonsense: true }]),
				"A deck",
			),
		).toEqual({ ok: false, code: "bad_answer" });
		expect(
			await draftFromWords(deps, new ScriptedEstimateDrafter([]), ""),
		).toEqual({ ok: false, code: "bad_words" });
		await must(setPriceBookItemActive(deps, { code: "DECK", active: false }));
		expect(
			await draftFromWords(
				deps,
				new ScriptedEstimateDrafter([proposal([])]),
				"A deck",
			),
		).toEqual({ ok: false, code: "no_price_book" });
		expect(await deps.db.select().from(estimates)).toEqual([]);
	});
});

describe("customers' answers are applied on the owner's side", () => {
	const accept = async (estimate_id: string, name = "Pat Example") => {
		const token = await tokenFor(estimate_id);
		const { customerEstimate } = await import(
			"../../../src/services/quotes/customer_view.js"
		);
		const row = await getEstimate(deps, estimate_id);
		const view = await customerEstimate(
			deps.db,
			deps.config.business.name,
			estimate_id,
			row?.version ?? 1,
		);
		return answerEstimate(deps, {
			kind: "accepted",
			token,
			shown_hash: view?.version_hash ?? "",
			signer_name: name,
			agreed: true,
			address: "203.0.113.7",
		});
	};

	test("an acceptance of the version out with the customer is applied once; the lead stays the owner's to win", async () => {
		const made = await sentQuote();
		const answered = await accept(made.estimate_id);
		expect(answered.ok).toBe(true);
		// The site never touched the estimate.
		expect((await getEstimate(deps, made.estimate_id))?.state).toBe("sent");
		expect(await settleAnswers(deps)).toEqual({
			applied: 1,
			stale: 0,
			questions: 0,
		});
		expect(await settleAnswers(deps)).toEqual({
			applied: 0,
			stale: 0,
			questions: 0,
		});
		expect((await getEstimate(deps, made.estimate_id))?.state).toBe("accepted");
		const [lead] = await deps.db
			.select()
			.from(leads)
			.where(eq(leads.id, who.lead_id));
		// Winning a lead is the owner's own edge (lead machine): the system tries, is refused, and says so.
		expect(lead?.status).not.toBe("won");
		const [answer] = await deps.db.select().from(estimateAnswers);
		expect(answer).toMatchObject({
			kind: "accepted",
			signerName: "Pat Example",
			version: 1,
		});
		expect(answer?.addressHash).toMatch(/^[0-9a-f]{64}$/);
		expect(answer?.addressHash).not.toContain("203.0.113.7");
		const audit = await deps.db.select().from(auditEvents);
		const actions = audit.map((a) => a.action);
		expect(actions).toContain("estimate_accepted_on_link");
		expect(actions).toContain("estimate_accepted");
		expect(actions).toContain("lead_not_won");
		// The audit never holds the name the customer typed.
		expect(JSON.stringify(audit)).not.toContain("Pat Example");
		const unseen = await listAnswers(deps, { unseen: true });
		expect(unseen).toMatchObject([
			{ outcome: "applied", signer_name: "Pat Example", seen: false },
		]);
		await must(markAnswersSeen(deps, [unseen[0]?.id ?? ""]));
		expect(await listAnswers(deps, { unseen: true })).toEqual([]);
	});

	test("an acceptance that arrives after the owner changed the estimate is stale, and nothing moves", async () => {
		const made = await sentQuote();
		expect((await accept(made.estimate_id)).ok).toBe(true);
		// The owner reopens and changes it before the acceptance is settled.
		await must(
			reviseQuote(deps, {
				estimate_id: made.estimate_id,
				version: 1,
				title: "Cedar deck",
				notes: "",
				terms: "",
				valid_until: "",
				lines: [book({ quantity: "30" })],
				reopen: true,
			}),
		);
		expect(await settleAnswers(deps)).toEqual({
			applied: 0,
			stale: 1,
			questions: 0,
		});
		expect((await getEstimate(deps, made.estimate_id))?.state).toBe("draft");
		const [outcome] = await deps.db.select().from(estimateAnswerOutcomes);
		expect(outcome).toMatchObject({ outcome: "stale" });
		expect(outcome?.detail).toContain("version 2");
	});

	test("a declined estimate is not accepted by a late acceptance", async () => {
		const made = await sentQuote();
		expect((await accept(made.estimate_id)).ok).toBe(true);
		await must(
			stepEstimate(deps, {
				estimate_id: made.estimate_id,
				version: 1,
				total_minor: made.total_minor,
				to: "declined",
			}),
		);
		expect(await settleAnswers(deps)).toMatchObject({ stale: 1 });
		expect((await getEstimate(deps, made.estimate_id))?.state).toBe("declined");
	});

	test("an acceptance whose stored hash is not the version's is stale", async () => {
		const made = await sentQuote();
		const token = await tokenFor(made.estimate_id);
		// Written straight into the table, as a forged row would be.
		await deps.db.insert(estimateAnswers).values({
			estimateId: made.estimate_id,
			version: 1,
			versionHash: "f".repeat(64),
			kind: "accepted",
			signerName: "Someone",
			addressHash: "a".repeat(64),
			answeredAt: deps.clock.now(),
		});
		expect(token).not.toBe("");
		expect(await settleAnswers(deps)).toMatchObject({ stale: 1, applied: 0 });
		expect((await getEstimate(deps, made.estimate_id))?.state).toBe("sent");
	});

	test("a question is kept for the owner", async () => {
		const made = await sentQuote();
		const token = await tokenFor(made.estimate_id);
		const { customerEstimate } = await import(
			"../../../src/services/quotes/customer_view.js"
		);
		const view = await customerEstimate(
			deps.db,
			deps.config.business.name,
			made.estimate_id,
			1,
		);
		const asked = await answerEstimate(deps, {
			kind: "question",
			token,
			shown_hash: view?.version_hash ?? "",
			question: "Can you start in May? My card is 4111 1111 1111 1111",
			address: "203.0.113.7",
		});
		expect(asked.ok).toBe(true);
		expect(await settleAnswers(deps)).toMatchObject({ questions: 1 });
		const [a] = await listAnswers(deps, { estimate_id: made.estimate_id });
		expect(a?.question).toContain("Can you start in May?");
		expect(a?.question).not.toContain("4111 1111 1111 1111");
		expect((await getEstimate(deps, made.estimate_id))?.state).toBe("sent");
	});
});
