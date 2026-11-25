import { describe, expect, test } from "vitest";
import { ownerServerSettings } from "../../../src/cli/owner_server.js";
import { EnvError, loadEnv } from "../../../src/config/env.js";
import { ownerSwitchProblems } from "../../../src/owner/switches.js";

const problems = (run: () => unknown): readonly string[] => {
	try {
		run();
		return [];
	} catch (error) {
		if (error instanceof EnvError) return error.problems;
		throw error;
	}
};

describe("a switch given a bad value says what it accepts, and never the value", () => {
	test.each([
		["CARRIER_VOICE", "on or off"],
		["DELIVERY_FOLLOW_UPS", "on or off"],
		["SITE_BEHIND_PROXY", "on or off"],
		["OWNER_ALERT_CHANNEL", "sms or whatsapp"],
		["LLM_PROVIDER", "scripted, anthropic or openai_compatible"],
	])("%s", (name, accepts) => {
		expect(problems(() => loadEnv({ [name]: "true-ish" }))).toEqual([
			`${name} has an invalid value: it accepts ${accepts}`,
		]);
	});
	test.each([
		["OWNER_AGENT_SHELL", "sandbox"],
		["OWNER_AGENT_BROWSER", "chrome"],
		["OWNER_AGENT_COMPUTER", "mac"],
		["OWNER_AGENT_SKILL_SEARCH", "github"],
		["OWNER_STOCK_DESCRIBER", "anthropic"],
	])("the assistant's %s", (name, accepts) => {
		const line = `${name} has an invalid value: it accepts ${accepts} or off`;
		expect(ownerSwitchProblems({ [name]: "on" })).toEqual([line]);
		expect(problems(() => ownerServerSettings({ [name]: "on" }))).toContain(
			line,
		);
		for (const good of [accepts, "off", "", undefined])
			expect(ownerSwitchProblems({ [name]: good })).toEqual([]);
	});
});
