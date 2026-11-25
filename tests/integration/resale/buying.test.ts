import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	auditEvents,
	buyingLimits,
	buyJudgements,
	buyLeads,
	calls,
	outboundMessages,
	products,
	stockItems,
	stockMovements,
	stockPurchases,
	tasks,
} from "../../../src/db/schema.js";
import { recordCallerRequest } from "../../../src/services/caller_requests.js";
import {
	activateLimits,
	addBuyLead,
	declineBuyLead,
	draftLimits,
	judgeBuyLead,
	listBuyLeads,
	recordPurchase,
	updateBuyLead,
} from "../../../src/services/resale/buying.js";
import { confirmItem } from "../../../src/services/resale/stock.js";
import { CHAIR, createResaleWorld, must, type ResaleWorld } from "./support.js";

let w: ResaleWorld;
beforeEach(async () => {
	w = await createResaleWorld();
});
afterEach(() => w.close());

const RULES = {
	currency: "CAD",
	categories: {
		furniture: {
			maximum_unit_minor: 5000,
			opening_bps: 6000,
			maximum_quantity: 4,
		},
	},
};
const OFFER = {
	description: "Two oak chairs from a house clearance",
	category: "furniture",
	quantity: 2,
	asking_unit_minor: 4000,
	currency: null,
	contact_id: null,
};
async function insertCall(provider_call_id: string): Promise<string> {
	const [row] = await w.deps.db
		.insert(calls)
		.values({
			direction: "inbound",
			provider: "test",
			providerCallId: provider_call_id,
			startedAt: w.deps.clock.now(),
		})
		.returning();
	return row?.id ?? "";
}
const none = {
	description: null,
	category: null,
	quantity: null,
	asking_unit_minor: null,
	currency: null,
};

test("goods a caller offers become one lead; their words stay in the task", async () => {
	const call_id = await insertCall("a");
	for (const summary of ["Selling two oak chairs", "and a lamp"])
		await recordCallerRequest(w.deps, {
			call_id,
			kind: "goods_offered",
			urgency: "normal",
			reference: "none",
			summary,
		});
	const [task] = await w.deps.db.select().from(tasks);
	expect(task?.title).toBe("Goods offered to the business");
	expect(await w.deps.db.select().from(buyLeads)).toMatchObject([
		{
			source: "call",
			callId: call_id,
			taskId: task?.id,
			description: null,
			askingUnitMinor: null,
			status: "open",
		},
	]);
	expect((await listBuyLeads(w.deps))[0]?.caller_words).toContain(
		"Selling two oak chairs",
	);
	const other = await insertCall("b");
	await recordCallerRequest(w.deps, {
		call_id: other,
		kind: "other_message",
		urgency: "normal",
		reference: "none",
		summary: "Hello",
	});
	expect(await w.deps.db.select().from(buyLeads)).toHaveLength(1);
});

describe("limits", () => {
	test("none active: nothing is judged; a draft does not count until the owner says so", async () => {
		const { buy_lead_id } = must(await addBuyLead(w.deps, OFFER));
		expect(must(await judgeBuyLead(w.deps, { buy_lead_id }))).toMatchObject({
			judgement: { decision: "not_judged", reason: "no_active_limits" },
			counter_draft: null,
		});
		const { version } = must(await draftLimits(w.deps, RULES));
		expect(
			must(await judgeBuyLead(w.deps, { buy_lead_id })).judgement.decision,
		).toBe("not_judged");
		must(await activateLimits(w.deps, version));
		const { judgement, counter_draft } = must(
			await judgeBuyLead(w.deps, { buy_lead_id }),
		);
		expect(judgement).toMatchObject({
			decision: "counter",
			counter_unit_minor: 3000,
			version: 1,
		});
		expect(counter_draft).toContain("$30.00 CAD each");
		expect(counter_draft).not.toMatch(/50\.00|maximum|limit/i);
		expect(await w.deps.db.select().from(outboundMessages)).toEqual([]);
		expect(
			(await w.deps.db.select().from(buyJudgements))
				.map((j) => j.limitsVersion)
				.sort(),
		).toEqual([1, null, null]);
		must(await activateLimits(w.deps, null));
		expect(must(await judgeBuyLead(w.deps, { buy_lead_id }))).toMatchObject({
			judgement: { decision: "not_judged" },
			counter_draft: null,
		});
	});

	test("one active version; an old one does not come back; bad rules and another currency are refused", async () => {
		must(await draftLimits(w.deps, RULES));
		must(await draftLimits(w.deps, RULES));
		must(await activateLimits(w.deps, 1));
		must(await activateLimits(w.deps, 2));
		expect(
			(await w.deps.db.select().from(buyingLimits))
				.map((l) => [l.version, l.status])
				.sort(),
		).toEqual([
			[1, "retired"],
			[2, "active"],
		]);
		expect(await activateLimits(w.deps, 1)).toMatchObject({
			error: { code: "not_a_draft" },
		});
		expect(await activateLimits(w.deps, 9)).toMatchObject({
			error: { code: "not_found" },
		});
		expect(await draftLimits(w.deps, {})).toMatchObject({
			error: { code: "invalid_limits" },
		});
		expect(
			await draftLimits(w.deps, { ...RULES, currency: "USD" }),
		).toMatchObject({ error: { code: "other_currency" } });
	});
});

describe("a purchase", () => {
	test("puts units on hand at their cost; they reach the catalogue only with the owner's confirmation", async () => {
		must(await draftLimits(w.deps, RULES));
		must(await activateLimits(w.deps, 1));
		const { buy_lead_id } = must(await addBuyLead(w.deps, OFFER));
		const { item_id, over_limit } = must(
			await recordPurchase(w.deps, {
				buy_lead_id,
				owner_words: null,
				quantity: 2,
				unit_cost_minor: 5500,
				currency: null,
				provenance: "House clearance",
			}),
		);
		expect(over_limit).toBe(true);
		expect(await w.deps.db.select().from(products)).toEqual([]);
		expect(await w.deps.db.select().from(stockItems)).toMatchObject([
			{
				id: item_id,
				state: "proposed",
				quantityOnHand: 2,
				unitCostMinor: 5500,
				currency: "CAD",
			},
		]);
		expect(await w.deps.db.select().from(stockMovements)).toMatchObject([
			{ kind: "purchase", onHandDelta: 2 },
		]);
		expect(await w.deps.db.select().from(stockPurchases)).toMatchObject([
			{
				buyLeadId: buy_lead_id,
				overLimit: true,
				limitsVersion: 1,
				recordedBy: "owner",
			},
		]);
		expect((await w.deps.db.select().from(buyLeads))[0]?.status).toBe("bought");
		expect(
			await recordPurchase(w.deps, {
				buy_lead_id,
				owner_words: null,
				quantity: 1,
				unit_cost_minor: 1,
				currency: null,
				provenance: null,
			}),
		).toMatchObject({ error: { code: "closed" } });
		must(
			await confirmItem(w.deps, {
				item_id,
				...CHAIR,
				quantity: null,
				unit_cost_minor: null,
				provenance: null,
			}),
		);
		expect(await w.deps.db.select().from(products)).toMatchObject([
			{ quantityOnHand: 2, isActive: true },
		]);
		expect(await w.deps.db.select().from(stockItems)).toMatchObject([
			{ unitCostMinor: 5500, provenance: "House clearance" },
		]);
		expect(
			JSON.stringify(await w.deps.db.select().from(auditEvents)),
		).not.toMatch(/oak chairs|clearance/);
	});

	test("needs words, a count, an amount and a lead that is there", async () => {
		const good = {
			buy_lead_id: null,
			owner_words: "a lamp",
			quantity: 1,
			unit_cost_minor: 100,
			currency: null,
			provenance: null,
		};
		expect(
			await recordPurchase(w.deps, { ...good, owner_words: " " }),
		).toMatchObject({ error: { code: "no_text" } });
		expect(
			await recordPurchase(w.deps, { ...good, quantity: 0 }),
		).toMatchObject({ error: { code: "bad_quantity" } });
		expect(
			await recordPurchase(w.deps, { ...good, unit_cost_minor: -1 }),
		).toMatchObject({ error: { code: "bad_amount" } });
		expect(
			await recordPurchase(w.deps, { ...good, buy_lead_id: "x" }),
		).toMatchObject({ error: { code: "not_found" } });
		expect(must(await recordPurchase(w.deps, good)).over_limit).toBeNull();
	});
});

test("the owner fills in what he learned; a declined lead is closed", async () => {
	const { buy_lead_id } = must(
		await addBuyLead(w.deps, {
			...OFFER,
			category: null,
			quantity: null,
			asking_unit_minor: null,
		}),
	);
	must(
		await updateBuyLead(w.deps, {
			...none,
			buy_lead_id,
			category: "furniture",
			asking_unit_minor: 2000,
		}),
	);
	must(await updateBuyLead(w.deps, { ...none, buy_lead_id, quantity: 1 }));
	expect((await w.deps.db.select().from(buyLeads))[0]).toMatchObject({
		category: "furniture",
		askingUnitMinor: 2000,
		currency: "CAD",
		quantity: 1,
		description: OFFER.description,
	});
	must(await declineBuyLead(w.deps, { buy_lead_id }));
	expect(await judgeBuyLead(w.deps, { buy_lead_id })).toMatchObject({
		error: { code: "closed" },
	});
	expect(await updateBuyLead(w.deps, { ...none, buy_lead_id })).toMatchObject({
		error: { code: "closed" },
	});
	expect(await addBuyLead(w.deps, { ...OFFER, description: "" })).toMatchObject(
		{ error: { code: "no_text" } },
	);
});
