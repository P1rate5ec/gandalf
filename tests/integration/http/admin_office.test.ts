import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, test } from "vitest";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import { listEstimates } from "../../../src/services/office/estimate_views.js";
import { listPriceBook } from "../../../src/services/office/price_book.js";
import { CONFIG, customer, stockPriceBook } from "../office/support.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { buildFixtureLogin, GOOD_AUTH } from "./support.js";

let deps: TestDeps;
let app: FastifyInstance;
beforeEach(async () => {
	deps = await createTestDeps(CONFIG);
	app = buildAdminApp({ services: deps, login: await buildFixtureLogin() });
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
	expect((await get("/price-book")).body).toContain("out of use");
});

test("a bad file is refused with its rows named, and nothing is stored", async () => {
	expect((await get("/price-book/import")).body).toContain("<textarea");
	const bad = await post("/office/price-book-import", {
		csv: "code,description,unit,cost,price,currency,tax_class\r\nA,One,each,,2,CAD,standard\r\nB,Two,each,,x,CAD,standard",
	});
	expect(bad.statusCode).toBe(422);
	expect(bad.body).toContain("line 3");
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
	expect((await get(url)).body).toContain("entered by the owner");
	expect(
		(
			await post("/office/estimate-step", {
				...seen,
				to: "approved",
				total_minor: "1",
			})
		).statusCode,
	).toBe(422);
	for (const [action, over] of [
		["estimate-step", { to: "approved" }],
		["estimate-send", { channel: "email" }],
		["estimate-step", { to: "accepted" }],
	] as const)
		expect(
			(await post(`/office/${action}`, { ...seen, ...over })).headers.location,
		).toBe(url);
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
