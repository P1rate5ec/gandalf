/*
 * The one table of approval tiers (D-142, spec D5; plan 2026-11-30 Task 6). Pure: no import, no
 * environment, no file.
 *
 *   0  runs by itself (logged)            2  the paired phone's Face ID signature
 *   1  the owner's spoken yes             3  at the Mac only
 *
 * The tier-2 floor: money (payments, refunds, prices, discounts, buying), sending to a customer,
 * deleting more than one record, credentials, turning Mac control on, and typing text read from
 * the owner's private fields (D-134 gap 2). Tier 3: changing tiers, pairing or removing a phone.
 * Every other kind that a spoken yes approved before this table is tier 1 (coordinator ruling
 * R1, 2026-11-30), each listed by its repo name. A kind the table does not know is tier 2.
 * Lookups are own-property only, so "constructor" or "__proto__" is unknown, never inherited.
 *
 * D-146 rule 1: the tier follows the act, not the tool. An exact per-act ask is tiered by
 * tierForAsk from the act judge's verdict (or `network` for a command with the internet on):
 * spend, send, delete, permission, private, network, terminal and unknown are tier 2 (D-147 rule
 * 1 added terminal and unknown); routine keeps the tool's own tier; any other verdict is tier 2.
 * Never lower than the tool's own tier.
 * The ask's row keeps the tool's name as its action and carries that tier.
 */

export type ApprovalTier = 0 | 1 | 2 | 3;

/** A kind the table does not list. */
export const UNKNOWN_TIER: ApprovalTier = 2;

const TIER_2: readonly string[] = [
	// Sending to a customer.
	"estimate_send",
	"change_order_send",
	"invoice_issue",
	"release_message",
	"outgoing_release",
	"start_campaign",
	// Money: payments and refunds, what is charged or paid, prices, discounts, buying.
	"payment_record",
	"payment_take_back",
	"invoice_void",
	"sale_record",
	"return_record",
	"purchase_record",
	"buying_limits",
	"price_book_set_item",
	"price_book_import_file",
	"use_offer_policy",
	"use_negotiation_policy",
	"run_practice_calls",
	// Mac control on (src/tools/owner/computer_grants.ts CONTROL_ACTION).
	"computer_task",
	// The assistant's own reach: a permission change (D-146 rule 1).
	"extend_specialist",
	"admit_skill",
	// The plan's names for the floor, as aliases (bulk delete and credentials have no tool of
	// their own today; an unlisted kind is tier 2 anyway).
	"send_estimate",
	"payment",
	"delete_contacts",
	"computer_control_on",
	"type_private_text",
];

const TIER_3: readonly string[] = [
	"change_tiers",
	"pair_phone",
	"remove_phone",
];

/** Every other gated owner action of today, by its repo name: the spoken yes stays. */
const TIER_1: readonly string[] = [
	// The assistant's own reach (admitting a skill and extending a specialist are tier 2 above).
	"allow_skill_search",
	// Customers' records and visits.
	"complete_urgent_task",
	"book_appointment",
	"move_appointment",
	"cancel_appointment",
	"mark_no_show",
	"acknowledge_alert",
	"acknowledge_urgent_call",
	// Follow-ups, wordings and switches (what is sent still waits in the outbox).
	"switch_function",
	"try_function",
	"drop_message",
	"use_wording",
	"set_follow_up_setting",
	"cancel_campaign",
	"turn_off_negotiation",
	"confirm_fact",
	"set_standing_task",
	// Jobs.
	"create_job",
	"start_job",
	"finish_job",
	"cancel_job",
	"add_job_event",
	"set_next_phase",
	"record_estimate_sent",
	"record_quote_sent",
	"set_visit_type",
	"set_hold_end",
	// The back office: records and decisions; sending and money are above.
	"price_book_use_item",
	"estimate_revise",
	"estimate_step",
	"estimate_open_job",
	"change_order_step",
	"invoice_dispute",
	"supplier_save",
	"purchase_request_send",
	"purchase_request_close",
	"supplier_words_settle",
	"delivery_change",
	"job_photo_describe",
	"job_photo_remove",
	"outgoing_drop",
	"document_sent_myself",
	// The computer, one act at a time. By name only: an exact ask is tiered by its act
	// (tierForAsk below), so a click on Pay or a command with the internet on is tier 2.
	"run_command",
	"browser_open",
	"computer_act",
	// Resale.
	"stock_confirm",
	"stock_change",
	"listing_step",
	"request_step",
	"handover_book",
	"buy_lead_step",
	"stock_describe",
];

function table(): Readonly<Record<string, ApprovalTier>> {
	const out: Record<string, ApprovalTier> = Object.create(null);
	for (const [tier, kinds] of [
		[1, TIER_1],
		[2, TIER_2],
		[3, TIER_3],
	] as const)
		for (const kind of kinds) {
			if (kind in out) throw new Error(`approval tier listed twice: ${kind}`);
			out[kind] = tier;
		}
	return Object.freeze(out);
}

const TIERS = table();

/** The tier of an owner action kind; one the table does not know is tier 2. */
export function tierFor(action: string): ApprovalTier {
	if (typeof action !== "string" || !Object.hasOwn(TIERS, action))
		return UNKNOWN_TIER;
	return TIERS[action] ?? UNKNOWN_TIER;
}

/** The tool's own tier (`tool`), or a fixed one, for each verdict an exact ask can carry. */
const ASK_TIERS: Readonly<Record<string, ApprovalTier | "tool">> =
	Object.freeze(
		Object.assign(
			Object.create(null) as Record<string, ApprovalTier | "tool">,
			{
				spend: 2,
				send: 2,
				delete: 2,
				permission: 2,
				// Text read from the owner's private or secure fields (D-134 gap 2; the judge that
				// raises it lives on lane/up-sec, FL-191).
				private: 2,
				// run_command with the internet on: data can leave and paid APIs can be called.
				network: 2,
				// Typing or keys in a terminal: unsandboxed, holds the owner database address (D-147 rule 1).
				terminal: 2,
				// An act the judge cannot place (Mail's send shortcut, Return on a default button):
				// D-142 and D-147 rule 1.
				unknown: 2,
				routine: "tool",
			},
		),
	);

/**
 * The tier of an exact ask that `action` raised with this verdict (D-146 rule 1). Never lower
 * than tierFor(action); a verdict the table does not know is tier 2.
 */
export function tierForAsk(action: string, verdict: string): ApprovalTier {
	const own = tierFor(action);
	const listed =
		typeof verdict === "string" && Object.hasOwn(ASK_TIERS, verdict)
			? ASK_TIERS[verdict]
			: undefined;
	const tier =
		listed === undefined ? UNKNOWN_TIER : listed === "tool" ? own : listed;
	return Math.max(own, tier) as ApprovalTier;
}

/** Every listed kind with its tier, for the record and the review. */
export function listedTiers(): Readonly<Record<string, ApprovalTier>> {
	return TIERS;
}
