// Home > Setup (D-164): the checklist, reading a fictional website, and each fact's Accept or
// Reject, through the onboard port; the Home page shows one line until setup is complete.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FakeWebsite } from "../../../src/adapters/website/fake.js";
import { onboardPort } from "../../../src/cli/onboard_port.js";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import {
	CONTACT_WORDS,
	HOME_WITH_DATA,
} from "../../unit/onboarding/fixtures.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import {
	buildFixtureLogin,
	GOOD_AUTH,
	OWN_ORIGIN,
	XSS_SCRIPT,
} from "./support.js";
import { watchWords } from "./words_watch.js";

const watch = watchWords(3);
const SITE = "https://www.birchline.example.com/";

let deps: TestDeps;
let app: FastifyInstance;
let dir: string;
let file: string;

async function build(website: FakeWebsite | undefined) {
	app = buildAdminApp({
		services: deps,
		login: await buildFixtureLogin(),
		onboard: onboardPort({ services: deps, file, website }),
	});
	watch(app);
	await app.ready();
}

beforeEach(async () => {
	dir = mkdtempSync(join(tmpdir(), "admin-setup-"));
	file = join(dir, "business.yaml");
	writeFileSync(file, "# fictional\nbusiness: {}\n");
	deps = await createTestDeps();
});
afterEach(async () => {
	await app.close();
	await deps.close();
	rmSync(dir, { recursive: true, force: true });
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

const site = () =>
	new FakeWebsite({
		[SITE]: {
			html: HOME_WITH_DATA.replace(
				"Every job comes with",
				`${XSS_SCRIPT} Every job comes with`,
			),
		},
		[`${SITE}contact-us`]: { html: CONTACT_WORDS },
	});

describe("the setup page", () => {
	test("Home shows one line until setup is done; the checklist is on Setup", async () => {
		await build(undefined);
		const home = (await get("/")).body;
		expect(home).toContain("Setup: 0 of 6 steps done.");
		expect(home).toContain('href="/setup"');
		const page = (await get("/setup")).body;
		expect(page).toContain("Checklist");
		expect(page).toContain("Reading a website is off on this computer.");
		expect(page).not.toContain('action="/setup/import"');
		const refused = await post("/setup/import", { address: SITE });
		expect(refused.statusCode).toBe(422);
		expect(refused.body).toContain("not set up on this computer");
	});

	test("read, then accept one fact and reject another; only the accepted one is written", async () => {
		await build(site());
		const read = await post("/setup/import", {
			address: "www.birchline.example.com",
		});
		expect(read.statusCode).toBe(303);
		const page = (await get("/setup")).body;
		expect(page).toContain("Birchline Builders Ltd.");
		expect(page).toContain(SITE);
		// The page's words are shown as words, never as markup.
		expect(page).not.toContain(XSS_SCRIPT);
		expect(readFileSync(file, "utf8")).toBe("# fictional\nbusiness: {}\n");

		const proposals = [
			...page.matchAll(
				/action="\/setup\/facts\/([0-9a-f-]{36})\/accept"><input type="hidden" name="path" value="([^"]+)"><input type="hidden" name="value_json" value="([^"]*)"/g,
			),
		];
		const name = proposals.find((m) => m[2] === "business.name");
		const country = proposals.find((m) => m[2] === "locale.default_country");
		if (name === undefined || country === undefined)
			throw new Error("not listed");
		const fromHtml = (s: string) =>
			s
				.replaceAll("&quot;", '"')
				.replaceAll("&#39;", "'")
				.replaceAll("&amp;", "&");
		const tampered = await post(`/setup/facts/${name[1]}/accept`, {
			path: "business.name",
			value_json: '"Someone Else"',
		});
		expect(tampered.statusCode).toBe(422);
		expect(tampered.body).toContain("changed since it was shown");

		const yes = await post(`/setup/facts/${name[1]}/accept`, {
			path: "business.name",
			value_json: fromHtml(name[3] ?? ""),
		});
		expect(yes.statusCode).toBe(200);
		expect(yes.body).toContain("after their next restart");
		const no = await post(`/setup/facts/${country[1]}/reject`, {});
		expect(no.statusCode).toBe(200);
		const text = readFileSync(file, "utf8");
		expect(text).toContain("# fictional");
		expect(text).toContain("name: Birchline Builders Ltd.");
		expect(text).not.toContain("default_country");
		expect((await get("/setup")).body).toContain("Accepted");
	});

	test("an address inside a private network is refused with plain words", async () => {
		await build(site());
		const r = await post("/setup/import", { address: "https://192.168.1.1/" });
		expect(r.statusCode).toBe(422);
		expect(r.body).toContain("not an address Gandalf reads");
	});
});
