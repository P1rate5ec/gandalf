import { AUTOMATION_FUNCTIONS } from "../automations/registry.js";

/**
 * The approval vocabularies (owner tool server specification, sections 2 to 4 and 8):
 * the database checks and the payload schemas read them from here. A vocabulary still
 * waiting on Bobby's answer (section 11, question f) is marked `pending_bobby`. Every
 * export is frozen, deeply, so no importer can widen a list at run time.
 */

export interface PendingVocabulary<T> {
	readonly status: "pending_bobby";
	readonly values: readonly T[];
}

function pending<T>(values: readonly T[]): PendingVocabulary<T> {
	return Object.freeze({
		status: "pending_bobby",
		values: Object.freeze([...values]),
	});
}

export const APPROVAL_STATES = Object.freeze([
	"open",
	"approved",
	"declined",
	"expired",
	"failed",
] as const);
export type ApprovalState = (typeof APPROVAL_STATES)[number];

/** `owner_action` from the tool server; `tier4_send` from system code only (E-06). */
export const APPROVAL_KINDS = Object.freeze([
	"owner_action",
	"tier4_send",
] as const);
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];

/** The owner tool server's tier-2 and tier-3 acts; a decline is tier 1 and is not one. */
export const OWNER_ACTIONS = Object.freeze([
	"record_quote_sent",
	"set_lead_status",
	"create_job",
	"mark_job_complete",
	"mark_no_show",
	"acknowledge_emergency",
	"set_automation_switch",
	"request_unmask",
] as const);
export type OwnerAction = (typeof OWNER_ACTIONS)[number];

export const LOST_REASONS: PendingVocabulary<string> = pending([
	"price",
	"timing",
	"chose_other",
	"no_reply",
	"not_a_fit",
	"other",
]);

export const QUOTE_CHANNELS: PendingVocabulary<string> = pending([
	"in_person",
	"email",
	"text",
	"post",
	"other",
]);

/** `automations.f10_owner_alert.enabled` gives `f10_owner_alert`. */
function functionKey(switchKey: string): string {
	return switchKey.replace(/^automations\./, "").replace(/\.enabled$/, "");
}

/** The 30 function switches, read from the registry (the extra item is not switchable). */
export const SWITCHABLE_FUNCTION_KEYS: readonly string[] = Object.freeze(
	AUTOMATION_FUNCTIONS.map((fn) => functionKey(fn.switch.key)),
);

/**
 * A key named here must be exactly one registry function's switch, with the number
 * given; a renumbering or a renamed key stops the module from loading.
 */
function registryKey(key: string, number: number): string {
	const matches = AUTOMATION_FUNCTIONS.filter(
		(fn) => functionKey(fn.switch.key) === key,
	);
	if (matches.length !== 1 || matches[0]?.number !== number) {
		throw new Error(`switch list: ${key} is not registry function ${number}`);
	}
	return key;
}

export interface ProtectedSwitch {
	readonly function_number: number;
	readonly function_key: string;
	/** Why being off can lose a lead or an emergency; shown in the console. */
	readonly reason: string;
}

const NO_REPLY_TO_MISSED =
	"Off means a missed caller gets no reply (invariant 7)";
const NO_ANSWER_AFTER_HOURS = "Off means calls after hours go unanswered";
const PROTECTED: readonly (readonly [string, number, string])[] = [
	[
		"f10_owner_alert",
		10,
		"Off stops the owner alert and the transfer for an emergency",
	],
	["f01_missed_call_text_back", 1, NO_REPLY_TO_MISSED],
	["f26_missed_call_booking_link", 26, NO_REPLY_TO_MISSED],
	["f06_after_hours", 6, NO_ANSWER_AFTER_HOURS],
	["f21_after_hours_booking", 21, NO_ANSWER_AFTER_HOURS],
	[
		"f30_on_site_overflow",
		30,
		"Off means calls while the crew is on site go unanswered",
	],
	["f19_intake_qualification", 19, "Off means calls stop being qualified"],
	[
		"f17_consultation_booking",
		17,
		"Off means estimate-visit requests are no longer taken",
	],
	[
		"f16_instant_first_reply",
		16,
		"Off means a written inquiry gets no reply and no task",
	],
];

/** Switches whose switch-off over MCP is an approval (section 2), with the reason. */
export const PROTECTED_SWITCH_FUNCTIONS: PendingVocabulary<ProtectedSwitch> =
	pending(
		PROTECTED.map(([key, number, reason]) =>
			Object.freeze({
				function_number: number,
				function_key: registryKey(key, number),
				reason,
			}),
		),
	);

/** The campaign functions (5, 7, 11, 25, 29), whose switch-on the console explains. */
export const CAMPAIGN_SWITCH_FUNCTIONS: readonly string[] = Object.freeze(
	(
		[
			["f05_reactivation_six_months", 5],
			["f07_seasonal_reactivation", 7],
			["f11_cold_leads_and_lapsed_buyers", 11],
			["f25_new_service_announcement", 25],
			["f29_pre_season_outreach", 29],
		] as const
	).map(([key, number]) => registryKey(key, number)),
);
