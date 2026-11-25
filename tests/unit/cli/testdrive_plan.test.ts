// The processes of `pnpm testdrive` get only what they need.
import { describe, expect, test } from "vitest";
import { planEnvironments } from "../../../src/cli/testdrive.js";

const plan = planEnvironments(
	{
		ANTHROPIC_API_KEY: "model-key",
		BRAIN_API_TOKEN: "stray",
		BRAIN_SITE_TOKEN: "stray",
		SITE_LINK_SECRET: "stray",
	},
	{
		token: "brain-token",
		owner_token: "owner-token",
		site_token: "site-token",
		link_secret: "link-secret",
		user: "u",
		voice: true,
		admin: true,
	},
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
