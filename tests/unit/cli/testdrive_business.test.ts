// The test drive changes its own copy of the fiction, never the fiction itself.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { planEnvironments } from "../../../src/cli/testdrive.js";
import {
	loadTestdriveBusiness,
	testdriveCopy,
} from "../../../src/cli/testdrive_business.js";
import { parseBusinessConfig } from "../../../src/config/business.js";
import { writeFacts } from "../../../src/config/business_file.js";

test("a copy is made once, can be changed, and must stay fictional", () => {
	const dir = mkdtempSync(join(tmpdir(), "testdrive-"));
	try {
		const shipped = readFileSync("testdrive/business.yaml", "utf8");
		const copy = testdriveCopy(join(dir, "own", "business.yaml"));
		expect(readFileSync(copy, "utf8")).toBe(shipped);
		const now = new Date("2030-01-07T15:00:00Z");
		expect(
			writeFacts(
				copy,
				[{ path: "topics.financing", value: { answer: "We do not." } }],
				{ now },
			).ok,
		).toBe(true);
		expect(testdriveCopy(copy)).toBe(copy);
		expect(loadTestdriveBusiness(copy).topics.financing?.answer).toBe(
			"We do not.",
		);
		expect(readFileSync("testdrive/business.yaml", "utf8")).toBe(shipped);
		writeFileSync(copy, "business: { name: A real one }\n");
		expect(() => loadTestdriveBusiness(copy)).toThrow(/FICTIONAL/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("one person may try the site all day, also from a copy made before the limits were settings", () => {
	const dir = mkdtempSync(join(tmpdir(), "testdrive-"));
	try {
		const shipped = readFileSync("testdrive/business.yaml", "utf8");
		const old = join(dir, "business.yaml");
		writeFileSync(old, shipped.slice(0, shipped.lastIndexOf("  limits:")));
		for (const path of [old, "testdrive/business.yaml"])
			expect(loadTestdriveBusiness(path).website.limits).toMatchObject({
				forms_per_hour: 300,
				visit_lookups_per_day: 300,
			});
		expect(parseBusinessConfig({}).website.limits).toMatchObject({
			forms_per_hour: 6,
			visit_lookups_per_day: 6,
		});
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("every process of the test drive reads the same copy the owner may change", () => {
	const plan = planEnvironments(
		{ PATH: "/bin" },
		{
			token: "t",
			owner_token: "o",
			site_token: "s",
			link_secret: "l",
			user: "u",
			voice: false,
			admin: true,
		},
	);
	const file = plan.owner.OWNER_BUSINESS_CONFIG;
	expect(file).toBe("var/testdrive/business.yaml");
	for (const env of [plan.brain, plan.due, plan.owner, plan.site])
		expect(env.TESTDRIVE_BUSINESS_FILE).toBe(file);
});
