import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	calls,
	outboundMessages,
	priceBookItems,
	tasks,
} from "../../../src/db/schema.js";
import { recordCallerRequest } from "../../../src/services/caller_requests.js";
import { createJob } from "../../../src/services/follow_ups/owner_jobs.js";
import { instantAt } from "../../../src/services/office/days.js";
import {
	changeDelivery,
	deliveriesOfJob,
	listDeliveries,
	planDelivery,
} from "../../../src/services/office/deliveries.js";
import { OWNER_PAGE } from "../../../src/services/office/owner_words.js";
import {
	draftPurchaseRequest,
	listPurchaseRequests,
	sendPurchaseRequest,
	stepPurchaseRequest,
} from "../../../src/services/office/purchases.js";
import {
	decideSupplierRecord,
	openSupplierCalls,
	recordSupplierWords,
	recordsOfJob,
} from "../../../src/services/office/supplier_words.js";
import {
	getSupplier,
	listSuppliers,
	saveSupplier,
} from "../../../src/services/office/suppliers.js";
import { must } from "../follow_ups/support.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import {
	CONFIG,
	callTool,
	customer,
	gateOf,
	releaseAll,
	stockPriceBook,
	taskSaying,
} from "./support.js";

let deps: TestDeps;
let job_id: string;
let supplier_id: string;

const SUPPLIER = {
	supplier_id: "",
	name: "Example Lumber",
	contact_id: "",
	phone: "416 555 0142",
	email: "desk@lumber.test",
	notes: "",
	active: true,
};
const words = (over: Record<string, unknown> = {}) => ({
	supplier_id,
	job_id,
	purchase_request_id: "",
	call_task_id: "",
	kind: "quote" as const,
	said: "Twenty boards, 640 dollars all in",
	amount: "640",
	...over,
});

beforeEach(async () => {
	deps = await createTestDeps(CONFIG);
	const who = await customer(deps);
	job_id = (await must(createJob(deps, { contact_id: who.contact_id }))).job_id;
	supplier_id = (await must(saveSupplier(deps, SUPPLIER))).supplier_id;
});
afterEach(async () => {
	await deps.close();
});

/** A call the receptionist took, with the request it recorded. */
async function supplierCall(
	summary: string,
	kind: "supplier" | "delivery_change" = "supplier",
): Promise<string> {
	const [call] = await deps.db
		.insert(calls)
		.values({
			direction: "inbound",
			provider: "testvoice",
			providerCallId: `supplier-${summary.length}`,
			fromE164: "+14165550142",
			startedAt: deps.clock.now(),
		})
		.returning({ id: calls.id });
	return (
		await recordCallerRequest(deps, {
			call_id: call?.id ?? "",
			kind,
			urgency: "normal",
			reference: "none",
			summary,
		})
	).task_id;
}

describe("suppliers", () => {
	test("a full number or none, an email or none, one name once", async () => {
		expect(await getSupplier(deps, supplier_id)).toMatchObject({
			phone: "+14165550142",
			active: true,
		});
		for (const bad of [
			{ name: "" },
			{ phone: "12" },
			{ email: "not an address" },
			{ contact_id: "x" },
			{},
		])
			expect((await saveSupplier(deps, { ...SUPPLIER, ...bad })).ok).toBe(
				false,
			);
		await must(
			saveSupplier(deps, { ...SUPPLIER, supplier_id, name: "New", phone: "" }),
		);
		expect(await listSuppliers(deps)).toHaveLength(1);
		expect((await getSupplier(deps, supplier_id))?.phone).toBeNull();
	});
});

describe("purchase requests", () => {
	const draft = (over: Record<string, string> = {}) =>
		draftPurchaseRequest(deps, {
			supplier_id,
			job_id,
			items: "20 cedar boards 5/4x6x12\r\n2 boxes deck screws",
			needed_by: "2030-02-01",
			...over,
		});

	test("a draft, then a message in the outbox that orders nothing and is not sent", async () => {
		const made = await must(draft());
		const seen = { ...made, channel: "email" as const };
		expect(await deps.db.select().from(outboundMessages)).toEqual([]);
		expect((await sendPurchaseRequest(deps, { ...seen, number: 99 })).ok).toBe(
			false,
		);
		const sent = await must(sendPurchaseRequest(deps, seen));
		const [message] = await deps.db.select().from(outboundMessages);
		expect(message).toMatchObject({
			id: sent.message_id,
			status: "pending_approval",
			sentAt: null,
			toAddress: "desk@lumber.test",
		});
		expect(message?.body).toContain("20 cedar boards");
		expect(message?.body).toContain("a request for a quote, not an order");
		expect(message?.body).toContain("February 1, 2030");
		expect((await sendPurchaseRequest(deps, seen)).ok).toBe(false);
		expect(
			(await stepPurchaseRequest(deps, { ...made, to: "closed" })).ok,
		).toBe(false);
		await releaseAll(deps);
		expect((await listPurchaseRequests(deps))[0]?.state).toBe("sent");
		await must(stepPurchaseRequest(deps, { ...made, to: "closed" }));
		expect((await listPurchaseRequests(deps))[0]?.state).toBe("closed");
	});

	test("refused: no items, a bad day, no such job, a supplier out of use, no address for the channel", async () => {
		for (const bad of [
			{ items: " " },
			{ needed_by: "soon" },
			{ job_id: supplier_id },
			{ supplier_id: job_id },
		])
			expect((await draft(bad)).ok).toBe(false);
		const made = await must(draft());
		await must(
			saveSupplier(deps, {
				...SUPPLIER,
				supplier_id,
				email: "",
				active: false,
			}),
		);
		expect((await draft()).ok).toBe(false);
		expect(
			await sendPurchaseRequest(deps, { ...made, channel: "email" }),
		).toMatchObject({ ok: false, error: { code: "not_allowed" } });
	});

	test("the supplier's quote answers it, at the job it was for", async () => {
		const made = await must(draft());
		await must(sendPurchaseRequest(deps, { ...made, channel: "paper" }));
		await must(
			recordSupplierWords(
				deps,
				words({ job_id: "", purchase_request_id: made.purchase_request_id }),
				OWNER_PAGE,
			),
		);
		expect((await listPurchaseRequests(deps))[0]?.state).toBe("answered");
		expect((await recordsOfJob(deps, job_id))[0]).toMatchObject({
			kind: "quote",
			amount_minor: 64000,
			currency: "CAD",
			state: "recorded",
		});
	});
});

describe("what a supplier said", () => {
	test("an amount their words do not hold is refused, and nothing is stored", async () => {
		expect(
			(await recordSupplierWords(deps, words({ amount: "600" }), OWNER_PAGE))
				.ok,
		).toBe(false);
		expect(await recordsOfJob(deps, job_id)).toEqual([]);
	});

	test("a backorder, a substitution and a price change are flagged; only the owner's answer settles one, and no price of ours moves", async () => {
		await stockPriceBook(deps);
		const prices = await deps.db.select().from(priceBookItems);
		for (const kind of ["backorder", "substitution", "price_change"] as const) {
			const made = await must(
				recordSupplierWords(
					deps,
					words({ kind, said: "Cedar is up to 12 dollars", amount: "12" }),
					OWNER_PAGE,
				),
			);
			const [flag] = await deps.db
				.select()
				.from(tasks)
				.where(eq(tasks.id, made.flag_task_id ?? ""));
			expect(flag).toMatchObject({ status: "open", priority: 2 });
			expect(flag?.body).toContain(`/jobs/${job_id}`);
			expect(flag?.body).not.toContain("Cedar");
			await must(
				decideSupplierRecord(deps, {
					supplier_record_id: made.supplier_record_id,
					agree: kind === "price_change",
				}),
			);
			const [closed] = await deps.db
				.select()
				.from(tasks)
				.where(eq(tasks.id, made.flag_task_id ?? ""));
			expect(closed?.status).toBe("done");
			expect(
				(
					await decideSupplierRecord(deps, {
						supplier_record_id: made.supplier_record_id,
						agree: true,
					})
				).ok,
			).toBe(false);
		}
		expect(await deps.db.select().from(priceBookItems)).toEqual(prices);
		expect(
			(await recordsOfJob(deps, job_id)).map((r) => r.state).sort(),
		).toEqual(["agreed", "refused", "refused"]);
	});

	test("a quote and a note raise no flag", async () => {
		for (const kind of ["quote", "note"] as const)
			expect(
				(await must(recordSupplierWords(deps, words({ kind }), OWNER_PAGE)))
					.flag_task_id,
			).toBeNull();
	});

	test("a call the receptionist captured: listed with its supplier by number, linked once, quoted exactly", async () => {
		const task = await supplierCall("The cedar is backordered two weeks");
		const [open] = await openSupplierCalls(deps);
		expect(open).toMatchObject({ task_id: task, supplier_id });
		const agent = {
			kind: "agent" as const,
			task_id: await taskSaying(deps, "log it"),
		};
		const said = "The cedar is backordered two weeks";
		const linked = words({
			kind: "backorder",
			call_task_id: task,
			amount: "",
			said,
		});
		expect(
			(
				await recordSupplierWords(
					deps,
					{ ...linked, said: "The cedar is backordered one week" },
					agent,
				)
			).ok,
		).toBe(false);
		await must(recordSupplierWords(deps, linked, agent));
		expect(await openSupplierCalls(deps)).toEqual([]);
		expect((await recordsOfJob(deps, job_id))[0]?.call_id).not.toBeNull();
		/* A task that is no supplier call cannot be one. */
		const [other] = await deps.db
			.insert(tasks)
			.values({ kind: "follow_up", title: "Supplier call", body: said })
			.returning({ id: tasks.id });
		expect(
			(
				await recordSupplierWords(
					deps,
					words({ call_task_id: other?.id ?? "" }),
					OWNER_PAGE,
				)
			).ok,
		).toBe(false);
	});
});

describe("deliveries", () => {
	const window = { day: "2030-03-11", from: "08:00", to: "12:00" };
	const plan = (over: Record<string, string> = {}) =>
		planDelivery(deps, {
			supplier_id,
			job_id,
			purchase_request_id: "",
			items: "Cedar",
			...window,
			...over,
		});

	test("a window of the business day, late once it is over, moved, then arrived", async () => {
		const { delivery_id } = await must(plan());
		const [row] = await deliveriesOfJob(deps, job_id);
		/* Toronto, the day after its clocks change: UTC-4. */
		expect(row?.expected_from.toISOString()).toBe("2030-03-11T12:00:00.000Z");
		expect(row?.late).toBe(false);
		await must(
			changeDelivery(deps, {
				delivery_id,
				to_state: "expected",
				...window,
				day: "2030-01-08",
			}),
		);
		deps.clock.advance(400 * 86_400_000);
		expect((await listDeliveries(deps))[0]?.late).toBe(true);
		await must(changeDelivery(deps, { delivery_id, to_state: "arrived" }));
		expect((await listDeliveries(deps))[0]?.late).toBe(false);
		expect(
			(await changeDelivery(deps, { delivery_id, to_state: "cancelled" })).ok,
		).toBe(false);
	});

	test("refused: a window that ends before it starts, no such hour, no such day", async () => {
		for (const bad of [
			{ to: "07:00" },
			{ from: "25:00" },
			{ day: "Monday" },
			{ day: "2030-02-30" },
			{ items: "" },
		])
			expect((await plan(bad)).ok).toBe(false);
		expect(await listDeliveries(deps)).toEqual([]);
	});

	test("the hour the clocks skip does not exist; the day around it does", () => {
		expect(instantAt(deps, "2030-03-10", "02:30")).toBeUndefined();
		expect(instantAt(deps, "2030-03-10", "01:30")?.toISOString()).toBe(
			"2030-03-10T06:30:00.000Z",
		);
		expect(instantAt(deps, "2030-03-10", "09:00")?.toISOString()).toBe(
			"2030-03-10T13:00:00.000Z",
		);
		expect(instantAt(deps, "2030-11-03", "09:00")?.toISOString()).toBe(
			"2030-11-03T14:00:00.000Z",
		);
	});
});

describe("the owner's agent", () => {
	test("reads and drafts are free; a supplier, a send and an agreement wait for the owner's yes", () => {
		const id = supplier_id;
		for (const [name, args] of [
			["suppliers_list", {}],
			["supplier_get", { supplier_id: id }],
			[
				"purchase_request_draft",
				{ supplier_id: id, job_id, items: "x", needed_by: "" },
			],
			["supplier_words_record", words()],
		] as const)
			expect(gateOf(name, args), name).toBe("run");
		for (const [name, args] of [
			["supplier_save", SUPPLIER],
			[
				"purchase_request_send",
				{ purchase_request_id: id, number: 1, channel: "email" },
			],
			["supplier_words_settle", { supplier_record_id: id, agree: true }],
			[
				"delivery_change",
				{ delivery_id: id, change: "arrived", day: "", from: "", to: "" },
			],
		] as const)
			expect(gateOf(name, args), name).toBe("approve");
	});

	test("records only what the owner passed on, word for word", async () => {
		const task = await taskSaying(
			deps,
			"Example Lumber called: twenty boards, 640 dollars all in.",
		);
		expect(
			(await callTool(deps, task, "supplier_words_record", words())).status,
		).toBe("ok");
		expect(
			await callTool(
				deps,
				task,
				"supplier_words_record",
				words({ said: "Twenty boards, 500 dollars", amount: "500" }),
			),
		).toMatchObject({ status: "refused" });
		const got = await callTool(deps, task, "supplier_get", { supplier_id });
		/* What a supplier said reaches the model fenced, and their number not at all. */
		expect(JSON.stringify(got.data)).not.toContain("640 dollars");
		expect(JSON.stringify(got)).not.toContain("4165550142");
	});
});
