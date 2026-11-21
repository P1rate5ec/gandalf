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
 *      Whether an address HAS a normal form is decided by that rule alone, whatever the
 *      candidate's channel: an email that normalises has one for an sms candidate too,
 *      and a text that the rule C2 picks for it refuses has none (the other rule is never
 *      tried).
 *  C3  (E-24; amended 2026-11-21, review round 2 ruling 1, finding CLM-1) For a customer
 *      trigger an event reaches the engine UNLESS it is shown to be another contact's.
 *      An event "names a contact" when its contact_id is non-empty text. It is kept when
 *        (a) its contact_id is the candidate's contact id; or
 *        (b) its address, in normal form (C2), is one of that contact's addresses
 *            (contact_addresses and the candidate's own, each in normal form); or
 *        (c) it names no contact and its address is absent, not text, empty, or has NO
 *            normal form (C2): an opt-out that cannot be attributed holds everyone it
 *            could belong to; or
 *        (d) it is not a readable record (the engine refuses what it cannot read).
 *      It is left out, as another contact's, only when it names another contact and (b)
 *      does not hold (whether or not its address has a normal form), or it names no
 *      contact and its address has a normal form that is none of the contact's.
 *      Addresses with no normal form include: bare national digits (2025550123,
 *      12025550123), punctuation forms without "+" ((202) 555-0123), a doubled or
 *      international-prefix country code (+1 1 202 555 0123, 001 202 555 0123), an
 *      extension, tel: and mailto: forms, full-width digits, display-name forms
 *      (Pat Example <pat@example.com>, <pat@example.com>) and a trailing dot. An event
 *      kept under (c) reaches the engine with its address as given.
 *      NOT changed by ruling 1 (open question 2 of the review): a contact address LISTED
 *      in contact_addresses with no normal form is kept raw in the contact's set, so it
 *      matches only an event carrying the very same text.
 *  C4  (E-22) For the owner alert every event and history row given is passed on
 *      (the engine picks its own). An events or history list that is absent, null or not
 *      a list is never passed on and never replaced by an empty one: it is the fault
 *      facts_incomplete (C12) and the urgent owner task is raised.
 *  C5  (E-21; amended 2026-11-21, ruling 6, CLM-6) The candidate's own rows are left out
 *      of history: rows carrying the claimed row's idempotency key in a state still in
 *      flight (OWN_ROW_IN_FLIGHT_STATUSES) or in a state that delivered nothing and may
 *      be retried (OWN_ROW_RETRY_STATUSES: failed, cancelled; spec E-15, section 3.3).
 *      A row with that key in any other state stays, so the claim is already_sent:
 *      `sent` (the only delivered state the engine reads, caps.ts HISTORY_STATUSES), and
 *      also `skipped` and `dead`, the queue row closed by another worker after this
 *      worker's lease ran out (a late worker never overrides it). These are the
 *      blocking statuses: sent, skipped, dead. The same rule holds for the STOP
 *      confirmation's own check (C11).
 *  C6  The claimed row must agree with the freshly read candidate: same contact, the key
 *      keyOf gives the fresh candidate (row_mismatch), same normalised address
 *      (address_changed). The trigger decided is the row's.
 *  C7  (amended 2026-11-21, ruling 5, CLM-5) The row's attempts and claims are read
 *      before anything else and need no facts, so they hold even when the facts cannot be
 *      read. A row whose attempts have reached max_attempts is dead (retry_limit); else a
 *      row leased more than MAX_CLAIMS times (claims > MAX_CLAIMS) is dead
 *      (claim_limit). Either raises an owner task (urgent for the owner alert); nothing
 *      is decided or sent for it, for every trigger. `claims` that is not a positive
 *      safe integer is row_invalid, as is a `due_at` that is not an instant.
 *  C8  (E-26; amended 2026-11-21, ruling 8, CLM-8) A skip for opt_out_uncertain raises an
 *      owner task; every skip, every fault (C12) and every dead letter of the owner alert
 *      raises an urgent one. The dedupe_key: for the owner alert one per emergency,
 *      whatever the reason (`claim:owner_alert:subject:<subject id>` when the subject id
 *      is a safe id); for any other trigger it carries the task's reason
 *      (`claim:<trigger id>:subject:<subject id>:<owner task reason>`), so a dead letter
 *      and an uncertain hold of one subject are two tasks. No address, text or fact
 *      value is in a task, and every id in one is a safe id (read.ts safeId) or null.
 *  C9  (E-27) A send carries the payload exactly as it is to be transmitted and its
 *      hash: deps.hash(canonicalPayload(payload)), SHA-256 when the hasher is
 *      src/adapters/hash/sha256.ts. The hasher is called on nothing else, and never on
 *      a text that is not a send payload of claimSendPayloadSchema's shape. Where the
 *      trigger needs the owner's approval per send, the approval's payload_sha256 must
 *      equal it, else payload_hash_mismatch (so an approval made under another
 *      algorithm never approves). A hasher that is missing, throws, or answers anything
 *      but 64 lower-case hex characters sends nothing: the fault hash_unavailable (C12).
 *      The runner transmits effect.payload itself, after checking the hash once more
 *      with ports.hasher (C13).
 *  C10 A plan holds exactly one effect that is not an owner_task (its disposition; a
 *      `failed` effect is one). The owner alert's send names, in on_failure, the urgent
 *      task the runner raises if the transmission fails or its own check refuses it
 *      (C13); no other send has one.
 *  C11 (E-26; amended 2026-11-21, ruling 3, CLM-3; FOR BOBBY AND COUNSEL TO CHECK) A row
 *      of STOP_CONFIRMATION_TRIGGER_ID is the one confirmation of one STOP event (see
 *      claim_stop_confirmation.test.ts and claim_review_stop_confirmation.test.ts):
 *        - its candidate's occurrence is STOP_CONFIRMATION_OCCURRENCE exactly, else
 *          row_mismatch: the key is keyOf(trigger, contact, the STOP event's id, that
 *          constant), so nothing the row supplies makes a second key for one STOP, and a
 *          second row for the same STOP under any other occurrence is a skip;
 *        - its message's template_id is the one business[STOP_CONFIRMATION_TEMPLATE_FIELD]
 *          names, compared exactly. When that field is absent, not text or empty
 *          nothing is sent: the skip confirmation_not_configured with an owner task
 *          (reason and detail confirmation_not_configured, normal urgency). Another
 *          template id is template_not_approved, with no task;
 *        - the message's required facts are read as for any send: required_facts a list
 *          of fact names and facts a record (else invalid_input), each required fact
 *          present (else missing_fact);
 *        - the STOP was recorded at or before now and at most STOP_CONFIRMATION_MAX_AGE_MS
 *          before it (an older one is window_passed), and now is not after the
 *          candidate's latest_at (window_passed);
 *        - everything the first round pinned (claim_stop_confirmation.test.ts) still holds.
 *  C12 (new 2026-11-21, ruling 4, CLM-4) Faults are not skips. A fault that may be
 *      transient is the disposition { kind: "failed", fault } with a code of
 *      CLAIM_FAULT_CODES: hash_unavailable (the hasher is missing, threw or answered
 *      malformed) and facts_incomplete (the facts record, or a list the trigger needs,
 *      is absent, unreadable or not a list: events and history, and for a customer
 *      trigger contact_addresses, an item of which without an address is unreadable).
 *      When the facts reader rejects, the runner plans with `facts: undefined`, which is
 *      that same fault. The runner carries a fault out with markFailed(row, fault): the
 *      attempt counts, the row returns to the queue, and at the retry limit it is dead
 *      with its owner task (C7). The owner alert raises its urgent task on EVERY fault,
 *      the first included (reason owner_alert_failed, detail the fault code), before the
 *      queue is written; a customer fault raises none until the row is dead. Refusals on
 *      the merits (an opt-out, consent, a switch off, row_mismatch, address_changed,
 *      payload_hash_mismatch and the rest of CLAIM_SKIP_REASONS) stay terminal skips.
 *  C13 (new 2026-11-21, ruling 2, CLM-2) The runner's own check of a send, in this
 *      order: the key is the row's (else the skip row_mismatch); the payload is plain data
 *      of the contract's shape (else the skip invalid_input; the hasher is not called);
 *      ports.hasher gives a well-formed hash (else the fault hash_unavailable, C12); it
 *      equals effect.payload_hash (else the skip payload_hash_mismatch). When the send
 *      carries on_failure (the owner alert), every one of these refusals raises the
 *      urgent task BEFORE the row is written: { ...on_failure, reason:
 *      "owner_alert_skipped", detail: <the skip reason> } for a skip, and { ...on_failure,
 *      reason: "owner_alert_failed", detail: "hash_unavailable" } for the fault. A
 *      hasher that throws on its second call (the runner's) therefore yields exactly
 *      one task and no transmission. For any other send the same refusals are carried
 *      out without a task: the skips as skips, the fault by markFailed.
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

/**
 * C11: the one occurrence a STOP confirmation's candidate may carry. The confirmation's
 * key is keyOf(STOP_CONFIRMATION_TRIGGER_ID, contact, the STOP event's id, this).
 */
export const STOP_CONFIRMATION_OCCURRENCE = "stop_confirmation";

/**
 * C11: the field of the business record (ClaimFacts.business, read from configuration)
 * that names the one template id a STOP confirmation may be sent with. Absent, not text
 * or empty: no confirmation is sent and the owner is told.
 */
export const STOP_CONFIRMATION_TEMPLATE_FIELD = "stop_confirmation_template_id";

/**
 * C11: a STOP is confirmed only within this long after it was recorded (24 hours, the
 * coordinator's ruling 3; the owner's and counsel's number to change).
 */
export const STOP_CONFIRMATION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * C7: the most times one queue row may be leased. The specification sets no number
 * (E-20 bounds only failed attempts); 5 is the coordinator's default (ruling 5). The
 * lease statement increments ClaimQueueRow.claims; this unit only reads it.
 */
export const MAX_CLAIMS = 5;

/** History statuses of a claimed row's own records that are still in flight (C5). */
export const OWN_ROW_IN_FLIGHT_STATUSES = Object.freeze([
	"queued",
	"leased",
	"pending_approval",
	"approved",
] as const);

/**
 * History statuses of a claimed row's own records that delivered nothing and may be
 * retried (C5, ruling 6): left out of history like the in-flight ones. Every other
 * status of a row with the claimed key (sent, skipped, dead) blocks: already_sent.
 */
export const OWN_ROW_RETRY_STATUSES = Object.freeze([
	"failed",
	"cancelled",
] as const);

/** The error code recorded when the sender port throws (never the thrown text). */
export const SENDER_THREW_CODE = "sender_threw";

/**
 * C12: faults of a claim that may be transient. Never skip reasons: a fault is the
 * disposition `failed`, carried out by markFailed, and retried up to the retry limit.
 */
export const CLAIM_FAULT_CODES = Object.freeze([
	"hash_unavailable",
	"facts_incomplete",
] as const);
export type ClaimFaultCode = (typeof CLAIM_FAULT_CODES)[number];

/**
 * Skip reasons the planner adds to the engine's own (decide.ts SKIP_REASONS). Since
 * ruling 4 the faults hash_unavailable and facts_incomplete are not among them (C12).
 */
export const CLAIM_ONLY_SKIP_REASONS = Object.freeze([
	"row_invalid",
	"row_mismatch",
	"address_changed",
	"address_not_normalisable",
	"channel_unknown",
	"instant_not_normalisable",
	"payload_hash_mismatch",
	"stop_not_found",
	"confirmation_not_configured",
] as const);
export const CLAIM_SKIP_REASONS = Object.freeze([
	...SKIP_REASONS,
	...CLAIM_ONLY_SKIP_REASONS,
] as const);
export type ClaimSkipReason = (typeof CLAIM_SKIP_REASONS)[number];

export const DEAD_REASONS = Object.freeze([
	"retry_limit",
	"claim_limit",
] as const);
export type DeadReason = (typeof DEAD_REASONS)[number];

export const OWNER_TASK_REASONS = Object.freeze([
	"opt_out_uncertain",
	"owner_alert_skipped",
	"owner_alert_failed",
	"dead_letter",
	"confirmation_not_configured",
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
	/**
	 * The business name the message is sent under: business.name whenever it is text.
	 * It can be null only for the owner alert, which the engine lets go with no name set;
	 * every other message without a name is refused (business_name_not_set, E-16).
	 */
	sender: z.string().nullable(),
	template_version: z.string().nullable(),
});
export type ClaimSendPayload = z.infer<typeof claimSendPayloadSchema>;

export const ownerTaskEffectSchema = z.strictObject({
	kind: z.literal("owner_task"),
	urgency: z.enum(OWNER_TASK_URGENCIES),
	reason: z.enum(OWNER_TASK_REASONS),
	/** The skip reason, dead reason, fault code or error code behind the task; a code, never text. */
	detail: z.string().max(64).nullable(),
	/**
	 * C8: for the owner alert one per emergency (trigger and subject), whatever the reason;
	 * for any other trigger one per (trigger, subject, task reason). The port keeps one
	 * OPEN task per key (ClaimOwnerTaskPort).
	 */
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
/** C12: a fault that may be transient; the runner carries it out with markFailed. */
export const failedEffectSchema = z.strictObject({
	kind: z.literal("failed"),
	fault: z.enum(CLAIM_FAULT_CODES),
});

export const claimEffectSchema = z.discriminatedUnion("kind", [
	sendEffectSchema,
	rescheduleEffectSchema,
	awaitApprovalEffectSchema,
	skipEffectSchema,
	ownerTaskEffectSchema,
	deadEffectSchema,
	failedEffectSchema,
]);
export type SendEffect = z.infer<typeof sendEffectSchema>;
export type RescheduleEffect = z.infer<typeof rescheduleEffectSchema>;
export type AwaitApprovalEffect = z.infer<typeof awaitApprovalEffectSchema>;
export type SkipEffect = z.infer<typeof skipEffectSchema>;
export type OwnerTaskEffect = z.infer<typeof ownerTaskEffectSchema>;
export type DeadEffect = z.infer<typeof deadEffectSchema>;
export type FailedEffect = z.infer<typeof failedEffectSchema>;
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
	/** Failed attempts so far: failed transmissions and faults (C12). */
	readonly attempts: number;
	/**
	 * Times this row has been leased, this lease included (so at least 1). Incremented by
	 * the lease statement in the same write that sets the lease, never by this unit; past
	 * MAX_CLAIMS the row is dead (C7).
	 */
	readonly claims: number;
}

/**
 * Everything read fresh for one claim. Untrusted plain data: the planner reads it as
 * `unknown`. `candidate`, `consents`, `approval`, `business`, `settings` and `switches`
 * are the parts of decide()'s input of the same names; `events` items may also carry a
 * `contact_id`; `history` holds every outbound_messages and follow_up_queue row that
 * could matter, the claimed row, its approval row and the records of its earlier failed
 * attempts included (C5 decides which of the row's own records block). `business`
 * also carries STOP_CONFIRMATION_TEMPLATE_FIELD (C11).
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
	/**
	 * The row's own key, passed on EVERY transmission, a re-claim's and a retry's
	 * included (never a key made per attempt). Same key, same message: the sender must
	 * not deliver it twice. A sender adapter for a provider without idempotency keeps its
	 * own ledger, unique on this key, written before it transmits (CLM-5).
	 */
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
	/**
	 * One more failed attempt; the row returns to the queue. `error_code` is a code only:
	 * one of SEND_ERROR_CODES, SENDER_THREW_CODE or a ClaimFaultCode (C12).
	 */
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

/**
 * The owner's task list. It de-duplicates among OPEN tasks only: a raise whose
 * dedupe_key matches an open task updates that task's `detail` and opens nothing; a raise
 * whose key matches only closed tasks (or none) opens a new task (C8, CLM-8).
 */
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
	/**
	 * The sender's error code (one of SEND_ERROR_CODES, else SENDER_THREW_CODE: a code the
	 * sender answers outside that list is never recorded as given) or the fault code
	 * (C12); null unless status is "failed".
	 */
	readonly error_code: string | null;
	readonly provider_message_id: string | null;
}
