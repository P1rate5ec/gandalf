// The processes of `pnpm testdrive` get only what they need.
import { describe, expect, test } from "vitest";
import { planEnvironments } from "../../../src/cli/testdrive.js";
import { SECRET_KEYS } from "../../../src/config/env.js";

const OPTIONS = {
	token: "brain-token",
	owner_token: "owner-token",
	site_token: "site-token",
	link_secret: "link-secret",
	user: "u",
	voice: true,
	admin: true,
};
const plan = planEnvironments(
	{
		ANTHROPIC_API_KEY: "model-key",
		BRAIN_API_TOKEN: "stray",
		BRAIN_SITE_TOKEN: "stray",
		SITE_LINK_SECRET: "stray",
	},
	OPTIONS,
);

describe("the website's process in the test drive", () => {
	test("has its own token and no other", () => {
		expect(plan.site.BRAIN_SITE_TOKEN).toBe("site-token");
		expect(plan.site.SITE_PORT).toBe("4330");
		expect(plan.site.TESTDRIVE).toBe("1");
		expect(plan.site.DATABASE_MIGRATE).toBe("off");
		for (const value of ["brain-token", "owner-token", "model-key", "stray"])
			expect(Object.values(plan.site)).not.toContain(value);
	});
	test("its token reaches the brain and nobody else", () => {
		expect(plan.brain.BRAIN_SITE_TOKEN).toBe("site-token");
		for (const other of [
			plan.phone,
			plan.admin,
			plan.due,
			plan.voice,
			plan.owner,
		])
			expect(Object.values(other)).not.toContain("site-token");
	});
	test("the booking-link key goes to who writes or checks links", () => {
		for (const env of [plan.site, plan.due, plan.admin, plan.owner])
			expect(env.SITE_LINK_SECRET).toBe("link-secret");
		for (const env of [plan.brain, plan.phone, plan.voice])
			expect(env.SITE_LINK_SECRET).toBeUndefined();
	});
});

// L1 (review of 2026-11-24): the inspection pages read what the other processes read.
test("the inspection's process has the test drive's business file and its own folders", () => {
	expect(plan.admin.ADMIN_BUSINESS_CONFIG).toBe(
		plan.owner.OWNER_BUSINESS_CONFIG,
	);
	expect(plan.admin.ADMIN_BUSINESS_CONFIG).toBe(
		plan.site.TESTDRIVE_BUSINESS_FILE,
	);
	expect(plan.admin.PHOTO_DIR).toBe(plan.site.PHOTO_DIR);
	expect(plan.admin.RESALE_DIR).toBe(plan.owner.RESALE_DIR);
	expect(plan.admin.JOB_PHOTO_DIR).toBe("var/testdrive/job_photos");
});

// M10 (review of 2026-11-24): a child gets exact names of the shell, never a copy of it.
describe("what the shell holds", () => {
	const given = (names: readonly string[], stand_in = false) =>
		planEnvironments(
			{
				...Object.fromEntries(names.map((name) => [name, `shell-${name}`])),
				...(stand_in ? { TESTDRIVE_STAND_IN: "1" } : {}),
			},
			OPTIONS,
		);
	const reached = (
		made: ReturnType<typeof planEnvironments>,
		name: string,
	): string[] =>
		Object.entries(made)
			.filter(([, env]) => Object.values(env).includes(`shell-${name}`))
			.map(([child]) => child)
			.sort();

	test("no secret the code knows reaches a child, but the model key its two", () => {
		const made = given(SECRET_KEYS);
		expect(SECRET_KEYS.length).toBeGreaterThan(8);
		for (const name of SECRET_KEYS)
			expect(reached(made, name), name).toEqual(
				name === "ANTHROPIC_API_KEY" ? ["brain", "owner"] : [],
			);
	});
	test("nor one it does not know, nor a switch of real sending", () => {
		const names = [
			"GITHUB_TOKEN",
			"AWS_SECRET_ACCESS_KEY",
			"OPENAI_API_KEY",
			"SOME_FUTURE_SECRET",
			"OWNER_API_TOKEN",
			"OWNER_DATABASE_URL",
			"PGPASSWORD",
			"CARRIER_VOICE",
			"DELIVERY_OWNER_ALERTS",
			"DELIVERY_CALL_NOTES",
			"DELIVERY_ALLOW_LIST",
			"OWNER_ALERT_TO",
			"ANTHROPIC_BASE_URL",
		];
		const made = given(names);
		for (const name of names) expect(reached(made, name), name).toEqual([]);
		expect(
			reached(given(["ANTHROPIC_BASE_URL"], true), "ANTHROPIC_BASE_URL"),
		).toEqual(["brain", "owner"]);
	});
	test("what a child needs it has", () => {
		const made = given([
			"PATH",
			"HOME",
			"ADMIN_LOGIN_FILE",
			"REPLY_JUDGE_MODEL",
			"VOICEBOX_VOICE",
			"OWNER_AGENT_WORKSPACE",
			"OWNER_BRIEFING_AT",
		]);
		expect(reached(made, "PATH")).toHaveLength(7);
		expect(reached(made, "HOME")).toHaveLength(7);
		expect(reached(made, "ADMIN_LOGIN_FILE")).toEqual(["admin"]);
		expect(reached(made, "REPLY_JUDGE_MODEL")).toEqual(["brain"]);
		expect(reached(made, "VOICEBOX_VOICE")).toEqual(["voice"]);
		expect(reached(made, "OWNER_AGENT_WORKSPACE")).toEqual(["owner"]);
		expect(reached(made, "OWNER_BRIEFING_AT")).toEqual(["owner"]);
	});
});
