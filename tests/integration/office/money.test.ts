import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, test } from "vitest";
import { changeOrders, estimates, invoices } from "../../../src/db/schema.js";
import { sumMinor } from "../../../src/domain/pricing/index.js";
import { createJob } from "../../../src/services/follow_ups/owner_jobs.js";
import {
	draftChangeOrder,
	sendChangeOrder,
	stepChangeOrder,
} from "../../../src/services/office/change_orders.js";
import {
	draftEstimate,
	sendEstimate,
	stepEstimate,
} from "../../../src/services/office/estimates.js";
import { draftInvoiceFromLines } from "../../../src/services/office/invoice_drafts.js";
import {
	issueInvoice,
	recordPayment,
	reversePayment,
	voidInvoice,
} from "../../../src/services/office/invoices.js";
import { ageOf, moneyView } from "../../../src/services/office/money.js";
import { OWNER_PAGE } from "../../../src/services/office/owner_words.js";
import { DAY, must } from "../follow_ups/support.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import {
	CONFIG,
	callTool,
	customer,
	ownerLine,
	taskSaying,
} from "./support.js";

let deps: TestDeps;
let who: { contact_id: string; lead_id: string };
/* The clock is 2030-01-07 10:00 in Toronto. */
beforeEach(async () => {
	deps = await createTestDeps(CONFIG);
	who = await customer(deps);
});
afterEach(async () => {
	await deps.close();
});

const invoice = async (amount: string, due_on: string, contact?: string) => {
	const made = await must(
		draftInvoiceFromLines(
			deps,
			{
				contact_id: contact ?? who.contact_id,
				job_id: "",
				kind: "other",
				title: "Work",
				lines: [ownerLine({ quantity: "1", amount })],
			},
			OWNER_PAGE,
		),
	);
	const seen = { invoice_id: made.invoice_id, total_minor: made.total_minor };
	await must(issueInvoice(deps, { ...seen, due_on, channel: "paper" }));
	return seen;
};

test("the age is whole days past the end of the due day", () => {
	const due = new Date("2030-01-01T05:00:00Z");
	const after = (ms: number) => new Date(due.getTime() + ms);
	expect(ageOf(null, due)).toBe("not_due");
	expect(ageOf(due, after(-1))).toBe("not_due");
	expect(ageOf(due, due)).toBe("days_1_30");
	expect(ageOf(due, after(30 * DAY - 1))).toBe("days_1_30");
	expect(ageOf(due, after(30 * DAY))).toBe("days_31_60");
	expect(ageOf(due, after(60 * DAY))).toBe("days_61_90");
	expect(ageOf(due, after(90 * DAY))).toBe("days_over_90");
});

test("nothing on record: no currency, nothing made up", async () => {
	expect(await moneyView(deps)).toMatchObject({ currencies: [] });
});

test("owed by age and by person; a draft, a void and a paid one are not owed; a payment taken back is", async () => {
	const other = await customer(deps, {
		phoneE164: "+14165550177",
		fullName: "Sam Example",
	});
	const late = await invoice("100", "2030-01-08");
	await invoice("40", "2030-03-30", other.contact_id);
	const paid = await invoice("70", "2030-01-08");
	const pay = (invoice_id: string, amount: string) =>
		must(
			recordPayment(deps, {
				invoice_id,
				amount,
				method: "cash",
				received_on: "2030-01-07",
			}),
		);
	await pay(paid.invoice_id, "70");
	await pay(late.invoice_id, "25");
	const wrong = await pay(late.invoice_id, "10");
	await must(reversePayment(deps, { payment_id: wrong.payment_id }));
	await must(voidInvoice(deps, await invoice("500", "2030-01-09")));
	deps.clock.advance(45 * DAY);
	const view = await moneyView(deps);
	expect(view.currencies).toHaveLength(1);
	const [cad] = view.currencies;
	expect(cad).toMatchObject({
		currency: "CAD",
		owed_total: 11500,
		owed: { not_due: 4000, days_31_60: 7500, days_1_30: 0 },
	});
	expect(cad?.debtors.map((d) => [d.contact_name, d.total])).toEqual([
		["Pat Example", 7500],
		["Sam Example", 4000],
	]);
});

test("this month: issued and not void, and received less what was taken back, by the business's own month", async () => {
	const one = await invoice("100", "2030-02-08");
	const pay = (received_on: string, amount: string) =>
		must(
			recordPayment(deps, {
				invoice_id: one.invoice_id,
				amount,
				method: "cheque",
				received_on,
			}),
		);
	await pay("2030-01-05", "30");
	const wrong = await pay("2030-01-06", "20");
	await must(reversePayment(deps, { payment_id: wrong.payment_id }));
	let [cad] = (await moneyView(deps)).currencies;
	expect(cad?.invoiced_this_month).toMatchObject({ count: 1, minor: 10000 });
	expect(cad?.received_this_month).toBe(3000);
	deps.clock.advance(30 * DAY);
	[cad] = (await moneyView(deps)).currencies;
	expect(cad?.invoiced_this_month).toMatchObject({ count: 0, minor: 0 });
	expect(cad?.received_this_month).toBe(0);
});

test("estimates out, and agreed change orders not invoiced by job", async () => {
	const made = await must(
		draftEstimate(
			deps,
			{
				...who,
				product_request_id: "",
				title: "Deck",
				notes: "",
				valid_until: "",
				lines: [ownerLine({ quantity: "1", amount: "900" })],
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
	const { job_id } = await must(
		createJob(deps, { contact_id: who.contact_id }),
	);
	const order = await must(
		draftChangeOrder(
			deps,
			{ job_id, title: "Step", lines: [ownerLine({ quantity: "1" })] },
			OWNER_PAGE,
		),
	);
	const seenOrder = {
		change_order_id: order.change_order_id,
		total_minor: order.total_minor,
	};
	await must(stepChangeOrder(deps, { ...seenOrder, to: "approved" }));
	await must(sendChangeOrder(deps, { ...seenOrder, channel: "paper" }));
	expect((await moneyView(deps)).currencies[0]?.unbilled).toEqual([]);
	await must(stepChangeOrder(deps, { ...seenOrder, to: "accepted" }));
	const [cad] = (await moneyView(deps)).currencies;
	expect(cad?.estimates_out).toEqual({
		count: 1,
		minor: 90000,
		tax_unknown: 1,
	});
	expect(cad?.unbilled).toEqual([
		{
			job_id,
			contact_name: "Pat Example",
			orders: { count: 1, minor: 8500, tax_unknown: 1 },
		},
	]);
});

test("two currencies are two sections, never one sum", async () => {
	const first = await invoice("100", "2030-02-08");
	await invoice("40", "2030-02-08");
	await deps.db
		.update(invoices)
		.set({ currency: "USD" })
		.where(eq(invoices.id, first.invoice_id));
	const view = await moneyView(deps);
	expect(view.currencies.map((c) => [c.currency, c.owed_total])).toEqual([
		["CAD", 4000],
		["USD", 10000],
	]);
	expect(await deps.db.select().from(estimates)).toEqual([]);
	expect(await deps.db.select().from(changeOrders)).toEqual([]);
});

test("a sum larger than one amount may be is still exact; one that does not fit is unknown", () => {
	expect(sumMinor([2_000_000_000, 2_000_000_000, -5])).toBe(3_999_999_995);
	expect(sumMinor([Number.MAX_SAFE_INTEGER, 1])).toBeNull();
	expect(sumMinor([1, null])).toBeNull();
	expect(sumMinor([])).toBe(0);
});

test("the tool gives numbers and ids; a name comes fenced", async () => {
	await invoice("100", "2030-02-08");
	const task = await taskSaying(deps, "who owes me money");
	const got = await callTool(deps, task, "money_view", {});
	expect(got.status).toBe("ok");
	expect(JSON.stringify(got.data)).toContain("10000");
	expect(JSON.stringify(got.data)).not.toContain("Pat Example");
	expect(JSON.stringify(got.untrusted)).toContain("Pat Example");
});
