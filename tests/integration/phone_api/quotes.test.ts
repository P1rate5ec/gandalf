// The phone's estimate builder (lane quotes, D-166): price book, pricing, create, revise, preview,
// templates, draft-for-me and the customers' answers.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ScriptedEstimateDrafter } from "../../../src/adapters/estimate_drafter/scripted.js";
import { parseBusinessConfig } from "../../../src/config/business.js";
import { estimates, jobs, leads } from "../../../src/db/schema.js";
import { priceDocument, priceLine } from "../../../src/domain/pricing/index.js";
import {
	sendEstimate,
	stepEstimate,
} from "../../../src/services/office/estimates.js";
import { answerEstimate } from "../../../src/services/quotes/answers.js";
import { customerEstimate } from "../../../src/services/quotes/customer_view.js";
import { createEstimateLinks } from "../../../src/services/quotes/links.js";
import { must } from "../follow_ups/support.js";
import { customer, stockPriceBook } from "../office/support.js";
import { type Harness, harness } from "./support.js";

const SECRET = "a-test-only-link-key-of-forty-characters!";
let h: Harness;
let who: { contact_id: string; lead_id: string };
let drafter: ScriptedEstimateDrafter;

beforeEach(async () => {
	drafter = new ScriptedEstimateDrafter([]);
	h = await harness({ extra: { drafter } });
	who = await customer(h.deps);
	await stockPriceBook(h.deps);
});
afterEach(async () => {
	await h.close();
});

const deckLine = (over = {}) => ({
	item_code: "DECK",
	description: "",
	quantity: "10",
	unit: "",
	unit_price_minor: null,
	markup_bps: 1000,
	tax_class: "standard",
	...over,
});
const labourLine = (over = {}) => ({
	item_code: null,
	description: "Labour",
	quantity: "8",
	unit: "hour",
	unit_price_minor: 8500,
	markup_bps: 0,
	tax_class: "standard",
	...over,
});
const newQuote = (over = {}) => ({
	contact_id: who.contact_id,
	lead_id: who.lead_id,
	title: "Back deck",
	notes: "Gate on the north side.",
	terms: "Half before we start.",
	valid_until: "2030-03-31",
	lines: [deckLine(), labourLine()],
	...over,
});

/** Out with the customer: approved and handed over in person. */
async function sent(estimate_id: string, version = 1) {
	const [row] = await h.deps.db
		.select()
		.from(estimates)
		.where(eq(estimates.id, estimate_id));
	const seen = {
		estimate_id,
		version,
		total_minor: row?.totalMinor ?? 0,
	};
	await must(stepEstimate(h.deps, { ...seen, to: "approved" }));
	await must(sendEstimate(h.deps, { ...seen, channel: "in_person" }));
}

describe("the price book and the subjects", () => {
	test("searches the price book, prices in minor units, and never shows the cost", async () => {
		const res = await h.get("/quotes/price-book?q=cedar");
		expect(res.status).toBe(200);
		expect(res.body.currency).toBe("CAD");
		expect(res.body.items).toEqual([
			{
				code: "DECK",
				description: "Cedar decking",
				unit: "sqft",
				price: { minor: 1250, currency: "CAD" },
				tax_class: "standard",
			},
		]);
		expect(JSON.stringify(res.body)).not.toContain("410");
		expect((await h.get("/quotes/price-book?q=zzz")).body.items).toEqual([]);
	});

	test("lists a contact's open leads and jobs to quote for; an unknown contact is 404", async () => {
		await h.deps.db
			.insert(jobs)
			.values({ contactId: who.contact_id, leadId: who.lead_id });
		const res = await h.get(`/quotes/subjects/${who.contact_id}`);
		expect(res.status).toBe(200);
		expect(res.body.leads).toHaveLength(1);
		expect(res.body.leads[0]).toMatchObject({
			id: who.lead_id,
			job_type: "Deck",
		});
		expect(res.body.jobs).toHaveLength(1);
		expect(res.body.jobs[0]).toMatchObject({
			lead_id: who.lead_id,
			job_type: "Deck",
		});
		expect(
			(await h.get("/quotes/subjects/00000000-0000-4000-8000-00000000dead"))
				.status,
		).toBe(404);
		expect((await h.get("/quotes/subjects/not-a-uuid")).status).toBe(404);
	});
});

describe("pricing is the server's, from the domain", () => {
	test("the phone's totals equal priceLine and priceDocument on the same lines", async () => {
		const res = await h.post("/quotes/price", {
			lines: [deckLine(), labourLine()],
		});
		expect(res.status).toBe(200);
		const a = priceLine({
			unit_minor: 1250,
			quantity: "10",
			markup_bps: 1000,
		});
		const b = priceLine({ unit_minor: 8500, quantity: "8", markup_bps: 0 });
		expect(a.ok && b.ok).toBe(true);
		if (!a.ok || !b.ok) return;
		const doc = priceDocument(
			[
				{ amount_minor: a.value, tax_class: "standard" },
				{ amount_minor: b.value, tax_class: "standard" },
			],
			h.deps.config.pricing.tax,
		);
		expect(doc.ok).toBe(true);
		if (!doc.ok) return;
		expect(res.body.total).toEqual({
			minor: doc.value.total_minor,
			currency: "CAD",
		});
		// 10 x 12.50 x 1.10 + 8 x 85 = 817.50
		expect(res.body.total.minor).toBe(81_750);
		expect(res.body.lines[0].amount.minor).toBe(13_750);
	});

	test("a price on a price book line, a made-up code, or a line with no price is refused", async () => {
		const priced = await h.post("/quotes/price", {
			lines: [deckLine({ unit_price_minor: 1 })],
		});
		expect(priced.status).toBe(422);
		const unknown = await h.post("/quotes/price", {
			lines: [deckLine({ item_code: "RAIL-99" })],
		});
		expect(unknown.status).toBe(404);
		expect(unknown.body.error).toBe("not_found");
		const bare = await h.post("/quotes/price", {
			lines: [labourLine({ unit_price_minor: null })],
		});
		expect(bare.status).toBe(422);
		expect(bare.body.message).toMatch(/needs a price/);
	});

	test("a markup past the domain's ceiling never reaches pricing", async () => {
		// The business's own lower ceiling is tested in tests/integration/office/quotes.test.ts.
		const res = await h.post("/quotes/price", {
			lines: [deckLine({ markup_bps: 100_001 })],
		});
		expect(res.status).toBe(400);
	});

	test("bad shapes are 400, not a crash", async () => {
		expect((await h.post("/quotes/price", { lines: [] })).status).toBe(400);
		expect(
			(await h.post("/quotes/price", { lines: [deckLine({ extra: 1 })] }))
				.status,
		).toBe(400);
		expect((await h.post("/quotes", { title: "x" })).status).toBe(400);
	});
});

describe("create, revise, edit and preview", () => {
	test("creates a draft for a lead; the stored total is the domain's", async () => {
		const res = await h.post("/quotes", newQuote());
		expect(res.status).toBe(200);
		expect(res.body).toMatchObject({
			version: 1,
			total: { minor: 81_750, currency: "CAD" },
		});
		const [row] = await h.deps.db
			.select()
			.from(estimates)
			.where(eq(estimates.id, res.body.estimate_id));
		expect(row).toMatchObject({
			state: "draft",
			totalMinor: 81_750,
			terms: "Half before we start.",
		});
	});

	test("creates one for a job: it is tied to the job and the job's lead", async () => {
		const [job] = await h.deps.db
			.insert(jobs)
			.values({ contactId: who.contact_id, leadId: who.lead_id })
			.returning({ id: jobs.id });
		const res = await h.post(
			"/quotes",
			newQuote({ lead_id: null, job_id: job?.id }),
		);
		expect(res.status).toBe(200);
		const [row] = await h.deps.db
			.select()
			.from(estimates)
			.where(eq(estimates.id, res.body.estimate_id));
		expect(row).toMatchObject({ jobId: job?.id, leadId: who.lead_id });
	});

	test("a lead of another contact is refused", async () => {
		const other = await customer(h.deps, {
			phoneE164: "+14165550999",
			email: "other@example.test",
		});
		const res = await h.post("/quotes", newQuote({ lead_id: other.lead_id }));
		expect(res.status).toBeGreaterThanOrEqual(404);
		expect(res.status).toBeLessThan(500);
	});

	test("revises with the version seen; a stale version is 409", async () => {
		const made = (await h.post("/quotes", newQuote())).body;
		const v2 = await h.post(`/quotes/${made.estimate_id}/revise`, {
			version: 1,
			title: "Back deck, bigger",
			lines: [deckLine({ quantity: "20" })],
		});
		expect(v2.status).toBe(200);
		expect(v2.body).toMatchObject({
			version: 2,
			total: { minor: 27_500, currency: "CAD" },
		});
		const stale = await h.post(`/quotes/${made.estimate_id}/revise`, {
			version: 1,
			title: "Back deck",
			lines: [deckLine()],
		});
		expect(stale.status).toBe(409);
		const edit = await h.get(`/quotes/${made.estimate_id}/edit`);
		expect(edit.status).toBe(200);
		expect(edit.body).toMatchObject({
			version: 2,
			title: "Back deck, bigger",
			// Not given in the revision: kept.
			terms: "Half before we start.",
		});
		expect(edit.body.lines[0]).toMatchObject({
			item_code: "DECK",
			unit_price_minor: null,
			book_price: { minor: 1250, currency: "CAD" },
			markup_bps: 1000,
			status: "priced",
		});
	});

	test("the preview is the customer's view: a marked-up line shows no unit price, and no link before sending", async () => {
		const made = (await h.post("/quotes", newQuote())).body;
		const res = await h.get(`/quotes/${made.estimate_id}/preview`);
		expect(res.status).toBe(200);
		expect(res.body).toMatchObject({
			business: "Birchline Builders",
			version: 1,
			title: "Back deck",
			notes: "Gate on the north side.",
			terms: "Half before we start.",
			total: { minor: 81_750, currency: "CAD" },
			link: null,
			// The harness's business has no site address: links are off.
			link_state: "links_off",
		});
		expect(res.body.lines[0].unit_price).toBeNull();
		expect(res.body.lines[1].unit_price).toEqual({
			minor: 8500,
			currency: "CAD",
		});
		expect(res.body.version_hash).toMatch(/^[0-9a-f]{64}$/);
		const view = await customerEstimate(
			h.deps.db,
			"Birchline Builders",
			made.estimate_id,
			1,
		);
		expect(res.body.version_hash).toBe(view?.version_hash);
		expect(JSON.stringify(res.body)).not.toContain("1000");
		expect((await h.get("/quotes/not-a-uuid/preview")).status).toBe(404);
	});
});

describe("templates", () => {
	test("saves an estimate as a template, starts from it at today's prices, and archives it", async () => {
		const made = (await h.post("/quotes", newQuote())).body;
		const saved = await h.post("/quotes/templates", {
			estimate_id: made.estimate_id,
			name: "Standard deck",
		});
		expect(saved.status).toBe(200);
		const list = await h.get("/quotes/templates");
		expect(list.body.templates).toHaveLength(1);
		const id = list.body.templates[0].id;
		const one = await h.get(`/quotes/templates/${id}`);
		expect(one.body).toMatchObject({
			name: "Standard deck",
			title: "Back deck",
			terms: "Half before we start.",
		});
		expect(one.body.lines).toHaveLength(2);
		// Notes and the customer are the estimate's own: not in the template.
		expect(JSON.stringify(one.body)).not.toContain("north side");
		const again = await h.post("/quotes/templates", {
			estimate_id: made.estimate_id,
			name: "standard DECK",
		});
		expect(again.status).toBe(409);
		expect((await h.post(`/quotes/templates/${id}/archive`)).status).toBe(200);
		expect((await h.get("/quotes/templates")).body.templates).toEqual([]);
	});
});

describe("draft it for me", () => {
	test("proposes lines from the price book only; anything else needs a price", async () => {
		drafter = new ScriptedEstimateDrafter([
			{
				title: "Back deck",
				lines: [
					{ item_code: "DECK", description: "decking", quantity: "12" },
					{ item_code: "", description: "Haul away", quantity: "1" },
				],
				questions: ["Is there a gate?"],
			},
		]);
		await h.close();
		h = await harness({ extra: { drafter } });
		who = await customer(h.deps);
		await stockPriceBook(h.deps);
		const res = await h.post("/quotes/draft", {
			words: "A 12 square foot cedar deck and haul the old one away",
		});
		expect(res.status).toBe(200);
		expect(res.body.lines).toEqual([
			expect.objectContaining({
				item_code: "DECK",
				quantity: "12",
				unit_price_minor: null,
				book_price: { minor: 1250, currency: "CAD" },
				markup_bps: 0,
				status: "priced",
			}),
			expect.objectContaining({
				item_code: null,
				description: "Haul away",
				unit_price_minor: null,
				status: "needs_price",
			}),
		]);
		expect(res.body.questions).toEqual(["Is there a gate?"]);
		// Nothing was saved.
		expect(await h.deps.db.select().from(estimates)).toEqual([]);
		// The model saw codes and words, never prices or costs.
		const sentToModel = JSON.stringify(drafter.requests);
		expect(sentToModel).not.toContain("1250");
		expect(sentToModel).not.toContain("410");
	});

	test("off, empty price book, bad words and a failing provider each say so plainly", async () => {
		await h.close();
		h = await harness();
		expect(
			(await h.post("/quotes/draft", { words: "A deck" })).body.error,
		).toBe("drafter_off");
		await h.close();
		drafter = new ScriptedEstimateDrafter([{ fail: "timeout" }]);
		h = await harness({ extra: { drafter } });
		const empty = await h.post("/quotes/draft", { words: "A deck" });
		expect(empty.status).toBe(409);
		expect(empty.body.error).toBe("no_price_book");
		await stockPriceBook(h.deps);
		expect((await h.post("/quotes/draft", { words: "ab" })).status).toBe(422);
		const slow = await h.post("/quotes/draft", { words: "A deck" });
		expect(slow.status).toBe(504);
		expect(slow.body.error).toBe("draft_failed");
		expect((await h.post("/quotes/draft", {})).status).toBe(400);
	});
});

describe("the customers' answers", () => {
	async function answered() {
		const made = (await h.post("/quotes", newQuote())).body;
		await sent(made.estimate_id);
		const config = parseBusinessConfig({
			...h.deps.config,
			website: { address: "https://site.example" },
		});
		const links = createEstimateLinks(config, SECRET);
		const site = { ...h.deps, config, estimate_links: links };
		const link = links?.linkFor(
			made.estimate_id,
			1,
			new Date("2030-02-01T00:00:00Z"),
		);
		const token = link?.slice(link.lastIndexOf("/") + 1) ?? "";
		const view = await customerEstimate(
			h.deps.db,
			config.business.name,
			made.estimate_id,
			1,
		);
		return { made, site, token, hash: view?.version_hash ?? "" };
	}

	test("an acceptance shows up once, is applied on reading, and can be marked seen", async () => {
		const { made, site, token, hash } = await answered();
		const done = await answerEstimate(site, {
			kind: "accepted",
			token,
			shown_hash: hash,
			signer_name: "Pat Example",
			agreed: true,
			address: "203.0.113.9",
		});
		expect(done.ok).toBe(true);
		const res = await h.get("/quotes/answers?unseen=1");
		expect(res.status).toBe(200);
		expect(res.body.answers).toEqual([
			expect.objectContaining({
				estimate_id: made.estimate_id,
				kind: "accepted",
				signer_name: "Pat Example",
				version: 1,
				outcome: "applied",
				seen: false,
			}),
		]);
		expect(JSON.stringify(res.body)).not.toContain("203.0.113.9");
		const detail = await h.get(`/estimates/${made.estimate_id}`);
		expect(detail.body.state ?? detail.body.estimate?.state).toBe("accepted");
		// Lead quoted -> won is the owner's step; the system leaves it.
		const [lead] = await h.deps.db
			.select()
			.from(leads)
			.where(eq(leads.id, who.lead_id));
		expect(lead?.status).not.toBe("won");
		const seen = await h.post("/quotes/answers/seen", {
			ids: [res.body.answers[0].id],
		});
		expect(seen.status).toBe(200);
		expect((await h.get("/quotes/answers?unseen=1")).body.answers).toEqual([]);
		expect(
			(await h.get(`/quotes/answers?estimate_id=${made.estimate_id}`)).body
				.answers,
		).toHaveLength(1);
		expect(
			(await h.get("/quotes/answers?estimate_id=not-a-uuid")).body.answers,
		).toEqual([]);
		expect((await h.post("/quotes/answers/seen", { ids: [] })).status).toBe(
			400,
		);
	});

	test("an acceptance of a version that changed before the owner read it is stale, not applied", async () => {
		const { made, site, token, hash } = await answered();
		await answerEstimate(site, {
			kind: "accepted",
			token,
			shown_hash: hash,
			signer_name: "Pat Example",
			agreed: true,
			address: "203.0.113.9",
		});
		// The owner changes it before reading the answer.
		const v2 = await h.post(`/quotes/${made.estimate_id}/revise`, {
			version: 1,
			title: "Back deck",
			lines: [deckLine({ quantity: "30" })],
			reopen: true,
		});
		expect(v2.status).toBe(200);
		const res = await h.get(`/quotes/answers?estimate_id=${made.estimate_id}`);
		expect(res.body.answers[0]).toMatchObject({ outcome: "stale" });
		const [row] = await h.deps.db
			.select()
			.from(estimates)
			.where(eq(estimates.id, made.estimate_id));
		expect(row?.state).not.toBe("accepted");
	});

	test("a question is listed for the owner and leaves the estimate open", async () => {
		const { made, site, token, hash } = await answered();
		await answerEstimate(site, {
			kind: "question",
			token,
			shown_hash: hash,
			question: "Can you start in May?",
			address: "203.0.113.9",
		});
		const res = await h.get("/quotes/answers?unseen=1");
		expect(res.body.answers[0]).toMatchObject({
			kind: "question",
			question: "Can you start in May?",
			outcome: "question",
		});
		const [row] = await h.deps.db
			.select()
			.from(estimates)
			.where(eq(estimates.id, made.estimate_id));
		expect(row?.state).toBe("sent");
	});
});

test("every quotes route needs the paired phone's token", async () => {
	for (const path of [
		"/quotes/price-book",
		"/quotes/templates",
		"/quotes/answers",
		`/quotes/subjects/${who.contact_id}`,
	]) {
		const res = await h.app.inject({ method: "GET", url: `/m/v1${path}` });
		expect(res.statusCode).toBe(401);
	}
	const res = await h.app.inject({
		method: "POST",
		url: "/m/v1/quotes",
		headers: { "content-type": "application/json" },
		payload: JSON.stringify(newQuote()),
	});
	expect(res.statusCode).toBe(401);
	expect(await h.deps.db.select().from(estimates)).toEqual([]);
});
