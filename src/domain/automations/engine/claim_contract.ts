import { z } from "zod";
import { DEFER_REASONS, type Decision, SKIP_REASONS } from "./decide.js";

/*
 * The contract of the follow-up engine's claim-time planner (spec E-21 to E-27, the
 * section "Added 2026-11-16 from the security review of the decision rules"). Names and
 * shapes only: no logic lives here. The tests under tests/unit/automations/engine/claim_*
 * are written against these names; the implementation lives in
 *   claim.ts               planClaim(input: unknown, deps: ClaimPlannerDeps): ClaimPlan
 *                                                                  (pure, never throws)
 *   claim_normalise.ts     normaliseAddress, normaliseInstant, boundInboundText   (pure)
 *   claim_payload_hash.ts  canonicalPayload(payload: unknown): string      (pure, no crypto)
 *                          claimPayloadHash(payload: unknown, hash: ClaimHasher): string
 *   claim_run.ts           runClaim, applyClaimEffects                     (ports only)
 * and, outside the domain (rule `domain-pure` allows no Node built-in here):
 *   src/adapters/hash/sha256.ts   sha256Hex(text: string): string   (node:crypto)
 *
 * What this unit deliberately does NOT do:
 *   - E-23: who may write the event kinds owner_console_opt_out, owner_cleared_opt_out
 *     and opt_in, and consent records. That is a property of the inbound writers and the
 *     owner console; nothing here checks or enforces it.
 *   - a third channel. CLAIM_CHANNELS and CHANNEL_ADDRESS_KIND make one a row of data
 *     here, but the engine and the port fix the set too: a new channel also needs
 *     src/domain/automations/engine/decide.ts:161 (its CHANNELS map),
 *     src/adapters/messaging/port.ts:4 (OutboundMessage.channel) and
 *     src/domain/automations/schema.ts:27-33 (the registry's CHANNELS).
 *   - a queue table. The specification's follow_up_queue (E-20) has no state for a row
 *     waiting on a per-send approval: the `await_approval` effect and the queue port's
 *     awaitApproval are this unit's addition (ruling 10), to be given a state when the
 *     table is built.
 *   - hashing. The domain may import no Node built-in, so the planner is handed its
 *     hasher (ClaimPlannerDeps) and the runner takes it from its ports; only the
 *     canonical form that is hashed is decided here.
 *
 * The rules the tests hold the implementation to (each is a ruling where the spec is
 * silent; the test files state them again beside the cases):
 *
 *  C1  (E-25) The candidate's channel is one of CLAIM_CHANNELS, exactly; its address is
 *      normalised by the kind CHANNEL_ADDRESS_KIND gives that channel: a phone to E.164
 *      (it must start with "+", be a valid number, carry no extension), an email trimmed
 *      and lower-cased. `now` and the candidate's instants are read as ISO 8601 with a
 *      zone and passed on as Date#toISOString text. Any of these that cannot be
 *      normalised is not guessed at: one skip with a typed reason, no send.
 *  C2  (E-25) In the lists (contact_addresses, events, history, consents,
 *      business.owner_alert_addresses) an address that normalises (as an email when it
 *      holds "@", else as a phone) is replaced by its normal form; one that does not is
 *      left as it is for the engine to judge. An event's text longer than
 *      MAX_INBOUND_TEXT_CHARS reaches the engine as its first MAX_INBOUND_TEXT_CHARS
 *      characters, and is never treated as ordinary for that: for a customer trigger an
 *      over-long text of an inbound kind (inbound_message, reply, inbound_contact) among
 *      the contact's events is itself an uncertain hold, decided by the planner from the
 *      length before the cut. It stands where the engine's own uncertain hold stands: an
 *      engine skip up to and including opt_out_uncertain in SKIP_REASONS order is kept
 *      (so a definite STOP within the bound is still opted_out, the stricter outcome);
 *      any later skip, a send, a deferral or an approval request becomes a skip for
 *      opt_out_uncertain with its owner task. It is lifted exactly as the engine's hold
 *      for an uncertain STOP is (stops.ts isOptOutUncertain, asked with the over-long
 *      text standing as an uncertain STOP): by a later opt-in for the message's address,
 *      or by the owner clearing that message by name (owner_cleared_opt_out,
 *      clears_event_id). Nothing beyond the bound is ever read. For the owner alert it
 *      changes nothing.
 *  C3  (E-24) For a customer trigger an event reaches the engine when its contact_id is
 *      the candidate's contact, or its address is one of that contact's addresses
 *      (contact_addresses and the candidate's own), or it names neither a contact nor an
 *      address. Every other event is another contact's and is left out.
 *  C4  (E-22) For the owner alert every event and history row given is passed on
 *      (the engine picks its own). An events or history list that is absent, null or not
 *      a list is never passed on and never replaced by an empty one: the alert is skipped
 *      as facts_incomplete and the urgent owner task is raised.
 *  C5  (E-21) The candidate's own rows are left out of history: rows carrying the claimed
 *      row's idempotency key in a state still in flight (OWN_ROW_IN_FLIGHT_STATUSES).
 *      A row with that key in any other state stays (a duplicate claim is already_sent).
 *  C6  The claimed row must agree with the freshly read candidate: same contact, the key
 *      keyOf gives the fresh candidate (row_mismatch), same normalised address
 *      (address_changed). The trigger decided is the row's.
 *  C7  A row whose attempts have reached max_attempts is dead (retry_limit) and raises an
 *      owner task; nothing is decided or sent for it.
 *  C8  (E-26) A skip for opt_out_uncertain raises an owner task; every skip and every
 *      dead letter of the owner alert raises an urgent one. Tasks for one emergency (one
 *      subject) carry one dedupe_key. No address, text or fact value is in a task.
 *  C9  (E-27) A send carries the payload exactly as it is to be transmitted and its
 *      hash: deps.hash(canonicalPayload(payload)), SHA-256 when the hasher is
 *      src/adapters/hash/sha256.ts. The hasher is called on nothing else. Where the
 *      trigger needs the owner's approval per send, the approval's payload_sha256 must
 *      equal it, else payload_hash_mismatch (so an approval made under another
 *      algorithm never approves). A hasher that throws, or answers anything but 64
 *      lower-case hex characters, sends nothing (hash_unavailable). The runner
 *      transmits effect.payload itself, after checking the hash once more with
 *      ports.hasher.
 *  C10 A plan holds exactly one effect that is not an owner_task (its disposition).
 *      The owner alert's send names, in on_failure, the urgent task the runner raises
 *      if the transmission fails; no other send has one.
 *  C11 (E-26) A row of STOP_CONFIRMATION_TRIGGER_ID is the one confirmation of a STOP:
 *      see claim_stop_confirmation.test.ts.
 */

/** The channels a claim may send on: the messaging port's (src/adapters/messaging/port.ts). */
export const CLAIM_CHANNELS = Object.freeze(["sms", "email"] as const);
export type ClaimChannel = (typeof CLAIM_CHANNELS)[number];

export const ADDRESS_KINDS = Object.freeze(["phone_e164", "email"] as const);
export type AddressKind = (typeof ADDRESS_KINDS)[number];

/**
 * How each channel's address is normalised. A channel-specific rule is data: a channel
 * that is not a key here is unknown and nothing is sent on it (it is never read as sms).
 */
export const CHANNEL_ADDRESS_KIND: Readonly<Record<ClaimChannel, AddressKind>> =
	Object.freeze({ sms: "phone_e164", email: "email" });

/** E-25: "a string bounded to a few thousand characters". */
export const MAX_INBOUND_TEXT_CHARS = 4000;

/** The trigger id of the STOP confirmation (caps.ts exempts it from the cross-function cap). */
export const STOP_CONFIRMATION_TRIGGER_ID = "keyword_answer";

/** History statuses of a claimed row's own records that are still in flight (C5). */
export const OWN_ROW_IN_FLIGHT_STATUSES = Object.freeze([
	"queued",
	"leased",
	"pending_approval",
	"approved",
] as const);

/** The error code recorded when the sender port throws (never the thrown text). */
export const SENDER_THREW_CODE = "sender_threw";

/** Skip reasons the planner adds to the engine's own (decide.ts SKIP_REASONS). */
export const CLAIM_ONLY_SKIP_REASONS = Object.freeze([
	"row_invalid",
	"row_mismatch",
	"address_changed",
	"address_not_normalisable",
	"channel_unknown",
	"instant_not_normalisable",
	"facts_incomplete",
	"payload_hash_mismatch",
	"hash_unavailable",
	"stop_not_found",
] as const);
export const CLAIM_SKIP_REASONS = Object.freeze([
	...SKIP_REASONS,
	...CLAIM_ONLY_SKIP_REASONS,
] as const);
export type ClaimSkipReason = (typeof CLAIM_SKIP_REASONS)[number];

export const DEAD_REASONS = Object.freeze(["retry_limit"] as const);
export type DeadReason = (typeof DEAD_REASONS)[number];

export const OWNER_TASK_REASONS = Object.freeze([
	"opt_out_uncertain",
	"owner_alert_skipped",
	"owner_alert_failed",
	"dead_letter",
] as const);
export type OwnerTaskReason = (typeof OWNER_TASK_REASONS)[number];

export const OWNER_TASK_URGENCIES = Object.freeze([
	"urgent",
	"normal",
] as const);

const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);
const instantText = z.iso.datetime();
const idText = z.string().min(1).max(200);

/** What is hashed and what is transmitted: the same object (E-27, ruling S4's parts). */
export const claimSendPayloadSchema = z.strictObject({
	/** The candidate's message as given (template id, version, facts and the rest). */
	message: z.unknown(),
	to: z.strictObject({
		address: z.string().min(1),
		channel: z.enum(CLAIM_CHANNELS),
	}),
	/** The business name the message is sent under; null only for the owner alert. */
	sender: z.string().nullable(),
	template_version: z.string().nullable(),
});
export type ClaimSendPayload = z.infer<typeof claimSendPayloadSchema>;

export const ownerTaskEffectSchema = z.strictObject({
	kind: z.literal("owner_task"),
	urgency: z.enum(OWNER_TASK_URGENCIES),
	reason: z.enum(OWNER_TASK_REASONS),
	/** The skip reason, dead reason or error code behind the task; a code, never text. */
	detail: z.string().max(64).nullable(),
	/** One per (trigger, subject): the port writes one task however often it is raised. */
	dedupe_key: z.string().min(1).max(200),
	trigger_id: z.string().nullable(),
	contact_id: z.string().nullable(),
	subject_id: z.string().nullable(),
});
export const sendEffectSchema = z.strictObject({
	kind: z.literal("send"),
	payload: claimSendPayloadSchema,
	/** deps.hash(canonicalPayload(payload)): 64 lower-case hex characters. */
	payload_hash: sha256Hex,
	idempotency_key: idText,
	/** The per-send approval relied on, or null where none is needed. */
	approval_id: z.string().nullable(),
	/**
	 * The owner task the runner raises at once if this transmission fails (the sender
	 * refuses or throws), with `detail` set to the error code. The owner alert's send
	 * always carries one (reason owner_alert_failed, urgent); every other send has null.
	 */
	on_failure: ownerTaskEffectSchema.nullable(),
});
export const rescheduleEffectSchema = z.strictObject({
	kind: z.literal("reschedule"),
	not_before: instantText,
	reason: z.enum(DEFER_REASONS),
});
export const awaitApprovalEffectSchema = z.strictObject({
	kind: z.literal("await_approval"),
	idempotency_key: idText,
	/** The engine's own hash (decide's payload_hash), which its approval check compares. */
	payload_hash: z.string().min(1),
	/** The hash of the payload that would be sent: the approval must record it. */
	payload_sha256: sha256Hex,
});
export const skipEffectSchema = z.strictObject({
	kind: z.literal("skip"),
	reason: z.enum(CLAIM_SKIP_REASONS),
});
export const deadEffectSchema = z.strictObject({
	kind: z.literal("dead"),
	reason: z.enum(DEAD_REASONS),
});

export const claimEffectSchema = z.discriminatedUnion("kind", [
	sendEffectSchema,
	rescheduleEffectSchema,
	awaitApprovalEffectSchema,
	skipEffectSchema,
	ownerTaskEffectSchema,
	deadEffectSchema,
]);
export type SendEffect = z.infer<typeof sendEffectSchema>;
export type RescheduleEffect = z.infer<typeof rescheduleEffectSchema>;
export type AwaitApprovalEffect = z.infer<typeof awaitApprovalEffectSchema>;
export type SkipEffect = z.infer<typeof skipEffectSchema>;
export type OwnerTaskEffect = z.infer<typeof ownerTaskEffectSchema>;
export type DeadEffect = z.infer<typeof deadEffectSchema>;
export type ClaimEffect = z.infer<typeof claimEffectSchema>;

export interface ClaimPlan {
	/** Exactly one disposition (any kind but owner_task) and any number of owner tasks. */
	readonly effects: readonly ClaimEffect[];
	/** What decide() said for the engine input the planner built; null when it was not asked. */
	readonly decision: Decision | null;
}

/** One claimed row of follow_up_queue (spec E-20), as the worker read it under its lease. */
export interface ClaimQueueRow {
	readonly id: string;
	readonly trigger_id: string;
	readonly idempotency_key: string;
	readonly contact_id: string;
	readonly address: string;
	readonly due_at: string;
	/** Failed transmissions so far. */
	readonly attempts: number;
}

/**
 * Everything read fresh for one claim. Untrusted plain data: the planner reads it as
 * `unknown`. `candidate`, `consents`, `approval`, `business`, `settings` and `switches`
 * are the parts of decide()'s input of the same names; `events` items may also carry a
 * `contact_id`; `history` holds every outbound_messages and follow_up_queue row that
 * could matter, the claimed row and its approval row included.
 */
export interface ClaimFacts {
	readonly candidate: unknown;
	/** Every address of the candidate's contact, on every channel. */
	readonly contact_addresses: unknown;
	readonly events: unknown;
	readonly history: unknown;
	readonly consents: unknown;
	/** A per-send approval also carries `payload_sha256` (C9). */
	readonly approval: unknown;
	readonly business: unknown;
	readonly settings: unknown;
	readonly switches: unknown;
}

export interface ClaimInput {
	/** The claim instant, from the clock port. */
	readonly now: string;
	readonly row: ClaimQueueRow;
	readonly facts: ClaimFacts;
	readonly retry: { readonly max_attempts: number };
}

/**
 * The hash of a canonical payload text (canonicalPayload's output): 64 lower-case hex
 * characters. Injected, because the domain imports no Node built-in; the real one is
 * sha256Hex of src/adapters/hash/sha256.ts.
 */
export type ClaimHasher = (canonical: string) => string;

/**
 * What the planner is given besides its (untrusted) input: trusted code, kept apart from
 * the data so that nothing read from a queue row or a database can stand in for it.
 */
export interface ClaimPlannerDeps {
	readonly hash: ClaimHasher;
}

export type NormalisedAddress =
	| { ok: true; address: string; channel: ClaimChannel; kind: AddressKind }
	| { ok: false; reason: "channel_unknown" | "address_not_normalisable" };

/* ---------------------------------------------------------------------------------
 * Ports of runClaim. The domain layer imports no adapter, so these are declared here;
 * src/adapters/clock's Clock satisfies ClaimClock, and a sender adapter maps
 * ClaimTransmission onto the messaging port.
 * ------------------------------------------------------------------------------- */

export interface ClaimTransmission {
	readonly payload: ClaimSendPayload;
	readonly payload_hash: string;
	/** Same key, same message: the sender must not deliver it twice. */
	readonly idempotency_key: string;
}

export const SEND_ERROR_CODES = Object.freeze([
	"not_configured",
	"rejected",
	"unavailable",
] as const);
export type ClaimSendErrorCode = (typeof SEND_ERROR_CODES)[number];

export type ClaimSendResult =
	| { ok: true; value: { provider_message_id: string } }
	| { ok: false; error: { code: ClaimSendErrorCode; message: string } };

export interface ClaimSenderPort {
	transmit(transmission: ClaimTransmission): Promise<ClaimSendResult>;
}

export interface ClaimFactsPort {
	/** Reads everything fresh for this row; called once per runClaim, never cached. */
	read(row: ClaimQueueRow): Promise<ClaimFacts>;
}

export interface ClaimQueuePort {
	markSent(
		row_id: string,
		sent: {
			idempotency_key: string;
			provider_message_id: string;
			payload_hash: string;
		},
	): Promise<void>;
	reschedule(row_id: string, not_before: string): Promise<void>;
	markSkipped(row_id: string, reason: ClaimSkipReason): Promise<void>;
	/** One more failed attempt; the row returns to the queue. `error_code` is a code only. */
	markFailed(row_id: string, error_code: string): Promise<void>;
	markDead(row_id: string, reason: DeadReason): Promise<void>;
	awaitApproval(
		row_id: string,
		wanted: {
			idempotency_key: string;
			payload_hash: string;
			payload_sha256: string;
		},
	): Promise<void>;
}

export interface ClaimOwnerTaskPort {
	raise(task: OwnerTaskEffect): Promise<void>;
}

export interface ClaimClock {
	now(): Date;
}

export interface ClaimPorts {
	readonly facts: ClaimFactsPort;
	readonly queue: ClaimQueuePort;
	readonly sender: ClaimSenderPort;
	readonly owner_tasks: ClaimOwnerTaskPort;
	readonly clock: ClaimClock;
	/** Handed to the planner, and used to check a send's hash once more before transmitting. */
	readonly hasher: ClaimHasher;
}

export interface ClaimRunOptions {
	readonly max_attempts: number;
}

export const CLAIM_RUN_STATUSES = Object.freeze([
	"sent",
	"rescheduled",
	"skipped",
	"awaiting_approval",
	"failed",
	"dead",
] as const);
export type ClaimRunStatus = (typeof CLAIM_RUN_STATUSES)[number];

export interface ClaimRunResult {
	readonly status: ClaimRunStatus;
	/** The effects carried out, the runner's own owner tasks included. */
	readonly effects: readonly ClaimEffect[];
	/** The sender's error code, or SENDER_THREW_CODE; null unless status is "failed". */
	readonly error_code: string | null;
	readonly provider_message_id: string | null;
}
