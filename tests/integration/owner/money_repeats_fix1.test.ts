import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	payments,
	stockItems,
	stockPurchases,
	stockReturns,
	stockSales,
} from "../../../src/db/schema.js";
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
	claimApproved,
	getApproval,
	listApprovals,
	proposeApproval,
} from "../../../src/services/owner/agent_approvals.js";
import { createRun } from "../../../src/services/owner/agent_runs.js";
import { createTask } from "../../../src/services/owner/agent_tasks.js";
import { createOwnerRegistry } from "../../../src/tools/owner/index.js";
import type { PreparedCall } from "../../../src/tools/owner/registry.js";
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
 * P6b2 fix round 1: the review of 2b4ca56 named five limits; these pin them. Fictional data,
 * money in integer minor units.
 *
 *  1. Scope is the owner request (the task), not the run. Every money tool runs in a specialist
 *     child run the orchestrator dispatches, so the same act again from a NEW child run in the
 *     SAME task, within the window, is refused before the owner is asked (no second approval
 *     row). Two child runs dispatched together in one task with the same act give one effect:
 *     the second is refused at any step (before the ask, or at execution after its yes); the
 *     tests interleave them as bind, bind, ask, ask, yes, yes, execute, execute. Pinned on
 *     purchase_record (no lead): payment_record and sale_record already refuse the second at
 *     execution today (code "changed": the balance or stock it read has moved). A new task with
 *     its own yes still records.
 *  2. Money is compared as an amount, not as text: payment_record.amount "50", "50.0" and
 *     "50.00" are the same act (5000 minor units).
 *  3. Only the fields that identify the act are compared. Ignored, pinned here: payment
 *     owner_words; sale sold_at ("" against the same instant, "Z" against "+00:00");
 *     purchase provenance; return reason.
 *  4. Wording, read from the refusal's data.message: an earlier act with no outcome (claimed,
 *     then a crash) MAY have been recorded and the owner is told to check first, never that it
 *     was recorded; an earlier act known ok was recorded, and a genuine second one is a new
 *     request.
 *  5. The window runs from the first act's execution, not from its question or from a later
 *     refused repeat: 14 minutes after it, refused; 16 minutes after it, asked normally.
 */

const registry = createOwnerRegistry();
/** "A short while later": the model's repeat comes 30 seconds after the first act. */
const REPEAT_AFTER_MS = 30_000;
const MINUTE_MS = 60_000;

interface OwnerRun {
	readonly task_id: string;
	readonly run_id: string;
	readonly ctx: OwnerToolContext;
}

const control = () => ({
	dispatch: async (): Promise<OwnerToolResult> => ({ status: "ok" }),
	ask: async (): Promise<OwnerToolResult> => ({ status: "ok" }),
	grantableTools: () => registry.names(),
});

/** One owner request: its task, its orchestrator run, and the context its tools get. */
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
			control: control(),
			...extra,
		},
	};
}

let dispatches = 0;
/**
 * A specialist child run the orchestrator dispatched in the same task, as runner.ts does it: a
 * fresh dispatch call each time, or `index` > 0 for a second specialist of the same dispatch.
 */
async function childRun(
	deps: TestDeps,
	parent: OwnerRun,
	at: { tool_call_id?: string; index?: number } = {},
): Promise<OwnerRun> {
	const { run } = await createRun(deps, {
		task_id: parent.task_id,
		title: "Bookkeeper",
		brief: "record what the owner said",
		messages: [],
		parent: {
			run_id: parent.run_id,
			tool_call_id: at.tool_call_id ?? `d${++dispatches}.0`,
			index: at.index ?? 0,
		},
	});
	return {
		task_id: parent.task_id,
		run_id: run.id,
		ctx: { ...parent.ctx, run_id: run.id },
	};
}

/** A new owner request, its tool run in a specialist child, as the runner does it. */
async function requestChild(
	deps: TestDeps,
	request: string,
	extra: Partial<OwnerToolContext> = {},
): Promise<OwnerRun> {
	return childRun(deps, await ownerRequest(deps, request, extra));
}

type Step = "prepare" | "bind" | "propose" | "decide" | "execute";

/** One gated call, taken a step at a time so two can be interleaved. */
interface Attempt {
	readonly deps: TestDeps;
	readonly r: OwnerRun;
	readonly name: string;
	readonly here: OwnerToolContext;
	step: Step;
	/** Set once the call has stopped: refused at `step`, or done. */
	result?: OwnerToolResult;
	call?: PreparedCall;
	bound?: PreparedCall;
	approval_id?: string;
	/** Whether proposing created a new question for the owner. */
	asked?: boolean;
}

let keys = 0;
const refused = (code: string): OwnerToolResult => ({
	status: "refused",
	code,
});

async function toBind(
	deps: TestDeps,
	r: OwnerRun,
	name: string,
	args: unknown,
): Promise<Attempt> {
	const here = { ...r.ctx, call_key: `t${++keys}.0` };
	const a: Attempt = { deps, r, name, here, step: "prepare" };
	const p = registry.prepare(registry.names(), name, args);
	if (!p.ok) {
		a.result = p.result;
		return a;
	}
	expect(p.call.gate, name).toBe("approve");
	a.call = p.call;
	a.step = "bind";
	const bound = await registry.bind(here, p.call);
	if (!bound.ok) {
		a.result = bound.result;
		return a;
	}
	a.bound = bound.call;
	return a;
}

async function toPropose(a: Attempt): Promise<Attempt> {
	if (a.result !== undefined || a.bound === undefined) return a;
	a.step = "propose";
	const proposed = await proposeApproval(a.deps, {
		task_id: a.r.task_id,
		run_id: a.r.run_id,
		tool_call_id: a.here.call_key,
		action: a.name,
		payload_text: a.bound.payload_text,
		summary: a.bound.summary,
	});
	if (!proposed.ok) {
		a.result = refused(proposed.error.code);
		return a;
	}
	a.approval_id = proposed.value.approval_id;
	a.asked = proposed.value.created;
	return a;
}

async function toDecide(a: Attempt): Promise<Attempt> {
	if (a.result !== undefined || a.approval_id === undefined) return a;
	a.step = "decide";
	const approval = await getApproval(a.deps, a.approval_id);
	if (approval === undefined) throw new Error("no approval");
	const decided = await decideOwnerApproval(a.deps, {
		approval_id: approval.id,
		shown_sha256: approval.payload_sha256,
		answer: "approve",
		via: "inspection_ui",
	});
	if (!decided.ok) a.result = refused("not_decided");
	return a;
}

async function toExecute(a: Attempt): Promise<Attempt> {
	if (a.result !== undefined || a.bound === undefined) return a;
	a.step = "execute";
	a.result = await registry.execute(a.here, a.bound, a.approval_id);
	return a;
}

/** The owner's yes to the exact bytes, then the act, as the agent does it. */
async function approvedCall(
	deps: TestDeps,
	r: OwnerRun,
	name: string,
	args: unknown,
): Promise<Attempt> {
	return toExecute(
		await toDecide(await toPropose(await toBind(deps, r, name, args))),
	);
}

const resultOf = (a: Attempt): OwnerToolResult => {
	if (a.result === undefined) throw new Error(`${a.name}: not finished`);
	return a.result;
};

const questions = async (deps: TestDeps, task_id: string) =>
	(await listApprovals(deps, task_id)).length;

/**
 * The same act again, refused before the owner is asked: no ok result, and no new approval row
 * (no second question) in its task.
 */
async function refusedBeforeAsked(
	deps: TestDeps,
	r: OwnerRun,
	name: string,
	args: unknown,
): Promise<OwnerToolResult> {
	const before = await questions(deps, r.task_id);
	const again = await approvedCall(deps, r, name, args);
	const result = resultOf(again);
	expect(result.status, `${name}: ${JSON.stringify(result)}`).not.toBe("ok");
	expect(["prepare", "bind", "propose"], JSON.stringify(result)).toContain(
		again.step,
	);
	expect(await questions(deps, r.task_id)).toBe(before);
	return result;
}

/**
 * Two specialists dispatched together in one task, each with the same act, interleaved at every
 * step. Returns both attempts, finished.
 */
async function together(
	deps: TestDeps,
	parent: OwnerRun,
	name: string,
	args: () => unknown,
): Promise<[Attempt, Attempt]> {
	const tool_call_id = `d${++dispatches}.0`;
	const one = await childRun(deps, parent, { tool_call_id, index: 0 });
	const two = await childRun(deps, parent, { tool_call_id, index: 1 });
	const a = await toBind(deps, one, name, args());
	const b = await toBind(deps, two, name, args());
	await toPropose(a);
	await toPropose(b);
	await toDecide(a);
	await toDecide(b);
	await toExecute(a);
	await toExecute(b);
	return [a, b];
}

/** Exactly one of the two had an effect: one ok, the other refused or in error. */
function oneOk([a, b]: [Attempt, Attempt]): void {
	const statuses = [resultOf(a).status, resultOf(b).status];
	expect(
		statuses.filter((s) => s === "ok"),
		JSON.stringify([a.result, b.result]),
	).toHaveLength(1);
	expect(statuses.filter((s) => s !== "ok")).toHaveLength(1);
}

const messageOf = (result: OwnerToolResult): string => {
	const message = result.data?.message;
	expect(typeof message, JSON.stringify(result)).toBe("string");
	return String(message);
};

// ---------------------------------------------------------------------------------------------
// payment_record

describe("payment_record", () => {
	let deps: TestDeps;
	let invoice: { invoice_id: string; number: number };
	const WORDS = "Pat paid 50 dollars cash";
	const REQUEST = `${WORDS} today`;
	const args = (over: Record<string, unknown> = {}) => ({
		invoice_id: invoice.invoice_id,
		number: invoice.number,
		amount: "50",
		method: "cash",
		received_on: "2030-01-07",
		owner_words: WORDS,
		...over,
	});
	const paid = async () =>
		(
			await deps.db
				.select()
				.from(payments)
				.where(eq(payments.invoiceId, invoice.invoice_id))
		).map((p) => p.amountMinor);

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

	test("1. the same payment from a second specialist run in the same request, 30 s later, is refused before the owner is asked; a new request with its own yes records", async () => {
		const parent = await ownerRequest(deps, REQUEST);
		const first = await approvedCall(
			deps,
			await childRun(deps, parent),
			"payment_record",
			args(),
		);
		expect(first.result).toMatchObject({ status: "ok" });
		deps.clock.advance(REPEAT_AFTER_MS);
		await refusedBeforeAsked(
			deps,
			await childRun(deps, parent),
			"payment_record",
			args(),
		);
		expect(await paid()).toEqual([5000]);
		deps.clock.advance(REPEAT_AFTER_MS);
		const fresh = await approvedCall(
			deps,
			await requestChild(deps, REQUEST),
			"payment_record",
			args(),
		);
		expect(fresh.result).toMatchObject({ status: "ok" });
		expect(await paid()).toEqual([5000, 5000]);
	});

	test('2. "50", then "50.00" and "50.0" in the same run: the same amount, refused before the owner is asked', async () => {
		const r = await requestChild(deps, REQUEST);
		const first = await approvedCall(deps, r, "payment_record", args());
		expect(first.result).toMatchObject({ status: "ok" });
		deps.clock.advance(REPEAT_AFTER_MS);
		await refusedBeforeAsked(
			deps,
			r,
			"payment_record",
			args({ amount: "50.00" }),
		);
		deps.clock.advance(REPEAT_AFTER_MS);
		await refusedBeforeAsked(
			deps,
			r,
			"payment_record",
			args({ amount: "50.0" }),
		);
		expect(await paid()).toEqual([5000]);
		// Ruling P6b2-R1: the step that recorded a 45 payment in this run is removed. recordPayment
		// only takes an amount the owner stated, and a request stating 50 and then 45 reads as a
		// correction, so the step could not pass for a reason outside this unit. A different
		// argument in the same run being recorded is already pinned by money_repeats.test.ts (c).
	});

	test("3. owner_words rephrased does not make the same payment new: refused before the owner is asked", async () => {
		const r = await requestChild(deps, REQUEST);
		const first = await approvedCall(deps, r, "payment_record", args());
		expect(first.result).toMatchObject({ status: "ok" });
		deps.clock.advance(REPEAT_AFTER_MS);
		await refusedBeforeAsked(
			deps,
			r,
			"payment_record",
			// Still the owner's own words (the whole request), worded otherwise.
			args({ owner_words: REQUEST }),
		);
		expect(await paid()).toEqual([5000]);
	});

	test("4. an earlier payment with no outcome (claimed, then a crash): the owner hears it MAY have been recorded and to check, never that it was recorded", async () => {
		const r = await requestChild(deps, REQUEST);
		// The yes is claimed, then the process dies: no effect and no outcome audit.
		const cut = await toDecide(
			await toPropose(await toBind(deps, r, "payment_record", args())),
		);
		expect(cut.result).toBeUndefined();
		expect(
			await claimApproved(deps, {
				approval_id: cut.approval_id ?? "",
				run_id: r.run_id,
				action: "payment_record",
				payload_text: cut.bound?.payload_text ?? "",
			}),
		).toEqual({ ok: true });
		deps.clock.advance(REPEAT_AFTER_MS);
		const said = messageOf(
			await refusedBeforeAsked(deps, r, "payment_record", args()),
		);
		expect(said).toMatch(/\b(may|might)\b/i);
		expect(said).toMatch(/\bcheck/i);
		expect(said).not.toMatch(/\balready recorded\b/i);
		expect(said).not.toMatch(/\bwas recorded\b/i);
		expect(await paid()).toEqual([]);
	});

	test("4. an earlier payment known ok: the owner hears it was recorded, and that a genuine second one is a new request", async () => {
		const r = await requestChild(deps, REQUEST);
		const first = await approvedCall(deps, r, "payment_record", args());
		expect(first.result).toMatchObject({ status: "ok" });
		deps.clock.advance(REPEAT_AFTER_MS);
		const said = messageOf(
			await refusedBeforeAsked(deps, r, "payment_record", args()),
		);
		expect(said).toMatch(/recorded/i);
		expect(said).toMatch(/\b(new|another|separate) request\b/i);
		expect(said).not.toMatch(/\b(may|might)\b/i);
		expect(await paid()).toEqual([5000]);
	});

	test("5. the window runs from the first payment's execution: 14 minutes after it, refused; 16 minutes after it, asked exactly and recorded", async () => {
		const parent = await ownerRequest(deps, REQUEST);
		// The first question waits 20 minutes for the owner's yes, then runs.
		const first = await toPropose(
			await toBind(
				deps,
				await childRun(deps, parent),
				"payment_record",
				args(),
			),
		);
		deps.clock.advance(20 * MINUTE_MS);
		await toExecute(await toDecide(first));
		expect(first.result).toMatchObject({ status: "ok" });
		deps.clock.advance(14 * MINUTE_MS);
		await refusedBeforeAsked(
			deps,
			await childRun(deps, parent),
			"payment_record",
			args(),
		);
		deps.clock.advance(2 * MINUTE_MS);
		const later = await toPropose(
			await toBind(
				deps,
				await childRun(deps, parent),
				"payment_record",
				args(),
			),
		);
		expect(later.result, JSON.stringify(later.result)).toBeUndefined();
		expect(later.asked).toBe(true);
		expect((await getApproval(deps, later.approval_id ?? ""))?.summary).toBe(
			`record a payment of 50 on invoice ${invoice.number}, cash, received 2030-01-07`,
		);
		await toExecute(await toDecide(later));
		expect(later.result).toMatchObject({ status: "ok" });
		expect(await paid()).toEqual([5000, 5000]);
	});
});

// ---------------------------------------------------------------------------------------------
// The resale desk: sale_record, purchase_record (no lead), return_record

describe("the resale desk", () => {
	let w: ResaleWorld;
	let item_id: string;
	const REQUEST = "I sold an oak chair for 120 dollars cash and bought a lamp";
	const extra = () => ({ resale: { photos: w.deps.photos as never } });
	const request = () => ownerRequest(w.deps, REQUEST, extra());
	const fresh = () => requestChild(w.deps, REQUEST, extra());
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
	const giveBack = (sale_id: string, over: Record<string, unknown> = {}) => ({
		sale_id,
		quantity: 1,
		refund_minor: 1_000,
		currency: "CAD",
		reason: "faulty",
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
		const done = await approvedCall(
			w.deps,
			await fresh(),
			"sale_record",
			sale({ quantity: 3 }),
		);
		expect(done.result).toMatchObject({ status: "ok" });
		return String(done.result?.data?.sale_id);
	}

	describe("sale_record", () => {
		test("1. the same sale from a second specialist run in the same request is refused before the owner is asked; a new request records", async () => {
			const parent = await request();
			const first = await approvedCall(
				w.deps,
				await childRun(w.deps, parent),
				"sale_record",
				sale(),
			);
			expect(first.result).toMatchObject({ status: "ok" });
			w.deps.clock.advance(REPEAT_AFTER_MS);
			await refusedBeforeAsked(
				w.deps,
				await childRun(w.deps, parent),
				"sale_record",
				sale(),
			);
			expect(await count(stockSales)).toBe(1);
			expect(await onHand()).toBe(2);
			w.deps.clock.advance(REPEAT_AFTER_MS);
			expect(
				(await approvedCall(w.deps, await fresh(), "sale_record", sale()))
					.result,
			).toMatchObject({ status: "ok" });
			expect(await count(stockSales)).toBe(2);
			expect(await onHand()).toBe(1);
		});

		test('3. sold_at "" against the same instant written out, and "Z" against "+00:00", do not make the same sale new', async () => {
			const r = await fresh();
			const at = w.deps.clock.now().toISOString();
			const first = await approvedCall(w.deps, r, "sale_record", sale());
			expect(first.result).toMatchObject({ status: "ok" });
			w.deps.clock.advance(REPEAT_AFTER_MS);
			await refusedBeforeAsked(
				w.deps,
				r,
				"sale_record",
				sale({ sold_at: at.replace("Z", "+00:00") }),
			);
			w.deps.clock.advance(REPEAT_AFTER_MS);
			await refusedBeforeAsked(w.deps, r, "sale_record", sale({ sold_at: at }));
			expect(await count(stockSales)).toBe(1);
			expect(await onHand()).toBe(2);
		});
	});

	describe("purchase_record (no lead)", () => {
		test("1. two specialists dispatched together in one request with the same purchase: one purchase, one new item", async () => {
			const items = (await w.deps.db.select().from(stockItems)).length;
			oneOk(
				await together(w.deps, await request(), "purchase_record", purchase),
			);
			expect(await count(stockPurchases)).toBe(1);
			expect((await w.deps.db.select().from(stockItems)).length).toBe(
				items + 1,
			);
		});

		test("1. the same purchase from a second specialist run in the same request is refused before the owner is asked; a new request records", async () => {
			const parent = await request();
			const first = await approvedCall(
				w.deps,
				await childRun(w.deps, parent),
				"purchase_record",
				purchase(),
			);
			expect(first.result).toMatchObject({ status: "ok" });
			w.deps.clock.advance(REPEAT_AFTER_MS);
			await refusedBeforeAsked(
				w.deps,
				await childRun(w.deps, parent),
				"purchase_record",
				purchase(),
			);
			expect(await count(stockPurchases)).toBe(1);
			w.deps.clock.advance(REPEAT_AFTER_MS);
			expect(
				(
					await approvedCall(
						w.deps,
						await fresh(),
						"purchase_record",
						purchase(),
					)
				).result,
			).toMatchObject({ status: "ok" });
			expect(await count(stockPurchases)).toBe(2);
		});

		test("3. provenance added on a repeat does not make the same purchase new", async () => {
			const r = await fresh();
			const first = await approvedCall(
				w.deps,
				r,
				"purchase_record",
				purchase(),
			);
			expect(first.result).toMatchObject({ status: "ok" });
			w.deps.clock.advance(REPEAT_AFTER_MS);
			await refusedBeforeAsked(
				w.deps,
				r,
				"purchase_record",
				purchase({ provenance: "a garage sale on Elm Street" }),
			);
			expect(await count(stockPurchases)).toBe(1);
		});
	});

	describe("return_record", () => {
		test("1. the same return from a second specialist run in the same request is refused before the owner is asked; a new request records", async () => {
			const sale_id = await soldThree();
			const parent = await request();
			const first = await approvedCall(
				w.deps,
				await childRun(w.deps, parent),
				"return_record",
				giveBack(sale_id),
			);
			expect(first.result).toMatchObject({ status: "ok" });
			w.deps.clock.advance(REPEAT_AFTER_MS);
			await refusedBeforeAsked(
				w.deps,
				await childRun(w.deps, parent),
				"return_record",
				giveBack(sale_id),
			);
			expect(await count(stockReturns)).toBe(1);
			w.deps.clock.advance(REPEAT_AFTER_MS);
			expect(
				(
					await approvedCall(
						w.deps,
						await fresh(),
						"return_record",
						giveBack(sale_id),
					)
				).result,
			).toMatchObject({ status: "ok" });
			expect(await count(stockReturns)).toBe(2);
		});

		test("3. a different reason on a repeat does not make the same return new", async () => {
			const sale_id = await soldThree();
			const r = await fresh();
			const first = await approvedCall(
				w.deps,
				r,
				"return_record",
				giveBack(sale_id),
			);
			expect(first.result).toMatchObject({ status: "ok" });
			w.deps.clock.advance(REPEAT_AFTER_MS);
			await refusedBeforeAsked(
				w.deps,
				r,
				"return_record",
				giveBack(sale_id, { reason: "changed_mind" }),
			);
			expect(await count(stockReturns)).toBe(1);
		});
	});
});
