// `pnpm onboard --website` (D-164): each fact the fictional website states is shown with its page
// and words, and only a typed "yes" saves it. No network: the website is a table.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { FakeWebsite } from "../../../src/adapters/website/fake.js";
import { onboardFromWebsite } from "../../../src/cli/onboard.js";
import {
	CONTACT_WORDS,
	HOME_WITH_DATA,
} from "../../unit/onboarding/fixtures.js";
import { createTestDeps, type TestDeps } from "../services/support.js";

const SITE = "https://www.birchline.example.com/";
let dir: string;
let file: string;
let deps: TestDeps;
beforeEach(async () => {
	dir = mkdtempSync(join(tmpdir(), "onboard-cli-"));
	file = join(dir, "business.yaml");
	writeFileSync(file, "# fictional\nbusiness: {}\n");
	deps = await createTestDeps();
});
afterEach(async () => {
	await deps.close();
	rmSync(dir, { recursive: true, force: true });
});

test("shown with the page and words; yes saves exactly that, anything else saves nothing", async () => {
	const said: string[] = [];
	const answers = ["yes", "no"];
	const saved = await onboardFromWebsite({
		deps,
		file,
		client_file: false,
		print: (t) => said.push(t),
		ask: async () => answers.shift() ?? "stop",
		address: "www.birchline.example.com",
		fetcher: new FakeWebsite({
			[SITE]: { html: HOME_WITH_DATA },
			[`${SITE}contact-us`]: { html: CONTACT_WORDS },
		}),
	});
	expect(saved).toBe(1);
	const all = said.join("\n");
	expect(all).toContain('The website says: "name: Birchline Builders Ltd."');
	expect(all).toContain(`on ${SITE}`);
	expect(all).toContain("stays unknown");
	const text = readFileSync(file, "utf8");
	expect(text).toContain("# fictional");
	expect(text).toContain("name: Birchline Builders Ltd.");
	expect(text).not.toContain("default_country");
});

test("an address that leads nowhere public reads nothing and changes nothing", async () => {
	const said: string[] = [];
	const website = new FakeWebsite({});
	const saved = await onboardFromWebsite({
		deps,
		file,
		client_file: false,
		print: (t) => said.push(t),
		ask: async () => "yes",
		address: "https://10.0.0.1/",
		fetcher: website,
	});
	expect(saved).toBe(0);
	expect(website.asked).toEqual([]);
	expect(said.join("\n")).toContain("Nothing was read.");
	expect(readFileSync(file, "utf8")).toBe("# fictional\nbusiness: {}\n");
});
