// r2-money-leads review finding (ruled a defect): a later over-limit offer must not hide a
// pending agreement. The proposed-agreement owner task keeps its title and body exactly; the
// over-limit offer is recorded in a SEPARATE owner task titled "Offer over the limit: <sku>"
// (product data only, no caller data in the title).
import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import {
	auditEvents,
	negotiationPolicies,
	products,
	tasks,
} from "../../../src/db/schema.js";
import { CallHarness } from "./harness.js";

const OVER_LIMIT = "21474836.48";
const AGREEMENT_TITLE = "Offer review: TILE-01";
const OVER_LIMIT_TITLE = "Offer over the limit: TILE-01";

let h: CallHarness;
afterEach(async () => {
	await h.deps.close();
});

async function open(): Promise<void> {
	h = await CallHarness.open();
	await h.deps.db.insert(products).values({
		sku: "TILE-01",
		name: "Slate Tile",
		category: "tile",
		listPriceCents: 10_000,
		currency: "CAD",
		quantityOnHand: 40,
	});
	await h.deps.db.insert(negotiationPolicies).values({
		version: 1,
		status: "active",
		approvedBy: "owner",
		approvedAt: h.deps.clock.now(),
		rules: {
			version: 1,
			currency: "CAD",
			category_rules: {
				tile: { minimum_price_cents: 8_100, max_discount_bps: 1_900 },
			},
			required_terms: { validity_days: 7 },
			approval: "owner_required",
		},
	});
}

async function offerReviewTasks() {
	return h.deps.db
		.select({ id: tasks.id, title: tasks.title, body: tasks.body })
		.from(tasks)
		.where(and(eq(tasks.callId, h.callId), eq(tasks.kind, "offer_review")));
}

// F-7 S-1 (D-145): `evaluate_offer` evaluates only a figure the caller said, so the caller
// says each offer first.
async function overLimit() {
	await h.callerSays(`I'll pay $${OVER_LIMIT} each.`);
	return h.tool("evaluate_offer", {
		sku: "TILE-01",
		quantity: 3,
		offered_unit_price: OVER_LIMIT,
	});
}

describe("a pending agreement is not hidden by a later over-limit offer", () => {
	test("the agreement's owner task keeps its title and body exactly", async () => {
		await open();
		await h.callerSays("I'll take three at $100 each.");
		const accepted = await h.tool("evaluate_offer", {
			sku: "TILE-01",
			quantity: 3,
			offered_unit_price: "100",
		});
		expect(accepted.code).toBe("proposed_agreement");
		const [before] = await offerReviewTasks();
		expect(before?.title).toBe(AGREEMENT_TITLE);
		expect(before?.body).toMatch(/proposed agreement within policy awaits/i);
		await overLimit();
		const after = await offerReviewTasks();
		expect(after.find((t) => t.id === before?.id)).toEqual(before);
	});

	test("the over-limit offer is recorded in a separate owner task with its own title", async () => {
		await open();
		await h.callerSays("I'll take three at $100 each.");
		await h.tool("evaluate_offer", {
			sku: "TILE-01",
			quantity: 3,
			offered_unit_price: "100",
		});
		await overLimit();
		const titles = (await offerReviewTasks()).map((t) => t.title).sort();
		expect(titles).toEqual([AGREEMENT_TITLE, OVER_LIMIT_TITLE].sort());
	});

	test("guard: two over-limit offers make one over-limit task (updated) and two audit rows", async () => {
		await open();
		await overLimit();
		await overLimit();
		expect(await offerReviewTasks()).toHaveLength(1);
		const audits = await h.deps.db
			.select({ id: auditEvents.id })
			.from(auditEvents)
			.where(
				and(
					eq(auditEvents.callId, h.callId),
					eq(auditEvents.action, "negotiation_offer_over_limit"),
				),
			);
		expect(audits).toHaveLength(2);
	});
});
