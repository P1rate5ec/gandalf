import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	buyingLimits,
	buyLeads,
	outboundMessages,
	productRequests,
	products,
	resaleConversations,
	stockItems,
	stockPhotos,
	stockSales,
} from "../../../src/db/schema.js";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import { JPEG } from "../../support/photos.js";
import {
	createResaleWorld,
	type ResaleWorld,
	stocked,
} from "../resale/support.js";
import { claimsAboutSending } from "./page_claims.js";
import {
	buildFixtureLogin,
	GOOD_AUTH,
	XSS_IMG,
	XSS_SCRIPT,
} from "./support.js";
import { watchWords } from "./words_watch.js";

const watch = watchWords(15);

/* The resale pages: behind the login, same-origin writes, and nothing a record says can run. */

let w: ResaleWorld;
let app: FastifyInstance;
beforeEach(async () => {
	w = await createResaleWorld();
	app = buildAdminApp({
		services: w.deps,
		login: await buildFixtureLogin(),
		...(w.deps.photos === undefined
			? {}
			: { resale: { photos: w.deps.photos } }),
	});
	watch(app);
	await app.ready();
});
afterEach(async () => {
	await app.close();
	await w.close();
});

const headers = { authorization: GOOD_AUTH };
const get = (url: string) => app.inject({ method: "GET", url, headers });
const post = (
	action: string,
	fields: Record<string, string>,
	extra: Record<string, string> = {},
) =>
	app.inject({
		method: "POST",
		url: `/resale/${action}`,
		headers: {
			...headers,
			"content-type": "application/x-www-form-urlencoded",
			"sec-fetch-site": "same-origin",
			...extra,
		},
		payload: new URLSearchParams(fields).toString(),
	});
async function upload(
	item_id: string,
	bytes: Uint8Array,
	extra: Record<string, string> = {},
) {
	const form = new FormData();
	form.set("item_id", item_id);
	form.set("photo", new Blob([new Uint8Array(bytes)]), "../../evil.html");
	const request = new Request("http://x/", { method: "POST", body: form });
	return app.inject({
		method: "POST",
		url: "/resale/photo",
		headers: {
			...headers,
			"sec-fetch-site": "same-origin",
			"content-type": request.headers.get("content-type") ?? "",
			...extra,
		},
		payload: Buffer.from(await request.arrayBuffer()),
	});
}

const PAGES = [
	"/resale",
	"/resale/stock",
	"/resale/inquiries",
	"/resale/buying",
	"/resale/sales",
];

describe("the walls", () => {
	test("every page and action needs the login; a cross-site write is refused", async () => {
		for (const url of [...PAGES, "/resale/stock/x", "/resale/photos/x"])
			expect((await app.inject({ method: "GET", url })).statusCode, url).toBe(
				401,
			);
		expect(
			(await app.inject({ method: "POST", url: "/resale/intake" })).statusCode,
		).toBe(401);
		expect(
			(
				await post(
					"intake",
					{ owner_words: "x" },
					{ "sec-fetch-site": "cross-site" },
				)
			).statusCode,
		).toBe(403);
		expect(
			(await upload("x", JPEG, { "sec-fetch-site": "cross-site" })).statusCode,
		).toBe(403);
		expect((await post("nothing", {})).statusCode).toBe(404);
		expect(
			(await post("intake", { owner_words: "x", state: "available" }))
				.statusCode,
		).toBe(422);
		expect(await w.deps.db.select().from(stockItems)).toEqual([]);
	});

	test("what a buyer or a proposal says is text on the page", async () => {
		const { sku } = await stocked(w);
		await post("inquiry", {
			sku,
			channel: "pasted",
			text: `${XSS_SCRIPT} ${XSS_IMG}`,
			offer_minor: "",
			offer_for: "each",
			quantity: "1",
		});
		const [row] = await w.deps.db.select().from(resaleConversations);
		const [item] = await w.deps.db
			.insert(stockItems)
			.values({
				ownerWords: XSS_SCRIPT,
				proposal: { title: XSS_IMG, questions: [XSS_SCRIPT] },
				createdAt: w.deps.clock.now(),
				updatedAt: w.deps.clock.now(),
			})
			.returning();
		for (const url of [
			...PAGES,
			`/resale/inquiries/${row?.id}`,
			`/resale/stock/${item?.id}`,
		]) {
			const page = await get(url);
			expect(page.statusCode, url).toBe(200);
			expect(page.body, url).not.toMatch(/<script|<img src=x/);
		}
		expect((await get("/resale/inquiries/nope")).statusCode).toBe(404);
		expect((await get("/resale/stock/nope")).statusCode).toBe(404);
	});
});

describe("photos", () => {
	test("are stored under a random name and served as the type their bytes are, unable to run", async () => {
		const made = await post("intake", { owner_words: "an oak chair" });
		expect(made.statusCode).toBe(303);
		const item_id = String(made.headers.location).split("/").at(-1) ?? "";
		expect((await upload(item_id, JPEG)).headers.location).toBe(
			`/resale/stock/${item_id}`,
		);
		const [photo] = await w.deps.db.select().from(stockPhotos);
		expect(photo?.storedName).toMatch(/^[0-9a-f]+\.jpg$/);
		const served = await get(`/resale/photos/${photo?.id}`);
		expect(served.headers["content-type"]).toBe("image/jpeg");
		expect(served.headers["x-content-type-options"]).toBe("nosniff");
		expect(served.headers["content-security-policy"]).toContain("sandbox");
		expect(served.rawPayload.equals(Buffer.from(JPEG))).toBe(true);
		const page = await get(`/resale/stock/${item_id}`);
		expect(page.headers["content-security-policy"]).toMatch(
			/default-src 'none'.*img-src 'self'$/,
		);
		expect(
			(await get("/resale/stock")).headers["content-security-policy"],
		).not.toContain("img-src");
		expect(
			(await upload(item_id, Buffer.from("<html><script>1</script>")))
				.statusCode,
		).toBe(422);
		expect((await upload(item_id, new Uint8Array(0))).statusCode).toBe(422);
		expect((await upload("nope", JPEG)).statusCode).toBe(404);
		expect(
			(await upload(item_id, new Uint8Array(9 * 1024 * 1024))).statusCode,
		).toBeGreaterThanOrEqual(400);
		expect(await w.deps.db.select().from(stockPhotos)).toHaveLength(1);
	});
});

test("from a proposal to a sale and a return, each step the owner's post", async () => {
	const made = await post("intake", { owner_words: "an oak chair" });
	const item_id = String(made.headers.location).split("/").at(-1) ?? "";
	expect(await w.deps.db.select().from(products)).toEqual([]);
	const confirm = {
		item_id,
		title: "Oak chair",
		category: "furniture",
		quantity: "2",
		list_price_minor: "12000",
		unit_cost_minor: "4321",
	};
	expect(
		(await post("confirm", { ...confirm, quantity: "two" })).statusCode,
	).toBe(422);
	expect((await post("confirm", confirm)).statusCode).toBe(303);
	const [product] = await w.deps.db.select().from(products);
	expect(
		(
			await post("facts", {
				item_id,
				title: "Oak chair",
				location: "Bay 3",
				list_price_minor: "12000",
				unit_cost_minor: "4321",
			})
		).statusCode,
	).toBe(303);
	expect(
		(await post("listing-draft", { item_id, channel: "marketplace" }))
			.statusCode,
	).toBe(303);
	expect((await get(`/resale/stock/${item_id}`)).body).toContain("Listings");

	await post("inquiry", {
		sku: product?.sku ?? "",
		channel: "email",
		from: "pat@example.test",
		text: "is it there?",
		offer_for: "each",
		quantity: "1",
	});
	const [conversation] = await w.deps.db.select().from(resaleConversations);
	const conversation_id = conversation?.id ?? "";
	expect((await get("/resale/inquiries")).body).not.toContain(
		"pat@example.test",
	);
	expect(
		(
			await post("agreement", {
				conversation_id,
				quantity: "1",
				unit_price_minor: "11000",
			})
		).statusCode,
	).toBe(303);
	const [request] = await w.deps.db.select().from(productRequests);
	const product_request_id = request?.id ?? "";
	// R-4: the example stands in the box's name; an empty box looks empty.
	const asked = (await get("/resale/inquiries")).body;
	expect(asked).toContain(
		"Held until, with its zone, such as 2026-11-24T10:00-05:00",
	);
	expect(asked).not.toMatch(/placeholder="[^"]*\dT\d/);
	expect(
		(
			await post("request-approve", {
				product_request_id,
				hold_until: "tomorrow",
			})
		).statusCode,
	).toBe(422);
	expect(
		(
			await post("request-approve", {
				product_request_id,
				hold_until: "2030-01-09T15:00:00Z",
			})
		).statusCode,
	).toBe(303);
	expect((await get("/resale")).body).toContain("Ends soon");
	const sale = {
		item_id,
		quantity: "1",
		unit_price_minor: "11000",
		payment_method: "cash",
		product_request_id,
	};
	expect(
		(await post("sale", { ...sale, payment_method: "4111" })).statusCode,
	).toBe(422);
	expect((await post("sale", sale)).statusCode).toBe(303);
	const [sold] = await w.deps.db.select().from(stockSales);
	expect((await get("/resale/sales")).body).toContain("66.79 CAD");
	expect(
		(
			await post("return", {
				sale_id: sold?.id ?? "",
				quantity: "1",
				refund_minor: "12430",
				reason: "faulty",
			})
		).statusCode,
	).toBe(303);
	expect(
		(await post("change", { item_id, change: "restock", quantity: "1" }))
			.statusCode,
	).toBe(303);
	const [item] = await w.deps.db
		.select()
		.from(stockItems)
		.where(eq(stockItems.id, item_id));
	expect(item).toMatchObject({
		quantityOnHand: 2,
		quantityReturned: 0,
		location: "Bay 3",
	});
	for (const message of await w.deps.db.select().from(outboundMessages))
		expect(message.status).toBe("pending_approval");
	/* A reply may go out once it is approved, so no page says that none is sent. */
	const inquiry = (await get(`/resale/inquiries/${conversation_id}`)).body;
	expect(inquiry).toMatch(/Reply <span class="pill pill-flag">Draft<\/span>/);
	for (const url of [
		...PAGES,
		`/resale/inquiries/${conversation_id}`,
		`/resale/stock/${item_id}`,
	])
		expect(claimsAboutSending((await get(url)).body), url).toEqual([]);
});

test("buying: goods, limits, a judgement, a purchase", async () => {
	await post("limits-draft", {
		currency: "CAD",
		category: "furniture",
		maximum_unit_minor: "5000",
		opening_bps: "6000",
		maximum_quantity: "4",
	});
	expect((await post("limits-activate", { version: "1" })).statusCode).toBe(
		303,
	);
	expect((await w.deps.db.select().from(buyingLimits))[0]?.status).toBe(
		"active",
	);
	await post("buy-lead", {
		description: "two chairs",
		category: "furniture",
		quantity: "2",
		asking_unit_minor: "4000",
	});
	const [lead] = await w.deps.db.select().from(buyLeads);
	const buy_lead_id = lead?.id ?? "";
	expect((await post("buy-judge", { buy_lead_id })).statusCode).toBe(303);
	expect((await get("/resale/buying")).body).toContain("$30.00 CAD each");
	expect(
		(
			await post("purchase", {
				buy_lead_id,
				quantity: "2",
				unit_cost_minor: "3500",
			})
		).headers.location,
	).toMatch(/^\/resale\/stock\//);
	expect((await post("buy-judge", { buy_lead_id })).statusCode).toBe(422);
	expect((await post("limits-off", {})).statusCode).toBe(303);
});
