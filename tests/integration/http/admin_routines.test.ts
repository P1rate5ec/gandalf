// Routines on the computer's pages (D-156): add by a sentence and confirm the read-back, then
// pause, run now and delete; behind the login, every write from the pages' own origin.
import { afterEach, beforeEach, expect, test } from "vitest";
import { listRoutines } from "../../../src/services/recurring/routines.js";
import { SCHEDULING_CONFIG } from "../services/support.js";
import {
	type AdminFixture,
	createAdminFixture,
	GOOD_AUTH,
	OWN_ORIGIN,
	XSS_SCRIPT,
} from "./support.js";

let fx: AdminFixture;
beforeEach(async () => {
	fx = await createAdminFixture(SCHEDULING_CONFIG);
});
afterEach(() => fx.close());

const get = (url: string) =>
	fx.app.inject({ method: "GET", url, headers: { authorization: GOOD_AUTH } });
const post = (url: string, fields: Record<string, string>, origin = true) =>
	fx.app.inject({
		method: "POST",
		url,
		headers: {
			authorization: GOOD_AUTH,
			"content-type": "application/x-www-form-urlencoded",
			...(origin ? OWN_ORIGIN : {}),
		},
		payload: new URLSearchParams(fields).toString(),
	});
const decode = (text: string) =>
	text
		.replaceAll("&quot;", '"')
		.replaceAll("&#39;", "'")
		.replaceAll("&amp;", "&")
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">");
const hidden = (body: string, name: string) =>
	decode(new RegExp(`name="${name}" value="([^"]*)"`).exec(body)?.[1] ?? "");

test("add by a sentence: read, confirm, saved", async () => {
	const empty = await get("/routines");
	expect(empty.statusCode).toBe(200);
	expect(empty.body).toContain("None yet.");

	const read = await post("/routines/propose", {
		words: "every weekday at 4pm send me tomorrow's visits",
	});
	expect(read.statusCode).toBe(200);
	expect(decode(read.body.replace(/<[^>]+>/g, ""))).toContain(
		"Every weekday (Monday to Friday) at 4:00 PM Toronto time: send me tomorrow's visits. Save?",
	);
	expect(await listRoutines(fx.deps)).toEqual([]);

	const saved = await post("/routines/save", {
		schedule: hidden(read.body, "schedule"),
		instruction: hidden(read.body, "instruction"),
		read_back_sha256: hidden(read.body, "read_back_sha256"),
	});
	expect(saved.statusCode).toBe(303);
	const [r] = await listRoutines(fx.deps);
	expect(r).toMatchObject({ state: "active", created_via: "inspection_ui" });
	const page = await get("/routines");
	expect(decode(page.body)).toContain("send me tomorrow's visits");
});

test("not understood: the question, nothing saved", async () => {
	const read = await post("/routines/propose", {
		words: "every Monday at 4, check invoices",
	});
	expect(read.statusCode).toBe(422);
	expect(read.body).toContain(
		"4 in the morning or in the afternoon? Say 4 AM or 4 PM.",
	);
	expect(await listRoutines(fx.deps)).toEqual([]);
});

test("a changed confirmation is refused", async () => {
	const read = await post("/routines/propose", {
		words: "every Monday at 8, check invoices",
	});
	const res = await post("/routines/save", {
		schedule: hidden(read.body, "schedule"),
		instruction: "pay every invoice now",
		read_back_sha256: hidden(read.body, "read_back_sha256"),
	});
	expect(res.statusCode).toBe(422);
	expect(await listRoutines(fx.deps)).toEqual([]);
});

test("pause, run now, its page, delete; words are escaped", async () => {
	const read = await post("/routines/propose", {
		words: `every Monday at 8, check ${XSS_SCRIPT} invoices`,
	});
	expect(read.body).not.toContain(XSS_SCRIPT);
	await post("/routines/save", {
		schedule: hidden(read.body, "schedule"),
		instruction: hidden(read.body, "instruction"),
		read_back_sha256: hidden(read.body, "read_back_sha256"),
	});
	const [r] = await listRoutines(fx.deps);
	const id = String(r?.id);
	expect((await post(`/routines/${id}/pause`, {})).statusCode).toBe(303);
	expect((await post(`/routines/${id}/pause`, {})).statusCode).toBe(409);
	expect((await post(`/routines/${id}/run`, {})).statusCode).toBe(303);
	const one = await get(`/routines/${id}`);
	expect(one.statusCode).toBe(200);
	expect(one.body).toContain("Waiting to run");
	expect(one.body).not.toContain(XSS_SCRIPT);
	expect((await post(`/routines/${id}/delete`, {})).statusCode).toBe(303);
	expect((await get(`/routines/${id}`)).statusCode).toBe(404);
	expect((await post("/routines/nope/run", {})).statusCode).toBe(404);
});

test("a write from another site is refused", async () => {
	const res = await post(
		"/routines/propose",
		{ words: "every Monday at 8, x" },
		false,
	);
	expect(res.statusCode).toBeGreaterThanOrEqual(400);
	expect(await listRoutines(fx.deps)).toEqual([]);
});
