import { APPROVAL_STATES } from "../approvals/vocabularies.js";

/** The owner agent's stored words; the database checks are built from them. */

/** States of a task (what the owner asked) and of each agent run inside it. */
export const OWNER_RUN_STATES = Object.freeze([
	"running",
	"waiting_approval",
	"waiting_owner",
	"done",
	"failed",
	"stopped",
	"over_budget",
] as const);
export type OwnerRunState = (typeof OWNER_RUN_STATES)[number];

export const LIVE_RUN_STATES: readonly OwnerRunState[] = Object.freeze([
	"running",
	"waiting_approval",
	"waiting_owner",
]);

/** Where the text came from. Voice, when it exists, calls the same plain-text function. */
export const OWNER_TASK_SOURCES = Object.freeze([
	"assistant_page",
	"terminal",
	"voice",
	/** A standing task the owner approved; the owner server starts it. */
	"schedule",
	/** Asked from the owner's paired phone (`POST /ask`, migration 0020, review m6). */
	"owner_phone",
	/** A routine's run (migration 0022, D-156): the owner server starts it when it is due. */
	"recurring",
] as const);
export type OwnerTaskSource = (typeof OWNER_TASK_SOURCES)[number];

export const OWNER_STEP_KINDS = Object.freeze([
	"model",
	"tool_call",
	"tool_result",
	"approval",
	"note",
] as const);
export type OwnerStepKind = (typeof OWNER_STEP_KINDS)[number];

/** The owner's event stream; each event carries plain words to say. */
export const OWNER_EVENT_KINDS = Object.freeze([
	"task_started",
	"agent_started",
	"agent_finished",
	"question",
	"question_answered",
	"approval_requested",
	"approval_answered",
	"session_handover",
	"skill_quarantined",
	"task_finished",
	"reminder",
	"briefing",
	"debrief",
	/** What a routine's run found or did (migration 0022, D-156). */
	"routine_result",
] as const);
export type OwnerEventKind = (typeof OWNER_EVENT_KINDS)[number];

export const OWNER_QUESTION_STATES = Object.freeze([
	"open",
	"answered",
	"withdrawn",
] as const);

export const OWNER_SKILL_STATES = Object.freeze([
	"quarantined",
	"approved",
	"refused",
] as const);

/** The approval states of src/domain/approvals, unchanged. */
export const OWNER_APPROVAL_STATES = APPROVAL_STATES;

export const DECIDED_VIA = Object.freeze([
	"inspection_ui",
	"owner_terminal",
	/** The signed-in owner's spoken yes or no (the owner's ruling of 2026-11-24). */
	"owner_voice",
	/** The owner's paired phone (src/owner/phone_api), after its own biometric check. */
	"owner_phone",
] as const);
export type DecidedVia = (typeof DECIDED_VIA)[number];
