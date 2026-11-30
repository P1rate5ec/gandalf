import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, test } from "vitest";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import { listEstimates } from "../../../src/services/office/estimate_views.js";
import { listPriceBook } from "../../../src/services/office/price_book.js";
import { CONFIG, customer, stockPriceBook } from "../office/support.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { buildFixtureLogin, GOOD_AUTH, OWN_ORIGIN } from "./support.js";
import { watchWords } from "./words_watch.js";

const watch = watchWords(25);

let deps: TestDeps;
let app: FastifyInstance;
beforeEach(async () => {
	deps = await createTestDeps(CONFIG);
	app = buildAdminApp({ services: deps, login: await buildFixtureLogin() });
	watch(app);
});
afterEach(async () => {
	await app.close();
	await deps.close();
});

const get = (url: string) =>
	app.inject({ method: "GET", url, headers: { authorization: GOOD_AUTH } });
const post = (
	url: string,
	fields: Record<string, string> = {},
	headers: Record<string, string> = {},
) =>
	app.inject({
		method: "POST",
		url,
		headers: {
			authorization: GOOD_AUTH,
			...OWN_ORIGIN,
			"content-type": "application/x-www-form-urlencoded",
			...headers,
		},
		payload: new URLSearchParams(fields).toString(),
	});

const ITEM = {
	code: "LAB",
	description: "Labour <b>x</b>",
	unit: "hour",
	cost: "",
	price: "85.00",
	tax_class: "standard",
};

test("the price book page: empty, an item saved, escaped, taken out of use", async () => {
	expect((await get("/price-book")).body).toContain("It is empty until");
	const saved = await post("/office/price-book-save", ITEM);
	expect(saved.statusCode).toBe(303);
	expect(saved.headers.location).toBe("/price-book");
	const { body } = await get("/price-book");
	expect(body).toContain("85.00 CAD");
	expect(body).toContain("Labour &lt;b&gt;x&lt;/b&gt;");
	expect(
		(await post("/office/price-book-use", { code: "LAB", in_use: "no" }))
			.statusCode,
	).toBe(303);
	expect((await get("/price-book")).body).toContain("Out of use");
});

test("a bad file is refused with its rows named, and nothing is stored", async () => {
	expect((await get("/price-book/import")).body).toContain("<textarea");
	const bad = await post("/office/price-book-import", {
		csv: "code,description,unit,cost,price,currency,tax_class\r\nA,One,each,,2,CAD,standard\r\nB,Two,each,,x,CAD,standard",
	});
	expect(bad.statusCode).toBe(422);
	expect(bad.body).toContain("line 3");
	const short = await post("/office/price-book-import", {
		csv: "code,description,unit,cost,price,currency\r\nA,One,each,,2,CAD",
	});
	expect(short.statusCode).toBe(422);
	expect(short.body).toContain("missing columns: tax_class");
	expect(await listPriceBook(deps)).toEqual([]);
});

test("no login, another site, an unknown action or missing fields: nothing is done", async () => {
	const anonymous = await app.inject({
		method: "POST",
		url: "/office/price-book-save",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		payload: new URLSearchParams(ITEM).toString(),
	});
	expect(anonymous.statusCode).toBe(401);
	expect(
		(
			await post("/office/price-book-save", ITEM, {
				"sec-fetch-site": "cross-site",
			})
		).statusCode,
	).toBe(403);
	expect((await post("/office/drop-everything")).statusCode).toBe(404);
	expect(
		(await post("/office/price-book-save", { code: "A" })).statusCode,
	).toBe(422);
	expect(await listPriceBook(deps)).toEqual([]);
});

test("an estimate from the pages: drafted, approved, sent, printed, accepted, its job opened", async () => {
	const who = await customer(deps);
	await stockPriceBook(deps);
	expect((await get("/estimates/new")).body).toContain("<textarea");
	const form = {
		...who,
		product_request_id: "",
		title: "Cedar <deck>",
		notes: "",
		valid_until: "2030-01-31",
		lines: "DECK | 2.5\nLabour | 10 | hour | 85.00 | standard | 10",
	};
	const made = await post("/office/estimate-draft", form);
	expect(made.statusCode).toBe(303);
	const url = String(made.headers.location);
	expect(url).toMatch(/^\/estimates\/[0-9a-f-]{36}$/);
	const id = url.slice("/estimates/".length);
	const seen = { estimate_id: id, version: "1", total_minor: "96625" };
	expect((await get(url)).body).toContain("966.25 CAD, tax not included");
	expect((await get(url)).body).toMatch(/Labour.*>Typed by you</s);
	expect(
		(
			await post("/office/estimate-step", {
				...seen,
				to: "approved",
				total_minor: "1",
			})
		).statusCode,
	).toBe(422);
	const act = async (action: string, over: Record<string, string>) =>
		(await post(`/office/${action}`, { ...seen, ...over })).headers.location;
	const early = await post("/office/estimate-send", {
		...seen,
		channel: "email",
	});
	expect(early.statusCode).toBe(422);
	expect(early.body).toContain(
		"An estimate that is draft cannot be sent; you approve it first.",
	);
	expect(await act("estimate-step", { to: "approved" })).toBe(url);
	expect(await act("estimate-send", { channel: "email" })).toBe(url);
	expect((await get(url)).body).toContain("waits for your release");
	expect(await act("estimate-step", { to: "accepted" })).toBeUndefined();
	/* Taken back, put in again, then sent by the owner himself. */
	expect(await act("estimate-step", { to: "approved" })).toBe(url);
	expect(await act("estimate-send", { channel: "email" })).toBe(url);
	expect(await act("estimate-sent-myself", { channel: "email" })).toBe(url);
	expect((await listEstimates(deps))[0]?.state).toBe("sent");
	expect(await act("estimate-step", { to: "accepted" })).toBe(url);
	const print = await get(`${url}/print`);
	expect(print.body).toContain("Tax is not included in this total.");
	expect(print.body).toContain("Cedar &lt;deck&gt;");
	expect(print.body).not.toContain("entered by the owner");
	expect(print.body).not.toContain("4.10");
	await post("/office/estimate-job", { estimate_id: id });
	expect((await listEstimates(deps))[0]?.job_id).not.toBeNull();
	expect((await get("/estimates")).body).toContain("Cedar &lt;deck&gt;");
	expect((await get("/estimates/nope")).statusCode).toBe(404);
	expect((await get(`/estimates/${who.lead_id}`)).statusCode).toBe(404);
	expect(
		(
			await post("/office/estimate-draft", {
				...form,
				lines: "Labour | 10 | hour | free | standard",
			})
		).body,
	).toContain("Line 1:");
});

test("a job from the pages: a change order, a deposit, the final invoice less it, payments and taking one back", async () => {
	const who = await customer(deps);
	const made = await post("/office/estimate-draft", {
		...who,
		product_request_id: "",
		title: "Deck <one>",
		notes: "",
		valid_until: "",
		lines: "Labour | 10 | hour | 100.00 | standard",
	});
	const estimate_id = String(made.headers.location).slice("/estimates/".length);
	const seen = { estimate_id, version: "1", total_minor: "100000" };
	await post("/office/estimate-step", { ...seen, to: "approved" });
	await post("/office/estimate-send", { ...seen, channel: "paper" });
	await post("/office/estimate-step", { ...seen, to: "accepted" });
	await post("/office/estimate-job", { estimate_id });
	const job_id = String((await listEstimates(deps))[0]?.job_id);
	expect((await get("/jobs")).body).toContain("Deck &lt;one&gt;");
	const job = `/jobs/${job_id}`;

	expect((await get(`${job}/change-order`)).body).toContain("<textarea");
	const order = await post("/office/change-order-draft", {
		job_id,
		title: "Extra step",
		lines: "Step | 1 | each | 250.00 | standard",
	});
	const orderUrl = String(order.headers.location);
	expect(orderUrl).toMatch(/^\/change-orders\/[0-9a-f-]{36}$/);
	const order_id = orderUrl.slice("/change-orders/".length);
	const seenOrder = { change_order_id: order_id, total_minor: "25000" };
	expect(
		(await post("/office/change-order-step", { ...seenOrder, to: "accepted" }))
			.statusCode,
	).toBe(422);
	await post("/office/change-order-step", { ...seenOrder, to: "approved" });
	await post("/office/change-order-send", { ...seenOrder, channel: "paper" });
	await post("/office/change-order-step", { ...seenOrder, to: "accepted" });
	expect((await get(`${orderUrl}/print`)).body).toContain("250.00");
	expect((await get(job)).body).toContain("Not invoiced");

	const deposit = await post("/office/invoice-deposit", {
		estimate_id,
		amount: "300",
		percent: "",
	});
	const depositUrl = String(deposit.headers.location);
	const deposit_id = depositUrl.slice("/invoices/".length);
	expect(
		(
			await post("/office/invoice-issue", {
				invoice_id: deposit_id,
				total_minor: "30000",
				due_on: "2030-12-31",
				channel: "paper",
			})
		).headers.location,
	).toBe(depositUrl);
	await post("/office/payment-record", {
		invoice_id: deposit_id,
		amount: "100",
		method: "cheque",
		received_on: "2030-01-07",
	});
	expect((await get(depositUrl)).body).toContain("Still open: 200.00 CAD");
	// R-5: a payment is recorded by its day; the stored midday is not said.
	expect((await get(depositUrl)).body).toMatch(
		/data-label="Received"[^>]*>(?:<span[^>]*>)*<time datetime="2030-01-07">Today<\/time></,
	);
	expect((await get(`${depositUrl}/print`)).body).toContain("Still open");
	expect(
		(
			await post("/office/payment-record", {
				invoice_id: deposit_id,
				amount: "100",
				method: "card",
				received_on: "2030-01-07",
			})
		).statusCode,
	).toBe(422);
	const payment_id = /name="payment_id" value="([0-9a-f-]{36})"/.exec(
		(await get(depositUrl)).body,
	)?.[1];
	await post("/office/payment-take-back", {
		payment_id: String(payment_id),
		invoice_id: deposit_id,
	});
	expect((await get(depositUrl)).body).toContain("Still open: 300.00 CAD");

	const final = await post("/office/invoice-job", {
		job_id,
		what: "everything",
		change_order_ids: order_id,
	});
	const finalUrl = String(final.headers.location);
	expect((await get(finalUrl)).body).toContain("950.00 CAD");
	expect((await get(`${finalUrl}/print`)).body).toContain(
		"Deposits already invoiced",
	);
	expect((await get(job)).body).not.toContain("Draft an invoice for");
	expect((await get("/invoices")).body).toContain("Work agreed");
});

test("invoice reminders are off, turned on by the owner's button, and say what is not set", async () => {
	expect((await get("/invoices")).body).toContain("Turn reminders on");
	expect(
		(await post("/office/invoice-reminders", { on: "yes" })).statusCode,
	).toBe(303);
	const { body } = await get("/invoices");
	expect(body).toContain("Turn reminders off");
	expect(body).toContain("the number of reminders per invoice");
});

test("the supplier desk from the pages: a supplier, a request sent, their words agreed, a delivery", async () => {
	const made = await post("/office/supplier-save", {
		supplier_id: "",
		name: "Example <Lumber>",
		contact_id: "",
		phone: "",
		email: "desk@lumber.test",
		notes: "",
		active: "yes",
	});
	const url = String(made.headers.location);
	expect(url).toMatch(/^\/suppliers\/[0-9a-f-]{36}$/);
	const supplier_id = url.slice("/suppliers/".length);
	expect((await get("/suppliers")).body).toContain("Example &lt;Lumber&gt;");
	expect((await get(`${url}/request`)).body).toContain("<textarea");
	expect((await get(`${url}/words`)).body).toContain("<textarea");
	await post("/office/purchase-draft", {
		supplier_id,
		job_id: "",
		items: "20 boards\r\n2 boxes screws",
		needed_by: "",
	});
	const body = (await get(url)).body;
	const request = /name="purchase_request_id" value="([0-9a-f-]{36})"/.exec(
		body,
	)?.[1];
	expect(
		(
			await post("/office/purchase-send", {
				purchase_request_id: String(request),
				number: "1",
				supplier_id,
				channel: "email",
			})
		).headers.location,
	).toBe(url);
	await post("/office/supplier-words", {
		supplier_id,
		job_id: "",
		purchase_request_id: String(request),
		call_task_id: "",
		kind: "price_change",
		said: "Boards go up to $14.00 next week",
		amount: "14",
	});
	const record = /name="supplier_record_id" value="([0-9a-f-]{36})"/.exec(
		(await get(url)).body,
	)?.[1];
	await post("/office/supplier-settle", {
		supplier_record_id: String(record),
		supplier_id,
		agree: "no",
	});
	await post("/office/delivery-plan", {
		supplier_id,
		job_id: "",
		purchase_request_id: "",
		items: "Boards",
		day: "2030-02-01",
		from: "08:00",
		to: "12:00",
	});
	const after = (await get(url)).body;
	for (const shown of ["14.00 CAD", "Refused", "Expected", "Arrived"])
		expect(after).toContain(shown);
	expect((await get("/suppliers/nope")).statusCode).toBe(404);
});
