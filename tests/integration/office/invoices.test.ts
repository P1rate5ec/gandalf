import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	changeOrders,
	invoices,
	outboundMessages,
	payments,
} from "../../../src/db/schema.js";
import {
	draftChangeOrder,
	stepChangeOrder,
} from "../../../src/services/office/change_orders.js";
import {
	draftEstimate,
	openJobFromEstimate,
	sendEstimate,
	stepEstimate,
} from "../../../src/services/office/estimates.js";
import {
	draftDeposit,
	draftInvoiceFromLines,
	draftJobInvoice,
} from "../../../src/services/office/invoice_drafts.js";
import {
	getInvoice,
	issueInvoice,
	listInvoices,
	recordPayment,
	reversePayment,
	setInvoiceDisputed,
	voidInvoice,
} from "../../../src/services/office/invoices.js";
import { OWNER_PAGE } from "../../../src/services/office/owner_words.js";
import { must } from "../follow_ups/support.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import {
	CONFIG,
	callTool,
	customer,
	gateOf,
	ownerLine,
	releaseAll,
	TAXED,
	taskSaying,
} from "./support.js";

let deps: TestDeps;
let who: { contact_id: string; lead_id: string };
let job_id: string;
let estimate_id: string;

/** An accepted estimate of 1,000.00 before tax, and its job. */
const start = async (config: unknown) => {
	deps = await createTestDeps(config);
	who = await customer(deps);
	const made = await must(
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
		estimate_id: made.estimate_id,
		version: 1,
		total_minor: made.total_minor,
	};
	await must(stepEstimate(deps, { ...seen, to: "approved" }));
	await must(sendEstimate(deps, { ...seen, channel: "paper" }));
	await must(stepEstimate(deps, { ...seen, to: "accepted" }));
	estimate_id = made.estimate_id;
	job_id = (await must(openJobFromEstimate(deps, { estimate_id }))).job_id;
};
beforeEach(() => start(TAXED));
afterEach(async () => {
	await deps.close();
});

const acceptedOrder = async (amount: string) => {
	const made = await must(
		draftChangeOrder(
			deps,
			{
				job_id,
				title: "Extra",
				lines: [ownerLine({ quantity: "1", amount })],
			},
			OWNER_PAGE,
		),
	);
	const seen = {
		change_order_id: made.change_order_id,
		total_minor: made.total_minor,
	};
	await must(stepChangeOrder(deps, { ...seen, to: "approved" }));
	await must(stepChangeOrder(deps, { ...seen, to: "accepted" }));
	return made.change_order_id;
};
const plain = (amount = "100") =>
	must(
		draftInvoiceFromLines(
			deps,
			{
				contact_id: who.contact_id,
				job_id,
				kind: "other",
				title: "Call-out",
				lines: [ownerLine({ quantity: "1", amount })],
			},
			OWNER_PAGE,
		),
	);
const tenPercent = () => ({
	estimate_id,
	amount: "",
	percent: "10",
	owner_words: "",
});
const finalInvoice = () =>
	draftJobInvoice(deps, {
		job_id,
		include_estimate: true,
		change_order_ids: [],
	});
const progressInvoice = (amount = "100") =>
	draftInvoiceFromLines(
		deps,
		{
			contact_id: who.contact_id,
			job_id,
			kind: "progress",
			title: "First stage",
			lines: [ownerLine({ quantity: "1", amount })],
		},
		OWNER_PAGE,
	);
const seenOf = (made: { invoice_id: string; total_minor: number }) => ({
	invoice_id: made.invoice_id,
	total_minor: made.total_minor,
});
const issue = async (
	made: { invoice_id: string; total_minor: number },
	due_on = "2030-01-20",
) =>
	must(
		issueInvoice(deps, {
			invoice_id: made.invoice_id,
			total_minor: made.total_minor,
			due_on,
			channel: "paper",
		}),
	);

describe("drafts copy what was agreed", () => {
	test("deposit, then the rest: the estimate's total once, its tax once", async () => {
		const deposit = await must(
			draftDeposit(
				deps,
				{ estimate_id, amount: "", percent: "30", owner_words: "" },
				OWNER_PAGE,
			),
		);
		// 30% of 1,130.00
		expect(deposit).toMatchObject({
			total_minor: 33_900,
			tax_status: "included",
		});
		await issue(deposit);
		const order = await acceptedOrder("200");
		const rest = await must(
			draftJobInvoice(deps, {
				job_id,
				include_estimate: true,
				change_order_ids: [order],
			}),
		);
		// 1,130.00 + 226.00 - 339.00
		expect(rest.total_minor).toBe(101_700);
		const view = await getInvoice(deps, rest.invoice_id);
		expect(view).toMatchObject({
			kind: "final",
			credited_minor: 33_900,
			tax_minor: 15_600,
		});
		expect(view?.lines.map((l) => l.price_source)).toEqual([
			"document",
			"document",
		]);
		expect(
			await draftJobInvoice(deps, {
				job_id,
				include_estimate: true,
				change_order_ids: [],
			}),
		).toMatchObject({ ok: false, error: { code: "not_allowed" } });
		expect(
			await draftJobInvoice(deps, {
				job_id,
				include_estimate: false,
				change_order_ids: [order],
			}),
		).toMatchObject({ ok: false, error: { code: "not_allowed" } });
		expect(
			await voidInvoice(deps, {
				invoice_id: deposit.invoice_id,
				total_minor: deposit.total_minor,
			}),
		).toMatchObject({ ok: false, error: { code: "not_allowed" } });
		await must(
			voidInvoice(deps, {
				invoice_id: rest.invoice_id,
				total_minor: rest.total_minor,
			}),
		);
		expect(
			(await deps.db.select().from(changeOrders)).map((o) => o.invoiceId),
		).toEqual([null]);
	});

	/* Review M3: what the final invoice takes off, and what may follow it. */
	test("a draft deposit is not taken off, and neither it nor a new one may follow the final", async () => {
		const deposit = await must(draftDeposit(deps, tenPercent(), OWNER_PAGE));
		const final = await must(finalInvoice());
		expect(final.total_minor).toBe(113_000);
		expect(await draftDeposit(deps, tenPercent(), OWNER_PAGE)).toMatchObject({
			ok: false,
			error: { code: "not_allowed" },
		});
		expect(
			await issueInvoice(deps, {
				invoice_id: deposit.invoice_id,
				total_minor: deposit.total_minor,
				due_on: "2030-01-20",
				channel: "paper",
			}),
		).toMatchObject({ ok: false, error: { code: "not_allowed" } });
		/* A draft was not counted, so it can go. */
		await must(voidInvoice(deps, seenOf(deposit)));
		await must(voidInvoice(deps, seenOf(final)));
		await must(draftDeposit(deps, tenPercent(), OWNER_PAGE));
	});

	test("an issued, part paid or paid progress invoice is taken off; a change order's bill is not", async () => {
		const progress = await must(progressInvoice());
		const draft = await must(progressInvoice("50"));
		await issue(progress);
		await must(
			recordPayment(deps, {
				invoice_id: progress.invoice_id,
				amount: "10",
				method: "cash",
				received_on: "2030-01-07",
			}),
		);
		const order = await acceptedOrder("200");
		const orders = await must(
			draftJobInvoice(deps, {
				job_id,
				include_estimate: false,
				change_order_ids: [order],
			}),
		);
		await issue(orders);
		const other = await plain();
		await issue(other);
		const final = await must(finalInvoice());
		// 1,130.00 less the 113.00 of progress
		expect(final.total_minor).toBe(101_700);
		expect(await getInvoice(deps, final.invoice_id)).toMatchObject({
			credited_minor: 11_300,
		});
		expect(await progressInvoice()).toMatchObject({
			ok: false,
			error: { code: "not_allowed" },
		});
		expect(
			await issueInvoice(deps, {
				...seenOf(draft),
				due_on: "2030-01-20",
				channel: "paper",
			}),
		).toMatchObject({ ok: false, error: { code: "not_allowed" } });
		await must(voidInvoice(deps, seenOf(draft)));
	});

	test("a progress invoice a live final takes off cannot be void", async () => {
		const progress = await must(progressInvoice());
		await issue(progress);
		const final = await must(finalInvoice());
		expect(await voidInvoice(deps, seenOf(progress))).toMatchObject({
			ok: false,
			error: { code: "not_allowed" },
		});
		await must(voidInvoice(deps, seenOf(final)));
		await must(voidInvoice(deps, seenOf(progress)));
	});

	test("deposits never pass the estimate; an unaccepted change order is never billed", async () => {
		expect(
			await draftDeposit(
				deps,
				{ estimate_id, amount: "1130.01", percent: "", owner_words: "" },
				OWNER_PAGE,
			),
		).toMatchObject({ ok: false, error: { code: "not_allowed" } });
		for (const bad of [
			{ amount: "1", percent: "1" },
			{ amount: "", percent: "" },
			{ amount: "", percent: "101" },
		])
			expect(
				(
					await draftDeposit(
						deps,
						{ estimate_id, ...bad, owner_words: "" },
						OWNER_PAGE,
					)
				).ok,
			).toBe(false);
		const made = await must(
			draftChangeOrder(
				deps,
				{ job_id, title: "Extra", lines: [ownerLine()] },
				OWNER_PAGE,
			),
		);
		expect(
			await draftJobInvoice(deps, {
				job_id,
				include_estimate: false,
				change_order_ids: [made.change_order_id],
			}),
		).toMatchObject({ ok: false });
		expect(await deps.db.select().from(invoices)).toEqual([]);
	});

	test("an agent's deposit has to be in the owner's words", async () => {
		const task = await taskSaying(deps, "bill Pat a 30% deposit");
		const args = {
			estimate_id,
			amount: "",
			percent: "40",
			owner_words: "a 30% deposit",
		};
		expect(
			await callTool(deps, task, "invoice_draft_deposit", args),
		).toMatchObject({ status: "refused", code: "not_allowed" });
		expect(
			await callTool(deps, task, "invoice_draft_deposit", {
				...args,
				percent: "30",
			}),
		).toMatchObject({ status: "ok", data: { total_minor: 33_900 } });
	});
});

describe("issued, paid, overdue, void", () => {
	test("issued: an outbox row with the total and the due day, and no card asked for", async () => {
		const made = await plain();
		expect(made).toMatchObject({ total_minor: 11_300, tax_status: "added" });
		await must(
			issueInvoice(deps, {
				...seenOf(made),
				due_on: "2030-01-20",
				channel: "email",
			}),
		);
		const [message] = await deps.db.select().from(outboundMessages);
		expect(message).toMatchObject({
			template: "invoice",
			status: "pending_approval",
		});
		expect(message?.body).toContain(
			"$113.00 CAD (including tax), due January 20, 2030",
		);
		expect(await getInvoice(deps, made.invoice_id)).toMatchObject({
			state: "awaiting_release",
			due_minor: 0,
			issued_at: null,
			overdue: false,
		});
		await releaseAll(deps);
		expect(await getInvoice(deps, made.invoice_id)).toMatchObject({
			state: "issued",
			due_minor: 11_300,
			overdue: false,
		});
		deps.clock.advance(14 * 86_400_000);
		expect(await listInvoices(deps)).toMatchObject([{ overdue: true }]);
	});

	test("payments make it part paid, then paid; one taken back reopens it", async () => {
		const made = await plain();
		const pay = (amount: string, over = {}) =>
			recordPayment(deps, {
				invoice_id: made.invoice_id,
				amount,
				method: "cheque",
				received_on: "2030-01-07",
				...over,
			});
		expect(await pay("10")).toMatchObject({
			ok: false,
			error: { code: "invalid_transition" },
		});
		await issue(made);
		expect(await must(pay("13.00"))).toMatchObject({
			state: "part_paid",
			due_minor: 10_000,
		});
		expect(await pay("100.01")).toMatchObject({ ok: false });
		expect(await pay("1", { method: "card" })).toMatchObject({
			ok: false,
			error: { code: "invalid_input" },
		});
		expect(await pay("1", { received_on: "2030-01-09" })).toMatchObject({
			ok: false,
		});
		const last = await must(pay("100"));
		expect(last).toMatchObject({ state: "paid", due_minor: 0 });
		expect(
			await voidInvoice(deps, {
				invoice_id: made.invoice_id,
				total_minor: made.total_minor,
			}),
		).toMatchObject({ ok: false, error: { code: "invalid_transition" } });
		expect(
			await must(reversePayment(deps, { payment_id: last.payment_id })),
		).toMatchObject({ state: "part_paid" });
		expect(
			await reversePayment(deps, { payment_id: last.payment_id }),
		).toMatchObject({ ok: false });
		expect(await getInvoice(deps, made.invoice_id)).toMatchObject({
			paid_minor: 1300,
			payments: [{}, { reversed: true }, { reverses_id: last.payment_id }],
		});
	});

	test("payments are append-only, and the database knows no card", async () => {
		const made = await plain();
		await issue(made);
		await must(
			recordPayment(deps, {
				invoice_id: made.invoice_id,
				amount: "1",
				method: "cash",
				received_on: "2030-01-07",
			}),
		);
		await expect(
			deps.db.update(payments).set({ amountMinor: 2 }),
		).rejects.toThrow();
		await expect(deps.db.delete(payments)).rejects.toThrow();
		await expect(
			deps.db.execute(
				sql`insert into payments (invoice_id, amount_minor, currency, method, received_at, recorded_by) values (${made.invoice_id}, 1, 'CAD', 'card', now(), 'owner')`,
			),
		).rejects.toThrow();
	});

	test("an agent records a payment only in the owner's words, after a yes", async () => {
		const made = await plain();
		await issue(made);
		const task = await taskSaying(deps, "Pat paid 50 dollars cash today");
		const view = await getInvoice(deps, made.invoice_id);
		const args = {
			invoice_id: made.invoice_id,
			number: view?.number ?? 0,
			amount: "50",
			method: "cash",
			received_on: "2030-01-07",
			owner_words: "Pat paid 50 dollars cash",
		};
		expect(gateOf("payment_record", args)).toBe("approve");
		expect(
			await callTool(deps, task, "payment_record", { ...args, amount: "60" }),
		).toMatchObject({ status: "refused", code: "not_allowed" });
		expect(await callTool(deps, task, "payment_record", args)).toMatchObject({
			status: "ok",
			data: { due_minor: 6300 },
		});
	});

	test("a bad due day, another total, a second issue, a missing address: refused", async () => {
		const made = await plain();
		const args = {
			invoice_id: made.invoice_id,
			total_minor: made.total_minor,
			due_on: "2030-01-20",
			channel: "sms" as const,
		};
		for (const over of [
			{ due_on: "2030-01-06" },
			{ due_on: "soon" },
			{ total_minor: 1 },
		])
			expect((await issueInvoice(deps, { ...args, ...over })).ok).toBe(false);
		await must(issueInvoice(deps, args));
		expect(await issueInvoice(deps, args)).toMatchObject({
			ok: false,
			error: { code: "invalid_transition" },
		});
		await must(
			setInvoiceDisputed(deps, {
				invoice_id: made.invoice_id,
				disputed: true,
			}),
		);
		expect((await listInvoices(deps))[0]?.disputed_at).not.toBeNull();
	});
});

test("no configured tax: the invoice says tax is not included", async () => {
	await deps.close();
	await start(CONFIG);
	const made = await plain();
	expect(made).toMatchObject({ total_minor: 10_000, tax_status: "unknown" });
	await must(
		issueInvoice(deps, {
			...seenOf(made),
			due_on: "2030-01-20",
			channel: "email",
		}),
	);
	const bodies = (await deps.db.select().from(outboundMessages)).map(
		(m) => m.body,
	);
	expect(bodies.join()).toContain("tax not included");
});
