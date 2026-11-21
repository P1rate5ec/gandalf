import {
	type BusinessConfig,
	businessConfigSchema,
	getBusinessInfo,
} from "../../config/business.js";
import { type CheckResult, type PreflightMode, result } from "./report.js";

/*
 * `pnpm preflight`, check 5: which business facts a real call needs are still unknown. Nothing
 * is invented: each entry is a path of the schema in src/config/business.ts with the open
 * question that supplies it (docs/decisions/open_questions.md, config/business/README.md).
 * Q-01, Q-04 and Q-12 are `open` and gate a real call; Q-02, Q-03 and Q-06 run on a safe
 * default. Only paths are reported, never a configured value.
 */

const QUESTIONS = "docs/decisions/open_questions.md";

/**
 * The question ids this file cites, in one place. A test ties them to the register
 * (tests/unit/services/preflight/open_questions.test.ts): each exists there, the gating ones
 * are still `open` and the others still run on a `default`. The register has no mark for
 * "gates a real call", so which ids gate is decided here (review DR2-13).
 */
const Q = {
	business_name: "Q-01",
	services: "Q-02",
	service_area: "Q-03",
	hours: "Q-04",
	emergency: "Q-06",
	booking: "Q-08",
	transfer: "Q-12",
} as const;
export const GATING_QUESTION_IDS = [Q.business_name, Q.hours, Q.transfer];
export const SAFE_DEFAULT_QUESTION_IDS = [
	Q.services,
	Q.service_area,
	Q.emergency,
	Q.booking,
];

/** The emergency script the schema supplies when none is configured. */
const DEFAULT_EMERGENCY_SCRIPT = businessConfigSchema.parse({}).emergency
	.script_text;

const unknownTopic = (config: BusinessConfig, id: string): boolean =>
	getBusinessInfo(config, id).status === "unknown";

/** Unknown facts that gate a real call. */
function gating(config: BusinessConfig): string[] {
	const out: string[] = [];
	if (
		config.business.name === undefined &&
		config.business.spoken_name === undefined
	)
		out.push(`business.name (${Q.business_name})`);
	if (config.locale.timezone === undefined)
		out.push(`locale.timezone (${Q.hours})`);
	if ((config.hours?.weekly.length ?? 0) === 0 && unknownTopic(config, "hours"))
		out.push(`hours (${Q.hours})`);
	if (config.handoff.transfer_target_e164 === undefined)
		out.push(`handoff.transfer_target_e164 (${Q.transfer})`);
	return out;
}

/** Unknown facts the receptionist covers with a safe default (a callback, the generic script). */
function onSafeDefault(config: BusinessConfig): string[] {
	const out: string[] = [];
	if (unknownTopic(config, "services"))
		out.push(`topics.services (${Q.services})`);
	if (unknownTopic(config, "service_area"))
		out.push(`topics.service_area (${Q.service_area})`);
	if (unknownTopic(config, "emergency_policy"))
		out.push(`topics.emergency_policy (${Q.emergency})`);
	if (config.emergency.script_text === DEFAULT_EMERGENCY_SCRIPT)
		out.push(`emergency.script_text is the built-in default (${Q.emergency})`);
	if (!config.emergency.notify_task)
		out.push(`emergency.notify_task is off (${Q.emergency})`);
	return out;
}

export function decideBusinessFacts(
	config: BusinessConfig,
	mode: PreflightMode,
): CheckResult {
	const blocked = gating(config);
	const defaulted = onSafeDefault(config);
	if (blocked.length === 0 && defaulted.length === 0)
		return result(
			"config.facts",
			"pass",
			"facts_configured",
			"Every business fact a real call needs is configured.",
		);
	return result(
		"config.facts",
		blocked.length > 0 && mode === "live" ? "fail" : "warn",
		"facts_unknown",
		"Business facts are still unknown: the receptionist says someone will follow up instead of answering.",
		{
			details: {
				...(blocked.length > 0 ? { gating: blocked } : {}),
				...(defaulted.length > 0 ? { on_safe_default: defaulted } : {}),
			},
			runbook: QUESTIONS,
		},
	);
}

/** Self-service booking (`scheduling.enabled`); the configuration has no appointment types. */
export function decideAppointments(config: BusinessConfig): CheckResult {
	if (config.scheduling.enabled)
		return result(
			"config.appointments",
			"pass",
			"booking_configured",
			"Self-service booking is configured (scheduling.enabled).",
		);
	return result(
		"config.appointments",
		"warn",
		"booking_not_configured",
		"Self-service booking is not configured (scheduling.enabled is off): a caller who wants an appointment gets a callback (Q-08).",
		{ runbook: QUESTIONS },
	);
}

export function businessLoaded(): CheckResult {
	return result(
		"config.business",
		"pass",
		"business_configuration_valid",
		"config/business/business.yaml loads and validates.",
	);
}

/** The three lines when the file does not load. The error's message can quote the file: class only. */
export function businessNotLoaded(errorClass: string): CheckResult[] {
	const dependent = (id: "config.facts" | "config.appointments") =>
		result(
			id,
			"unknown",
			"business_configuration_not_loaded",
			"Not checked: the business configuration did not load.",
		);
	return [
		result(
			"config.business",
			"fail",
			"business_configuration_invalid",
			"config/business/business.yaml does not load or validate: every command that reads it refuses to start.",
			{ details: { error: errorClass }, runbook: "config/business/README.md" },
		),
		dependent("config.facts"),
		dependent("config.appointments"),
	];
}
