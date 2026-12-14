import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import {
	auditEvents,
	estimateAnswers,
	estimates,
} from "../../../../src/db/schema.js";
import { buildSiteApp } from "../../../../src/http/site/app.js";
import {
	sendEstimate,
	stepEstimate,
} from "../../../../src/services/office/estimates.js";
import {
	type BuilderLine,
	createQuote,
	reviseQuote,
} from "../../../../src/services/office/quote_builder.js";
import { createEstimateLinks } from "../../../../src/services/quotes/links.js";
import { MemoryPhotos } from "../../../support/memory_photos.js";
import { must } from "../../follow_ups/support.js";
import { customer, stockPriceBook } from "../../office/support.js";
import {
	closeLater,
	freshDeps,
	HOST,
	SITE_CONFIG,
	Visitor,
} from "./site_support.js";

const SECRET = "a-test-only-link-key-of-forty-characters!";
const CONFIG = {
	...SITE_CONFIG,
	locale: {
		timezone: "America/Toronto",
		default_country: "CA",
		currency: "CAD",
	},
};

const deck: BuilderLine = {
	item_code: "DECK",
	description: "",
	quantity: "10",
	unit: "",
	unit_price_minor: null,
	markup_bps: 1500,
	tax_class: "standard",
};
const labour: BuilderLine = {
	item_code: null,
	description: "Labour",
	quantity: "8",
	unit: "hour",
	unit_price_minor: 8500,
	markup_bps: 0,
	tax_class: "standard",
};

async function world(
	state: "sent" | "draft" = "sent",
	until = new Date("2030-02-01T00:00:00Z"),
) {
	const base = await freshDeps(CONFIG);
	const services = {
		...base,
		estimate_links: createEstimateLinks(base.config, SECRET),
	};
	const app = buildSiteApp({
		services,
		host: HOST,
		photos: new MemoryPhotos(),
		lexicon: { phrases: ["gas leak"], exclusions: [] },
	});
	closeLater(app);
	const who = await customer(services);
	await stockPriceBook(services);
	const made = await must(
		createQuote(services, {
			contact_id: who.contact_id,
			lead_id: who.lead_id,
			job_id: null,
			product_request_id: null,
			title: "Cedar deck",
			notes: "Gate on the north side.",
			terms: "Half before we start.",
			valid_until: "2030-03-31",
			lines: [deck, labour],
		}),
	);
	const seen = {
		estimate_id: made.estimate_id,
		version: made.version,
		total_minor: made.total_minor,
	};
	if (state === "sent") {
		await must(stepEstimate(services, { ...seen, to: "approved" }));
		await must(sendEstimate(services, { ...seen, channel: "in_person" }));
	}
	const link = services.estimate_links?.linkFor(made.estimate_id, 1, until);
	const path = (link ?? "").replace(/^https?:\/\/[^/]+/, "");
	return { app, services, made, path, seen };
}

const accept = async (v: Visitor, path: string, over = {}) => {
	await v.get(path);
	return v.post(
		`${path}/accept`,
		v.fields({ signer_name: "Pat Example", agree: "yes", ...over }),
	);
};

describe("the customer's estimate link (F-05, D-166)", () => {
	test("shows only that version: lines, totals, notes and terms; nothing of the owner's", async () => {
		const { app, path } = await world();
		const v = new Visitor(app);
		await v.get(path);
		expect(v.status).toBe(200);
		expect(v.body).toContain("Estimate");
		expect(v.body).toContain("Cedar deck");
		expect(v.body).toContain("Cedar decking");
		expect(v.body).toContain("Half before we start.");
		expect(v.body).toContain("Gate on the north side.");
		// 10 x 12.50 x 1.15 + 8 x 85 = 823.75
		expect(v.body).toContain("$823.75");
		expect(v.body).toContain("$143.75");
		// A marked-up line shows no unit price; the markup and the cost stay inside.
		expect(v.body).not.toContain("$12.50");
		expect(v.body).not.toContain("15%");
		expect(v.body).not.toContain("4.10");
		expect(v.body).not.toContain("entered by the owner");
		// No customer details on a public page.
		expect(v.body).not.toContain("pat@example.test");
		expect(v.body).not.toContain("5550123");
		expect(v.headers["cache-control"]).toBe("no-store");
		expect(v.body).toContain('name="robots" content="noindex');
	});

	test("accepting records the typed name, the time, the version hash and a hash of the address", async () => {
		const { app, services, path, made } = await world();
		const v = new Visitor(app, "198.51.100.23");
		await accept(v, path);
		expect(v.status).toBe(200);
		expect(v.body).toContain("Accepted by Pat Example");
		const [row] = await services.db.select().from(estimateAnswers);
		expect(row).toMatchObject({
			estimateId: made.estimate_id,
			version: 1,
			kind: "accepted",
			signerName: "Pat Example",
			answeredAt: services.clock.now(),
		});
		expect(row?.versionHash).toMatch(/^[0-9a-f]{64}$/);
		expect(row?.addressHash).toBe(
			services.estimate_links?.hashAddress("198.51.100.23"),
		);
		// The site never changes the estimate itself: the owner's side applies it.
		const [estimate] = await services.db
			.select()
			.from(estimates)
			.where(eq(estimates.id, made.estimate_id));
		expect(estimate?.state).toBe("sent");
		const audit = await services.db.select().from(auditEvents);
		expect(audit.map((a) => a.action)).toContain("estimate_accepted_on_link");
		expect(JSON.stringify(audit)).not.toContain("198.51.100.23");
		// Opened again: accepted, and a second press records nothing new.
		await v.get(path);
		expect(v.body).toContain("Accepted by Pat Example");
		expect(v.body).not.toContain('action="/e/');
		expect(await services.db.select().from(estimateAnswers)).toHaveLength(1);
	});

	test("no tick, or no name: refused with the field named, nothing recorded", async () => {
		const { app, services, path } = await world();
		const v = new Visitor(app);
		await accept(v, path, { agree: "" });
		expect(v.status).toBe(422);
		expect(v.body).toContain("Tick the box");
		await accept(v, path, { signer_name: "4111 1111" });
		expect(v.status).toBe(422);
		expect(v.body).toContain("full name");
		expect(await services.db.select().from(estimateAnswers)).toEqual([]);
	});

	test("an altered link, a link past its time, and a booking-style token are refused", async () => {
		const { app, services, path } = await world();
		const v = new Visitor(app);
		const last = path.at(-1) === "a" ? "b" : "a";
		await v.get(`${path.slice(0, -1)}${last}`);
		expect(v.status).toBe(410);
		await v.get("/e/not-a-token");
		expect(v.status).toBe(410);
		await v.post(`${path.slice(0, -1)}${last}/accept`, {
			signer_name: "Pat Example",
			agree: "yes",
		});
		expect(v.status).toBe(410);
		services.clock.set(new Date("2030-02-02T00:00:00Z"));
		await v.get(path);
		expect(v.status).toBe(410);
		expect(v.body).toContain("This link has ended");
		expect(await services.db.select().from(estimateAnswers)).toEqual([]);
	});

	test("a changed estimate: the old link says so, and an acceptance of the old page is refused", async () => {
		const { app, services, path, made } = await world();
		const v = new Visitor(app);
		await v.get(path);
		const stalePage = v.fields({ signer_name: "Pat Example", agree: "yes" });
		await must(
			reviseQuote(services, {
				estimate_id: made.estimate_id,
				version: 1,
				title: "Cedar deck",
				notes: "",
				terms: "",
				valid_until: "",
				lines: [{ ...labour, quantity: "20" }],
				reopen: true,
			}),
		);
		await v.post(`${path}/accept`, stalePage);
		expect(v.status).toBe(409);
		expect(v.body).toContain("This estimate has changed");
		await v.get(path);
		expect(v.status).toBe(409);
		expect(await services.db.select().from(estimateAnswers)).toEqual([]);
	});

	test("a page whose hash is not the version's is refused (what was shown is what is accepted)", async () => {
		const { app, services, path } = await world();
		const v = new Visitor(app);
		await accept(v, path, { shown: "0".repeat(64) });
		expect(v.status).toBe(409);
		expect(v.body).toContain("read it again");
		expect(await services.db.select().from(estimateAnswers)).toEqual([]);
	});

	test("an estimate not out with the customer cannot be accepted", async () => {
		const drafted = await world("draft");
		const v = new Visitor(drafted.app);
		await v.get(drafted.path);
		expect(v.body).toContain("no longer open");
		expect(v.body).not.toContain('action="/e/');
	});

	test("an estimate past its last day cannot be accepted, whatever the link says", async () => {
		// A link made to outlast the estimate (as a test can): the estimate's own last day still rules.
		const sent = await world("sent", new Date("2030-06-01T00:00:00Z"));
		sent.services.clock.set(new Date("2030-04-02T12:00:00Z"));
		const w = new Visitor(sent.app);
		await w.get(sent.path);
		// The server works out the link's end from the estimate itself, not from the token alone.
		expect(w.status).toBe(410);
		expect(w.body).toContain("This link has ended");
		expect(w.body).not.toContain('action="/e/');
		await w.post(`${sent.path}/accept`, {
			signer_name: "Pat Example",
			agree: "yes",
		});
		expect(await sent.services.db.select().from(estimateAnswers)).toEqual([]);
	});

	test("a question is kept, without card numbers, and the estimate stays open", async () => {
		const { app, services, path } = await world();
		const v = new Visitor(app);
		await v.get(path);
		await v.post(
			`${path}/question`,
			v.fields({ question: "Can you start in May? Card 4111 1111 1111 1111" }),
		);
		expect(v.status).toBe(200);
		expect(v.body).toContain("We have your question");
		const [row] = await services.db.select().from(estimateAnswers);
		expect(row?.kind).toBe("question");
		expect(row?.question).toContain("Can you start in May?");
		expect(row?.question).not.toContain("4111 1111 1111 1111");
		await v.get(path);
		expect(v.body).toContain('action="/e/');
	});

	test("a form from another site is refused at the door", async () => {
		const { app, path } = await world();
		const res = await app.inject({
			method: "POST",
			url: `${path}/accept`,
			headers: {
				host: HOST,
				origin: "https://elsewhere.example",
				"content-type": "application/x-www-form-urlencoded",
			},
			payload: "signer_name=Pat+Example&agree=yes",
		});
		expect(res.statusCode).toBe(403);
	});

	test("robots are kept off the links", async () => {
		const { app } = await world();
		const v = new Visitor(app);
		await v.get("/robots.txt");
		expect(v.body).toMatch(/Disallow: \/(e\/)?/);
	});
});
