import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
	ConfigError,
	getBusinessInfo,
	loadBusinessConfig,
	parseBusinessConfig,
} from "../../../src/config/business.js";

function errorMessage(raw: unknown): string {
	try {
		parseBusinessConfig(raw);
	} catch (error) {
		expect(error).toBeInstanceOf(ConfigError);
		return (error as Error).message;
	}
	throw new Error("expected the config to be rejected");
}

describe("defaults: everything unknown", () => {
	const config = parseBusinessConfig({});

	test("no business facts are present", () => {
		expect(config.business).toEqual({});
		expect(config.locale).toEqual({ languages: ["en"] });
		expect(config.topics).toEqual({});
		expect(config.hours).toBeUndefined();
		expect(config.handoff).toEqual({ voicemail_enabled: false });
		expect(config.pricing.tax).toEqual({ mode: "unknown" });
		expect(config.pricing.fees).toEqual([]);
	});

	test("conservative behavioural defaults", () => {
		expect(config.scheduling.enabled).toBe(false);
		expect(config.scheduling.resource_id).toBe("primary");
		// W3 3a (K-01; design 5.2): tier 3 is an owner task only; the unset setting is the strict one.
		expect(config.scheduling.self_service_changes).toBe("owner_task_only");
		expect(config.messaging.enabled).toBe(false);
		expect(config.disclosure.recording_enabled).toBe(false);
		expect(config.disclosure.wording_version).toBe("v1");
		expect(config.disclosure.ai_disclosure_text).toBe(
			"You're speaking with an automated AI assistant.",
		);
		expect(config.emergency.notify_task).toBe(true);
		expect(config.emergency.script_text).toMatch(/emergency number/i);
		expect(config.emergency.script_text).toMatch(/cannot assess/i);
		expect(config.emergency.script_text).toMatch(/urgent/i);
		expect(config.limits).toEqual({
			max_call_minutes: 15,
			max_turns: 80,
			silence_reprompts: 2,
			low_confidence_threshold: 0.6,
			pending_action_ttl_seconds: 180,
			// Supersession R-17 extended (T-10): per-call model and tool call caps.
			max_model_calls_per_call: 120,
			max_tool_calls_per_call: 200,
			// O-6 part 2 (T-10): spend caps per caller number and per day.
			max_calls_per_number_per_day: 20,
			max_calls_per_day: 500,
			max_withheld_calls_per_day: 50,
			// K-04 (wave 2 task 7): unclear replies before the keypad prompt.
			unclear_replies_before_keypad: 2,
			// Wave 2 task 13 (R2-W2-C1): unheard code prompts before the action is closed.
			unheard_prompts_before_close: 2,
		});
		expect(config.retention).toEqual({
			transcript_days: 90,
			audio_days: 30,
			record_days: 730,
		});
	});

	// W3 3a (K-01, S4): the old value is still readable, replaced by the strict one and noted.
	test("caller_id_match is coerced to owner_task_only and noted", () => {
		const old = parseBusinessConfig({
			scheduling: { self_service_changes: "caller_id_match" },
		});
		expect(old.scheduling.self_service_changes).toBe("owner_task_only");
		expect(old.coerced).toEqual([
			{
				path: "scheduling.self_service_changes",
				from: "caller_id_match",
				to: "owner_task_only",
			},
		]);
		expect(config.coerced).toEqual([]);
	});

	test("the quote confirmation line has a default wording (K-02)", () => {
		expect(config.pricing.quote_confirmation_line).toBe(
			"Prices are confirmed in writing.",
		);
	});

	test("an empty YAML document is the same as {}", () => {
		const dir = mkdtempSync(join(tmpdir(), "biz-"));
		try {
			const file = join(dir, "business.yaml");
			writeFileSync(file, "# only comments\n");
			expect(loadBusinessConfig(file)).toEqual(config);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("the committed config/business/business.yaml invents nothing", () => {
		const committed = loadBusinessConfig();
		expect(committed).toEqual(config);
	});
});

describe("getBusinessInfo", () => {
	const config = parseBusinessConfig({
		topics: {
			hours: {
				answer: "Weekdays, as approved.",
				approved_by: "owner",
				approved_on: "2026-11-01",
			},
		},
	});
	test("known topic returns the approved answer", () => {
		expect(getBusinessInfo(config, "hours")).toEqual({
			status: "known",
			answer: "Weekdays, as approved.",
		});
	});
	test("absent topic is unknown, never a guess", () => {
		expect(getBusinessInfo(config, "services")).toEqual({ status: "unknown" });
	});
	test("inherited object keys are not topics", () => {
		expect(getBusinessInfo(config, "constructor")).toEqual({
			status: "unknown",
		});
		expect(getBusinessInfo(config, "__proto__")).toEqual({ status: "unknown" });
	});
});

describe("valid full config parses", () => {
	test("scheduling enabled with timezone and windows", () => {
		const config = parseBusinessConfig({
			locale: {
				timezone: "America/Toronto",
				default_country: "CA",
				currency: "CAD",
			},
			scheduling: {
				enabled: true,
				weekly: [{ day: 1, open: "08:00", close: "16:30" }],
				slot_minutes: 60,
				closed_dates: ["2026-12-25"],
			},
		});
		expect(config.scheduling.enabled).toBe(true);
		expect(config.scheduling.weekly).toHaveLength(1);
	});
});

describe("invalid config is rejected with the path named", () => {
	test("scheduling enabled without timezone", () => {
		const message = errorMessage({
			scheduling: {
				enabled: true,
				weekly: [{ day: 1, open: "08:00", close: "16:00" }],
			},
		});
		expect(message).toContain("locale.timezone");
	});
	test("scheduling enabled without weekly windows", () => {
		const message = errorMessage({
			locale: { timezone: "UTC" },
			scheduling: { enabled: true },
		});
		expect(message).toContain("scheduling.weekly");
	});
	test("bad time strings", () => {
		for (const bad of ["8:00", "24:00", "12:60", "noon", "08:00:00"]) {
			const message = errorMessage({
				hours: { weekly: [{ day: 1, open: bad, close: "17:00" }] },
			});
			expect(message, bad).toContain("hours.weekly.0.open");
		}
	});
	test("close must be after open", () => {
		const message = errorMessage({
			hours: { weekly: [{ day: 1, open: "17:00", close: "09:00" }] },
		});
		expect(message).toContain("hours.weekly.0.close");
	});
	test("day out of range", () => {
		expect(
			errorMessage({
				hours: { weekly: [{ day: 7, open: "08:00", close: "09:00" }] },
			}),
		).toContain("hours.weekly.0.day");
	});
	test("negative or fractional cents", () => {
		expect(
			errorMessage({
				pricing: {
					fees: [
						{ id: "f", label: "Fee", amount_cents: -1, applies_to: "all" },
					],
				},
			}),
		).toContain("pricing.fees.0.amount_cents");
		expect(
			errorMessage({
				pricing: {
					fees: [
						{ id: "f", label: "Fee", amount_cents: 10.5, applies_to: "all" },
					],
				},
			}),
		).toContain("pricing.fees.0.amount_cents");
	});
	test("unknown keys are rejected at every level", () => {
		expect(errorMessage({ surprise: 1 })).toContain("surprise");
		expect(errorMessage({ business: { name: "X", nickname: "Y" } })).toContain(
			"business",
		);
		expect(errorMessage({ limits: { max_turns: 5, extra: true } })).toContain(
			"limits",
		);
		expect(
			errorMessage({ topics: { hours: { answer: "x", mood: "y" } } }),
		).toContain("topics.hours");
	});
	test("bad locale values", () => {
		expect(errorMessage({ locale: { timezone: "Mars/Olympus" } })).toContain(
			"locale.timezone",
		);
		expect(errorMessage({ locale: { currency: "cad" } })).toContain(
			"locale.currency",
		);
		expect(errorMessage({ locale: { default_country: "Canada" } })).toContain(
			"locale.default_country",
		);
	});
	test("bad limits", () => {
		expect(
			errorMessage({ limits: { low_confidence_threshold: 1.5 } }),
		).toContain("limits.low_confidence_threshold");
		expect(errorMessage({ limits: { max_turns: 0 } })).toContain(
			"limits.max_turns",
		);
	});
	test("unclear_replies_before_keypad is a positive integer (K-04)", () => {
		expect(
			parseBusinessConfig({ limits: { unclear_replies_before_keypad: 1 } })
				.limits.unclear_replies_before_keypad,
		).toBe(1);
		for (const bad of [0, -1, 1.5]) {
			expect(
				errorMessage({ limits: { unclear_replies_before_keypad: bad } }),
			).toContain("limits.unclear_replies_before_keypad");
		}
	});
	test("bad enums, empty answers, bad dates, bad transfer number", () => {
		expect(errorMessage({ pricing: { tax: { mode: "maybe" } } })).toContain(
			"pricing.tax.mode",
		);
		expect(errorMessage({ topics: { hours: { answer: "  " } } })).toContain(
			"topics.hours.answer",
		);
		expect(
			errorMessage({
				topics: { hours: { answer: "x", approved_on: "yesterday" } },
			}),
		).toContain("topics.hours.approved_on");
		expect(
			errorMessage({ handoff: { transfer_target_e164: "555-1234" } }),
		).toContain("handoff.transfer_target_e164");
		expect(
			errorMessage({ scheduling: { self_service_changes: "anyone" } }),
		).toContain("scheduling.self_service_changes");
	});
	test("a non-object document", () => {
		expect(errorMessage("just a string")).toMatch(/business config/i);
	});
});

describe("loader", () => {
	test("invalid YAML syntax names the file, not the content", () => {
		const dir = mkdtempSync(join(tmpdir(), "biz-"));
		try {
			const file = join(dir, "business.yaml");
			writeFileSync(file, "business: [unclosed\n  secret-value: 1");
			expect(() => loadBusinessConfig(file)).toThrow(ConfigError);
			expect(() => loadBusinessConfig(file)).toThrow(/business\.yaml/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
	test("a missing file is an error, not an empty config", () => {
		expect(() => loadBusinessConfig("/nonexistent/business.yaml")).toThrow(
			ConfigError,
		);
	});
});
