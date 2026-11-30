import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	payments,
	stockItems,
	stockPurchases,
	stockReturns,
	stockSales,
} from "../../../src/db/schema.js";
import { gatedCall } from "../../../src/owner/approvals.js";
import {
	draftEstimate,
	openJobFromEstimate,
	sendEstimate,
	stepEstimate,
} from "../../../src/services/office/estimates.js";
import { draftInvoiceFromLines } from "../../../src/services/office/invoice_drafts.js";
import {
	getInvoice,
	issueInvoice,
} from "../../../src/services/office/invoices.js";
import { OWNER_PAGE } from "../../../src/services/office/owner_words.js";
import { decideOwnerApproval } from "../../../src/services/owner/agent_approval_decision.js";
import {
	getApproval,
	proposeApproval,
} from "../../../src/services/owner/agent_approvals.js";
import { createRun } from "../../../src/services/owner/agent_runs.js";
import { createTask } from "../../../src/services/owner/agent_tasks.js";
import { createOwnerRegistry } from "../../../src/tools/owner/index.js";
import type {
	OwnerToolContext,
	OwnerToolResult,
} from "../../../src/tools/owner/types.js";
import { must } from "../follow_ups/support.js";
import { customer, ownerLine, TAXED } from "../office/support.js";
import {
	createResaleWorld,
	type ResaleWorld,
	stocked,
} from "../resale/support.js";
import { createTestDeps, type TestDeps } from "../services/support.js";

/**
 * P6b2: the owner's money tools repeat safely (idempotency audit 2026-11-30, section 4 rows 1
 * and 2; layers L4 and L5). For payment_record, sale_record, purchase_record (no lead) and
 * return_record:
 *  (a) the same approved call replayed after a crash between its effect and its result has one
 *      effect: the registry refuses a used approval (L4), and a resumed run's gatedCall answers
 *      interrupted_may_have_run without running it (L5). Guards: these pass today.
 *  (b) the same arguments again in the SAME owner run, a short while later (a model repeating
 *      itself, each with its own yes), have no second effect: refused, or the first result
 *      again. RED today: every one records twice.
 *  (c) the same arguments in a NEW owner request, with its own yes, ARE recorded: the owner may
 *      really take two equal payments. Never blocked. A different argument in the same run is
 *      recorded too. Guards: these pass today.
 *
 * Dedupe key, from what exists (no migration): owner_agent_approvals already holds run_id,
 * action and payload_text (the canonical arguments the owner approved) and executed_at. A gated
 * call in a run whose (run_id, action, payload_text) already has an executed approval within
 * the window is the same act again. Refusing it before the owner is asked is better (no second
 * question); these tests accept a refusal at any step, or the first result returned again.
 * Money stays integer minor units throughout.
 */

const registry = createOwnerRegistry();
/** "A short while later": the model's repeat comes 30 seconds after the first act. */
const REPEAT_AFTER_MS = 30_000;

interface OwnerRun {
	readonly task_id: string;
	readonly run_id: string;
	readonly ctx: OwnerToolContext;
}

/** One owner request: its task, its run, and the context its tools get. */
async function ownerRequest(
	deps: TestDeps,
	request: string,
	extra: Partial<OwnerToolContext> = {},
): Promise<OwnerRun> {
	const task_id = await createTask(deps, {
		request,
		source: "terminal",
		runner_id: "r1",
	});
	const { run } = await createRun(deps, {
		task_id,
		title: "The assistant",
		brief: "b",
		messages: [],
	});
	return {
		task_id,
		run_id: run.id,
		ctx: {
			deps,
			task_id,
			run_id: run.id,
			call_key: "0",
			signal: new AbortController().signal,
			control: {
				dispatch: async () => ({ status: "ok" }),
				ask: async () => ({ status: "ok" }),
				grantableTools: () => registry.names(),
			},
			...extra,
		},
	};
}

interface Done {
	readonly result: OwnerToolResult;
	/** The registry runs the same bound call with the same (now used) approval again. */
	replay(): Promise<OwnerToolResult>;
	/** A restarted run reaches the same call again: the agent's gated path (L5). */
	resume(): Promise<OwnerToolResult>;
}

let keys = 0;
const refused = (code: string): OwnerToolResult => ({
	status: "refused",
	code,
});

/**
 * The owner's yes to the exact bytes, then the act, as the agent does it. A refusal at any step
 * (prepare, bind, propose, decide, execute) comes back as a result, never a throw.
 */
async function approvedCall(
	deps: TestDeps,
	r: OwnerRun,
	name: string,
	args: unknown,
): Promise<Done> {
	const none = async () => refused("not_run");
	const p = registry.prepare(registry.names(), name, args);
	if (!p.ok) return { result: p.result, replay: none, resume: none };
	expect(p.call.gate, name).toBe("approve");
	const here = { ...r.ctx, call_key: `t${++keys}.0` };
	const bound = await registry.bind(here, p.call);
	if (!bound.ok) return { result: bound.result, replay: none, resume: none };
	const proposed = await proposeApproval(deps, {
		task_id: r.task_id,
		run_id: r.run_id,
		tool_call_id: here.call_key,
		action: p.call.name,
		payload_text: bound.call.payload_text,
		summary: bound.call.summary,
	});
	if (!proposed.ok)
		return {
			result: refused(proposed.error.code),
			replay: none,
			resume: none,
		};
	const approval = await getApproval(deps, proposed.value.approval_id);
	if (approval === undefined) throw new Error("no approval");
	const decided = await decideOwnerApproval(deps, {
		approval_id: approval.id,
		shown_sha256: approval.payload_sha256,
		answer: "approve",
		via: "inspection_ui",
	});
	if (!decided.ok)
		return { result: refused("not_decided"), replay: none, resume: none };
	const result = await registry.execute(here, bound.call, approval.id);
	return {
		result,
		replay: () => registry.execute(here, bound.call, approval.id),
		resume: async () =>
			(
				await gatedCall(
					{ deps, task_id: r.task_id, registry } as never,
					{ id: r.run_id } as never,
					here,
					p.call,
				)
			).result,
	};
}

/** No second effect: refused (any non-ok status), or the first result handed back again. */
function noSecondEffectResult(
	first: OwnerToolResult,
	second: OwnerToolResult,
): void {
	if (second.status === "ok") expect(second.data).toEqual(first.data);
	else expect(["refused", "error"]).toContain(second.status);
}

// ---------------------------------------------------------------------------------------------
// payment_record

describe("payment_record", () => {
	let deps: TestDeps;
	let invoice: { invoice_id: string; number: number };
	const WORDS = "Pat paid 50 dollars cash";
	const REQUEST = `${WORDS} today`;
	const args = () => ({
		invoice_id: invoice.invoice_id,
		number: invoice.number,
		amount: "50",
		method: "cash",
		received_on: "2030-01-07",
		owner_words: WORDS,
	});
	const paid = async () =>
		deps.db
			.select()
			.from(payments)
			.where(eq(payments.invoiceId, invoice.invoice_id));

	beforeEach(async () => {
		deps = await createTestDeps(TAXED);
		const who = await customer(deps);
		const estimate = await must(
			draftEstimate(
				deps,
				{
					...who,
					product_request_id: "",
					title: "Deck",
					notes: "",
					valid_until: "",
					lines: [ownerLine({ quantity: "1", amount: "1000" })],
				},
				OWNER_PAGE,
			),
		);
		const seen = {
			estimate_id: estimate.estimate_id,
			version: 1,
			total_minor: estimate.total_minor,
		};
		await must(stepEstimate(deps, { ...seen, to: "approved" }));
		await must(sendEstimate(deps, { ...seen, channel: "paper" }));
		await must(stepEstimate(deps, { ...seen, to: "accepted" }));
		const { job_id } = await must(
			openJobFromEstimate(deps, { estimate_id: estimate.estimate_id }),
		);
		// 100.00 plus 13% tax: 113.00 owed, room for two payments of 50.00.
		const made = await must(
			draftInvoiceFromLines(
				deps,
				{
					contact_id: who.contact_id,
					job_id,
					kind: "other",
					title: "Call-out",
					lines: [ownerLine({ quantity: "1", amount: "100" })],
				},
				OWNER_PAGE,
			),
		);
		await must(
			issueInvoice(deps, {
				invoice_id: made.invoice_id,
				total_minor: made.total_minor,
				due_on: "2030-01-20",
				channel: "paper",
			}),
		);
		const view = await getInvoice(deps, made.invoice_id);
		invoice = { invoice_id: made.invoice_id, number: view?.number ?? 0 };
	});
	afterEach(() => deps.close());

	test("(a) replayed after a crash between the payment and its result: one payment", async () => {
		const r = await ownerRequest(deps, REQUEST);
		const first = await approvedCall(deps, r, "payment_record", args());
		expect(first.result).toMatchObject({ status: "ok" });
		expect(await first.replay()).toMatchObject({ status: "refused" });
		expect(await first.resume()).toMatchObject({
			code: "interrupted_may_have_run",
		});
		expect(await paid()).toHaveLength(1);
	});

	test("(b) the same payment again in the same run, 30 seconds later: no second payment (RED)", async () => {
		const r = await ownerRequest(deps, REQUEST);
		const first = await approvedCall(deps, r, "payment_record", args());
		expect(first.result).toMatchObject({ status: "ok" });
		deps.clock.advance(REPEAT_AFTER_MS);
		const again = await approvedCall(deps, r, "payment_record", args());
		noSecondEffectResult(first.result, again.result);
		const rows = await paid();
		expect(rows).toHaveLength(1);
		expect(rows[0]?.amountMinor).toBe(5000);
		expect((await getInvoice(deps, invoice.invoice_id))?.paid_minor).toBe(5000);
	});

	test("(c) the same payment in a new owner request, with its own yes, is recorded: two payments of 5000", async () => {
		const one = await ownerRequest(deps, REQUEST);
		const two = await ownerRequest(deps, REQUEST);
		expect(
			(await approvedCall(deps, one, "payment_record", args())).result,
		).toMatchObject({ status: "ok" });
		deps.clock.advance(REPEAT_AFTER_MS);
		expect(
			(await approvedCall(deps, two, "payment_record", args())).result,
		).toMatchObject({ status: "ok" });
		expect((await paid()).map((p) => p.amountMinor)).toEqual([5000, 5000]);
		expect((await getInvoice(deps, invoice.invoice_id))?.paid_minor).toBe(
			10_000,
		);
	});

	test("(c) a different payment in the same run is recorded", async () => {
		const r = await ownerRequest(deps, REQUEST);
		await approvedCall(deps, r, "payment_record", args());
		deps.clock.advance(REPEAT_AFTER_MS);
		expect(
			(
				await approvedCall(deps, r, "payment_record", {
					...args(),
					received_on: "2030-01-06",
				})
			).result,
		).toMatchObject({ status: "ok" });
		expect(await paid()).toHaveLength(2);
	});
});

// ---------------------------------------------------------------------------------------------
// The resale desk: sale_record, purchase_record (no lead), return_record

describe("the resale desk", () => {
	let w: ResaleWorld;
	let item_id: string;
	const REQUEST = "I sold an oak chair for 120 dollars cash and bought a lamp";
	const request = (deps: TestDeps) =>
		ownerRequest(deps, REQUEST, { resale: { photos: w.deps.photos as never } });
	const sale = (over: Record<string, unknown> = {}) => ({
		item_id,
		product_request_id: "",
		contact_id: "",
		quantity: 1,
		unit_price_minor: 12_000,
		currency: "CAD",
		payment_method: "cash",
		sold_at: "",
		receipt: false,
		...over,
	});
	const purchase = (over: Record<string, unknown> = {}) => ({
		buy_lead_id: "",
		owner_words: "a lamp",
		quantity: 1,
		unit_cost_minor: 2_500,
		currency: "CAD",
		provenance: "",
		...over,
	});
	const onHand = async () =>
		(
			await w.deps.db
				.select({ q: stockItems.quantityOnHand })
				.from(stockItems)
				.where(eq(stockItems.id, item_id))
		)[0]?.q;
	const count = async (
		table: typeof stockSales | typeof stockPurchases | typeof stockReturns,
	) => (await w.deps.db.select().from(table)).length;

	beforeEach(async () => {
		w = await createResaleWorld();
		// Three on hand, so a second sale is never refused for want of stock.
		item_id = (await stocked(w, { quantity: 3 })).item_id;
	});
	afterEach(() => w.close());

	/** A sale of all three, made in its own earlier request, for the return tests. */
	async function soldThree(): Promise<string> {
		const setup = await request(w.deps);
		const done = await approvedCall(
			w.deps,
			setup,
			"sale_record",
			sale({ quantity: 3 }),
		);
		expect(done.result).toMatchObject({ status: "ok" });
		return String(done.result.data?.sale_id);
	}
	const giveBack = (sale_id: string, over: Record<string, unknown> = {}) => ({
		sale_id,
		quantity: 1,
		refund_minor: 1_000,
		currency: "CAD",
		reason: "faulty",
		...over,
	});

	describe("sale_record", () => {
		test("(a) replayed after a crash: one sale, stock down once", async () => {
			const r = await request(w.deps);
			const first = await approvedCall(w.deps, r, "sale_record", sale());
			expect(first.result).toMatchObject({ status: "ok" });
			expect(await first.replay()).toMatchObject({ status: "refused" });
			expect(await first.resume()).toMatchObject({
				code: "interrupted_may_have_run",
			});
			expect(await count(stockSales)).toBe(1);
			expect(await onHand()).toBe(2);
		});

		test("(b) the same sale again in the same run, 30 seconds later: no second sale (RED)", async () => {
			const r = await request(w.deps);
			const first = await approvedCall(w.deps, r, "sale_record", sale());
			expect(first.result).toMatchObject({ status: "ok" });
			w.deps.clock.advance(REPEAT_AFTER_MS);
			const again = await approvedCall(w.deps, r, "sale_record", sale());
			noSecondEffectResult(first.result, again.result);
			expect(await count(stockSales)).toBe(1);
			expect(await onHand()).toBe(2);
		});

		test("(c) the same sale in a new owner request is recorded; a different price in the same run too", async () => {
			const one = await request(w.deps);
			const two = await request(w.deps);
			expect(
				(await approvedCall(w.deps, one, "sale_record", sale())).result,
			).toMatchObject({ status: "ok" });
			w.deps.clock.advance(REPEAT_AFTER_MS);
			expect(
				(await approvedCall(w.deps, two, "sale_record", sale())).result,
			).toMatchObject({ status: "ok" });
			expect(
				(
					await approvedCall(
						w.deps,
						two,
						"sale_record",
						sale({ unit_price_minor: 11_000 }),
					)
				).result,
			).toMatchObject({ status: "ok" });
			expect(await count(stockSales)).toBe(3);
			expect(await onHand()).toBe(0);
		});
	});

	describe("purchase_record (no lead)", () => {
		test("(a) replayed after a crash: one purchase, one new item", async () => {
			const items = (await w.deps.db.select().from(stockItems)).length;
			const r = await request(w.deps);
			const first = await approvedCall(
				w.deps,
				r,
				"purchase_record",
				purchase(),
			);
			expect(first.result).toMatchObject({ status: "ok" });
			expect(await first.replay()).toMatchObject({ status: "refused" });
			expect(await first.resume()).toMatchObject({
				code: "interrupted_may_have_run",
			});
			expect(await count(stockPurchases)).toBe(1);
			expect((await w.deps.db.select().from(stockItems)).length).toBe(
				items + 1,
			);
		});

		test("(b) the same purchase again in the same run, 30 seconds later: no second purchase (RED)", async () => {
			const items = (await w.deps.db.select().from(stockItems)).length;
			const r = await request(w.deps);
			const first = await approvedCall(
				w.deps,
				r,
				"purchase_record",
				purchase(),
			);
			expect(first.result).toMatchObject({ status: "ok" });
			w.deps.clock.advance(REPEAT_AFTER_MS);
			const again = await approvedCall(
				w.deps,
				r,
				"purchase_record",
				purchase(),
			);
			noSecondEffectResult(first.result, again.result);
			expect(await count(stockPurchases)).toBe(1);
			expect((await w.deps.db.select().from(stockItems)).length).toBe(
				items + 1,
			);
		});

		test("(c) the same purchase in a new owner request is recorded; a different cost in the same run too", async () => {
			const one = await request(w.deps);
			const two = await request(w.deps);
			expect(
				(await approvedCall(w.deps, one, "purchase_record", purchase())).result,
			).toMatchObject({ status: "ok" });
			w.deps.clock.advance(REPEAT_AFTER_MS);
			expect(
				(await approvedCall(w.deps, two, "purchase_record", purchase())).result,
			).toMatchObject({ status: "ok" });
			expect(
				(
					await approvedCall(
						w.deps,
						two,
						"purchase_record",
						purchase({ unit_cost_minor: 2_600 }),
					)
				).result,
			).toMatchObject({ status: "ok" });
			expect(await count(stockPurchases)).toBe(3);
		});
	});

	describe("return_record", () => {
		test("(a) replayed after a crash: one return", async () => {
			const sale_id = await soldThree();
			const r = await request(w.deps);
			const first = await approvedCall(
				w.deps,
				r,
				"return_record",
				giveBack(sale_id),
			);
			expect(first.result).toMatchObject({ status: "ok" });
			expect(await first.replay()).toMatchObject({ status: "refused" });
			expect(await first.resume()).toMatchObject({
				code: "interrupted_may_have_run",
			});
			expect(await count(stockReturns)).toBe(1);
		});

		test("(b) the same return again in the same run, 30 seconds later: no second return (RED)", async () => {
			const sale_id = await soldThree();
			const r = await request(w.deps);
			const first = await approvedCall(
				w.deps,
				r,
				"return_record",
				giveBack(sale_id),
			);
			expect(first.result).toMatchObject({ status: "ok" });
			w.deps.clock.advance(REPEAT_AFTER_MS);
			const again = await approvedCall(
				w.deps,
				r,
				"return_record",
				giveBack(sale_id),
			);
			noSecondEffectResult(first.result, again.result);
			const rows = await w.deps.db.select().from(stockReturns);
			expect(rows).toHaveLength(1);
		});

		test("(c) the same return in a new owner request is recorded; a different refund in the same run too", async () => {
			const sale_id = await soldThree();
			const one = await request(w.deps);
			const two = await request(w.deps);
			expect(
				(await approvedCall(w.deps, one, "return_record", giveBack(sale_id)))
					.result,
			).toMatchObject({ status: "ok" });
			w.deps.clock.advance(REPEAT_AFTER_MS);
			expect(
				(await approvedCall(w.deps, two, "return_record", giveBack(sale_id)))
					.result,
			).toMatchObject({ status: "ok" });
			expect(
				(
					await approvedCall(
						w.deps,
						two,
						"return_record",
						giveBack(sale_id, { refund_minor: 900 }),
					)
				).result,
			).toMatchObject({ status: "ok" });
			expect(await count(stockReturns)).toBe(3);
		});
	});
});
