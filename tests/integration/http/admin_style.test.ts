// Settings > Your writing style (D-155): seen, set, switched, tried, taught and reset from the
// inspection pages, through the style port; nothing of a message is kept or shown.
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { stylePort } from "../../../src/cli/style_port.js";
import { writingStyleObservations } from "../../../src/db/schema.js";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import { overridesFromForm } from "../../../src/http/admin/routes_style.js";
import { readStyle } from "../../../src/services/owner/style.js";
import {
	createTestDeps,
	TEST_CARD,
	type TestDeps,
} from "../services/support.js";
import {
	buildFixtureLogin,
	GOOD_AUTH,
	OWN_ORIGIN,
	XSS_SCRIPT,
} from "./support.js";
import { watchWords } from "./words_watch.js";

const watch = watchWords(5);

let deps: TestDeps;
let app: FastifyInstance;
beforeEach(async () => {
	deps = await createTestDeps();
	app = buildAdminApp({
		services: deps,
		login: await buildFixtureLogin(),
		style: stylePort(deps),
	});
	watch(app);
	await app.ready();
});
afterEach(async () => {
	await app.close();
	await deps.close();
});
const headers = { authorization: GOOD_AUTH };
const get = (url: string) => app.inject({ method: "GET", url, headers });
const post = (url: string, body: Record<string, string>) =>
	app.inject({
		method: "POST",
		url,
		headers: {
			...headers,
			...OWN_ORIGIN,
			"sec-fetch-site": "same-origin",
			"content-type": "application/x-www-form-urlencoded",
		},
		payload: new URLSearchParams(body).toString(),
	});

describe("the writing style page", () => {
	test("listed under Settings; off and empty at first", async () => {
		expect((await get("/settings")).body).toContain('href="/settings/style"');
		const page = await get("/settings/style");
		expect(page.statusCode).toBe(200);
		expect(page.body).toContain("Your writing style");
		expect(page.body).toContain("<b>Off</b>");
		expect(page.body).toContain("Not learned yet");
	});

	test("switch, settings, samples and reset, each kept by the port", async () => {
		expect((await post("/settings/style/switch", { on: "1" })).statusCode).toBe(
			303,
		);
		expect((await readStyle(deps)).enabled).toBe(true);
		const saved = await post("/settings/style/save", {
			greeting: "Hey {name},",
			sign_off: "none",
			formality: "casual",
			length: "",
			emoji: "",
			phrases: "no worries, sounds good",
			avoid: "",
		});
		expect(saved.statusCode).toBe(303);
		expect((await readStyle(deps)).overrides).toEqual({
			greeting: "Hey {name},",
			sign_off: null,
			formality: "casual",
			phrases: ["no worries", "sounds good"],
		});
		const bad = await post("/settings/style/save", {
			sign_off: "Call 416 555 0101",
		});
		expect(bad.statusCode).toBe(422);
		expect(bad.body).toContain("no numbers");
		for (const text of [
			"Hey Sam, all good. Thanks!",
			"Hey Jo, done today. Thanks!",
			"Hey Lee, on our way. Thanks!",
		])
			expect((await post("/settings/style/sample", { text })).statusCode).toBe(
				303,
			);
		const page = (await get("/settings/style")).body;
		expect(page).toContain("3 pasted");
		expect(page).not.toMatch(/Sam|Lee\b/);
		expect((await post("/settings/style/reset", {})).statusCode).toBe(422);
		expect(
			(await post("/settings/style/reset", { confirm: "yes" })).statusCode,
		).toBe(303);
		expect(await deps.db.select().from(writingStyleObservations)).toHaveLength(
			0,
		);
		expect((await readStyle(deps)).overrides).toEqual({});
	});

	test("try it shows before and after, escaped, and keeps nothing", async () => {
		await post("/settings/style/save", {
			greeting: "Hey {name},",
			sign_off: "Thanks!",
		});
		const tried = await post("/settings/style/preview", {
			text: `Your visit is on Tuesday. ${XSS_SCRIPT}`,
			channel: "sms",
		});
		expect(tried.statusCode).toBe(200);
		expect(tried.body).toContain("Hey Sam, your visit is on Tuesday.");
		expect(tried.body).not.toContain(XSS_SCRIPT);
		expect(tried.body).toContain("Your style is off");
		expect(
			(await post("/settings/style/preview", { text: `card ${TEST_CARD}` }))
				.statusCode,
		).toBe(422);
	});

	test("without the port the page says so and takes no answer", async () => {
		const bare = buildAdminApp({
			services: deps,
			login: await buildFixtureLogin(),
		});
		await bare.ready();
		const page = await bare.inject({
			method: "GET",
			url: "/settings/style",
			headers,
		});
		expect(page.body).toContain("Not here");
		await bare.close();
	});

	test("the form's empty boxes are learned, none is none", () => {
		expect(
			overridesFromForm({
				greeting: " none ",
				avoid: "kindly, , regarding",
				emoji: "",
			}),
		).toEqual({
			greeting: null,
			avoid: ["kindly", "regarding"],
		});
	});
});
