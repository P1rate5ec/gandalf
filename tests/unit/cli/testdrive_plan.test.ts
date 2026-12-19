// The processes of `pnpm testdrive` get only what they need.
import { describe, expect, test } from "vitest";
import { phoneHelp, planEnvironments } from "../../../src/cli/testdrive.js";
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

	test("no secret the code knows reaches a child, but the model key its three", () => {
		const made = given(SECRET_KEYS);
		expect(SECRET_KEYS.length).toBeGreaterThan(8);
		for (const name of SECRET_KEYS)
			expect(reached(made, name), name).toEqual(
				name === "ANTHROPIC_API_KEY" ? ["brain", "owner", "phone_api"] : [],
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
			"DELIVERY_ALLOW_LIST",
			"OWNER_ALERT_TO",
			"ANTHROPIC_BASE_URL",
		];
		const made = given(names);
		for (const name of names) expect(reached(made, name), name).toEqual([]);
		expect(
			reached(given(["ANTHROPIC_BASE_URL"], true), "ANTHROPIC_BASE_URL"),
		).toEqual(["brain", "owner", "phone_api"]);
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
		expect(reached(made, "PATH")).toHaveLength(8);
		expect(reached(made, "HOME")).toHaveLength(8);
		expect(reached(made, "ADMIN_LOGIN_FILE")).toEqual(["admin"]);
		expect(reached(made, "REPLY_JUDGE_MODEL")).toEqual(["brain"]);
		expect(reached(made, "VOICEBOX_VOICE")).toEqual(["voice"]);
		expect(reached(made, "OWNER_AGENT_WORKSPACE")).toEqual([
			"owner",
			"phone_api",
		]);
		expect(reached(made, "OWNER_BRIEFING_AT")).toEqual(["owner"]);
	});
});

// The phone API (2026-12-12): the owner world's, its own port, no page token, no link to the brain.
describe("the phone API's process in the test drive", () => {
	test("has the owner's database and its own port, and no token of another process", () => {
		expect(plan.phone_api.PHONE_API_PORT).toBe("4340");
		expect(plan.phone_api.OWNER_DATABASE_URL).toBe(
			plan.owner.OWNER_DATABASE_URL,
		);
		expect(plan.phone_api.DATABASE_URL).toBeUndefined();
		expect(plan.phone_api.OWNER_API_TOKEN).toBeUndefined();
		for (const value of ["brain-token", "owner-token", "site-token", "stray"])
			expect(Object.values(plan.phone_api)).not.toContain(value);
	});
	test("listens where the owner says, and on this machine otherwise", () => {
		expect(plan.phone_api.PHONE_API_HOST).toBeUndefined();
		expect(
			planEnvironments({ PHONE_API_HOST: "192.168.1.20" }, OPTIONS).phone_api
				.PHONE_API_HOST,
		).toBe("192.168.1.20");
	});
	test("the phone's voice uses the voice box only when the test drive runs one", () => {
		expect(
			planEnvironments({}, { ...OPTIONS, voice: true }).phone_api.PHONE_VOICE,
		).toBe("voicebox");
		expect(
			planEnvironments({}, { ...OPTIONS, voice: true }).phone_api.VOICEBOX_PORT,
		).toBe("4399");
		expect(
			planEnvironments({}, { ...OPTIONS, voice: false }).phone_api.PHONE_VOICE,
		).toBeUndefined();
	});
	test("the owner's Pair a phone button uses the phone API's address", () => {
		expect(plan.owner.PHONE_API_PUBLIC_URL).toBe("http://127.0.0.1:4340/m/v1");
		expect(
			planEnvironments({ PHONE_API_HOST: "192.168.1.20" }, OPTIONS).owner
				.PHONE_API_PUBLIC_URL,
		).toBe("http://192.168.1.20:4340/m/v1");
		expect(
			planEnvironments(
				{ PHONE_API_PUBLIC_URL: "https://mac.tail1234.ts.net/m/v1" },
				OPTIONS,
			).owner.PHONE_API_PUBLIC_URL,
		).toBe("https://mac.tail1234.ts.net/m/v1");
	});
	test("the help prints the command to pair, never a code", () => {
		const help = phoneHelp(
			"127.0.0.1",
			"postgres://u@127.0.0.1:54329/gandalf_testdrive",
		);
		expect(help).toContain("pnpm phone:pair --url http://127.0.0.1:4340/m/v1");
		expect(help).toContain(
			"OWNER_DATABASE_URL=postgres://u@127.0.0.1:54329/gandalf_testdrive",
		);
	});
});
