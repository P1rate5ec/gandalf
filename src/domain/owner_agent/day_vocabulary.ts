/** The stored words of schedules, proposed facts and unanswered questions. */

export const SCHEDULE_KINDS = Object.freeze(["reminder", "standing"] as const);
export type ScheduleKind = (typeof SCHEDULE_KINDS)[number];

export const SCHEDULE_STATES = Object.freeze([
	"active",
	"done",
	"cancelled",
] as const);

export const PROPOSAL_STATES = Object.freeze([
	"proposed",
	"confirmed",
	"declined",
	"superseded",
] as const);
export type ProposalState = (typeof PROPOSAL_STATES)[number];

export const PROPOSAL_SOURCES = Object.freeze([
	"onboarding",
	"assistant",
	"inspection_ui",
	// D-164: read from the owner's website, with the page and its words beside it.
	"website",
] as const);
export type ProposalSource = (typeof PROPOSAL_SOURCES)[number];

export const UNANSWERED_KINDS = Object.freeze([
	"fact",
	"service",
	"area",
	"product",
] as const);
export type UnansweredKind = (typeof UNANSWERED_KINDS)[number];

export const UNANSWERED_STATES = Object.freeze([
	"open",
	"answered",
	"dismissed",
] as const);
