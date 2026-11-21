// pnpm preflight, check 5: which facts a real call needs are still unknown. The list is derived
// from the schema of src/config/business.ts and docs/decisions/open_questions.md (Q-01, Q-04
// and Q-12 gate a real call; Q-02, Q-03 and Q-06 run on safe defaults). Only paths are
// reported, never a configured value.
import { describe, expect, test } from "vitest";
import { parseBusinessConfig } from "../../../../src/config/business.js";
import {
	businessNotLoaded,
	decideAppointments,
	decideBusinessFacts,
} from "../../../../src/services/preflight/checks_business.js";

const SENTINEL = "ZZ-sentinel-9f3c1e77aa";
const EMPTY = parseBusinessConfig({});
const FULL = parseBusinessConfig({
	business: { name: `${SENTINEL} Construction` },
	locale: { timezone: "America/Toronto" },
	topics: {
		services: { answer: `${SENTINEL} decks` },
		service_area: { answer: `${SENTINEL} city` },
		hours: { answer: `${SENTINEL} nine to five` },
		emergency_policy: { answer: `${SENTINEL} call us` },
	},
	handoff: { transfer_target_e164: "+15555550123" },
	emergency: { script_text: `${SENTINEL} script` },
});

describe("decideBusinessFacts", () => {
	test("the shipped empty configuration: every fact unknown, warn by default", () => {
		const got = decideBusinessFacts(EMPTY, "default");
		expect(got.id).toBe("config.facts");
		expect(got.status).toBe("warn");
		expect(got.code).toBe("facts_unknown");
		expect(got.details).toEqual({
			gating: [
				"business.name (Q-01)",
				"locale.timezone (Q-04)",
				"hours (Q-04)",
				"handoff.transfer_target_e164 (Q-12)",
			],
			on_safe_default: [
				"topics.services (Q-02)",
				"topics.service_area (Q-03)",
				"topics.emergency_policy (Q-06)",
				"emergency.script_text is the built-in default (Q-06)",
			],
		});
	});

	test("a gating fact still unknown is a fail before a real call", () => {
		expect(decideBusinessFacts(EMPTY, "live").status).toBe("fail");
	});

	test("everything configured: pass, and no configured value is reported", () => {
		const got = decideBusinessFacts(FULL, "live");
		expect(got).toEqual({
			id: "config.facts",
			status: "pass",
			code: "facts_configured",
			message: "Every business fact a real call needs is configured.",
		});
	});

	test("only safe-default facts unknown: warn, also before a real call", () => {
		const config = parseBusinessConfig({
			business: { spoken_name: "N" },
			locale: { timezone: "America/Toronto" },
			hours: { weekly: [{ day: 1, open: "09:00", close: "17:00" }] },
			handoff: { transfer_target_e164: "+15555550123" },
		});
		const got = decideBusinessFacts(config, "live");
		expect(got.status).toBe("warn");
		expect(got.details?.gating).toBeUndefined();
		expect(got.details?.on_safe_default).toHaveLength(4);
	});

	test("structured hours with no weekly window do not count as known hours", () => {
		const config = parseBusinessConfig({
			hours: { closed_dates: ["2026-12-25"] },
		});
		expect(decideBusinessFacts(config, "default").details?.gating).toContain(
			"hours (Q-04)",
		);
	});

	test("the urgent task switched off is named", () => {
		const config = parseBusinessConfig({ emergency: { notify_task: false } });
		expect(
			decideBusinessFacts(config, "default").details?.on_safe_default,
		).toContain("emergency.notify_task is off (Q-06)");
	});

	test("no value leaks from a partly filled configuration", () => {
		const config = parseBusinessConfig({
			business: { name: `${SENTINEL} Co` },
		});
		expect(
			JSON.stringify(decideBusinessFacts(config, "default")),
		).not.toContain(SENTINEL);
	});
});

describe("decideAppointments", () => {
	test("warn when self-service booking is off (callers get a callback)", () => {
		expect(decideAppointments(EMPTY)).toMatchObject({
			id: "config.appointments",
			status: "warn",
			code: "booking_not_configured",
		});
	});
	test("pass when scheduling is enabled", () => {
		const config = parseBusinessConfig({
			locale: { timezone: "America/Toronto" },
			scheduling: {
				enabled: true,
				weekly: [{ day: 1, open: "09:00", close: "17:00" }],
			},
		});
		expect(decideAppointments(config)).toMatchObject({
			status: "pass",
			code: "booking_configured",
		});
	});
});

describe("businessNotLoaded", () => {
	test("the load failure is a fail and the two dependent lines are unknown", () => {
		const got = businessNotLoaded("ConfigError");
		expect(got.map((r) => [r.id, r.status, r.code])).toEqual([
			["config.business", "fail", "business_configuration_invalid"],
			["config.facts", "unknown", "business_configuration_not_loaded"],
			["config.appointments", "unknown", "business_configuration_not_loaded"],
		]);
		expect(got[0]?.details).toEqual({ error: "ConfigError" });
	});
});
