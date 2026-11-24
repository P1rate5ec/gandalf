/**
 * Status vocabularies shared by domain rules and the database schema.
 * The database enums in src/db/schema.ts must list exactly these values.
 */
export const LEAD_KINDS = ["construction", "product", "general"] as const;
export type LeadKind = (typeof LEAD_KINDS)[number];

export const LEAD_STATUSES = [
	"new",
	"contacted",
	"qualified",
	"estimate_scheduled",
	"quoted",
	"won",
	"lost",
] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

export const TASK_KINDS = [
	"callback",
	"estimate_request",
	"follow_up",
	"urgent",
	"review_unverified",
	"product_inquiry",
	"message_approval",
	"offer_review",
	"appointment_change_notice",
] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

export const TASK_STATUSES = [
	"open",
	"in_progress",
	"done",
	"cancelled",
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const APPOINTMENT_STATUSES = [
	"booked",
	"cancelled",
	"completed",
	"no_show",
] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

export const PRODUCT_REQUEST_KINDS = [
	"hold",
	"quote",
	"order_inquiry",
	"proposed_agreement",
] as const;
export type ProductRequestKind = (typeof PRODUCT_REQUEST_KINDS)[number];

export const PRODUCT_REQUEST_STATUSES = [
	"pending_owner_approval",
	"approved",
	"rejected",
	"cancelled",
	"fulfilled",
] as const;
export type ProductRequestStatus = (typeof PRODUCT_REQUEST_STATUSES)[number];

export const PENDING_ACTION_STATUSES = [
	"proposed",
	"confirmed",
	"superseded",
	"expired",
	"declined",
	"failed",
] as const;
export type PendingActionStatus = (typeof PENDING_ACTION_STATUSES)[number];

export const CALL_END_REASONS = [
	"caller_hangup",
	"assistant_hangup",
	"transferred",
	"voicemail",
	"limit_reached",
	"provider_failure",
	"internal_failure",
] as const;
export type CallEndReason = (typeof CALL_END_REASONS)[number];

export const RECORDING_CONSENTS = [
	"not_applicable",
	"not_asked",
	"granted",
	"declined",
] as const;
export type RecordingConsent = (typeof RECORDING_CONSENTS)[number];

export const TURN_ROLES = ["caller", "assistant", "system"] as const;
export type TurnRole = (typeof TURN_ROLES)[number];

export const TURN_KINDS = ["speech", "dtmf", "silence", "event"] as const;
export type TurnKind = (typeof TURN_KINDS)[number];

export const ACTOR_TYPES = [
	"receptionist",
	"owner",
	"admin",
	"system",
] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

export const NEGOTIATION_POLICY_STATUSES = [
	"draft",
	"active",
	"retired",
] as const;
export type NegotiationPolicyStatus =
	(typeof NEGOTIATION_POLICY_STATUSES)[number];

export const NEGOTIATION_DECISIONS = [
	"disabled",
	"accept",
	"counter",
	"reject",
	"escalate",
	"stopped",
] as const;
export type NegotiationDecisionKind = (typeof NEGOTIATION_DECISIONS)[number];

export const OUTBOUND_MESSAGE_STATUSES = [
	"pending_approval",
	"approved",
	"sent",
	"failed",
	"cancelled",
] as const;
export type OutboundMessageStatus = (typeof OUTBOUND_MESSAGE_STATUSES)[number];

export const CONSENT_KINDS = [
	"ai_disclosure",
	"recording",
	"sms",
	"email",
] as const;
export type ConsentKind = (typeof CONSENT_KINDS)[number];

/**
 * How a contact's phone_e164 became known (R-06/R-16 identity binding): from the
 * call's own caller ID line, or only because a caller said it. A stated number is
 * never an identity for self-service.
 */
export const PHONE_OWNERSHIPS = ["caller_id", "stated"] as const;
export type PhoneOwnership = (typeof PHONE_OWNERSHIPS)[number];

/** Text columns with a check constraint (migration 0011), not database enums. */
export const OWNER_ALERT_KINDS = ["emergency"] as const;
export type OwnerAlertKind = (typeof OWNER_ALERT_KINDS)[number];

export const OWNER_ALERT_STATUSES = [
	"queued",
	"sent",
	"failed",
	"cancelled",
] as const;
export type OwnerAlertStatus = (typeof OWNER_ALERT_STATUSES)[number];
