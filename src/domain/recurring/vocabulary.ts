/** The stored words of routines (migration 0022); the database checks are built from them. */

/** active: runs on its schedule. paused: kept, does not run. deleted: gone from every list. */
export const ROUTINE_STATES = Object.freeze([
	"active",
	"paused",
	"deleted",
] as const);
export type RoutineState = (typeof ROUTINE_STATES)[number];

/** Where the owner confirmed it. */
export const ROUTINE_VIA = Object.freeze([
	"owner_phone",
	"assistant",
	"inspection_ui",
] as const);
export type RoutineVia = (typeof ROUTINE_VIA)[number];

/**
 * A run: due (the clock or "run now" asked for it; it waits for the owner's assistant), running
 * (an owner-agent task is carrying it out), waiting_approval (a step waits for the owner: a draft,
 * a send, a payment), then done, failed, stopped, or cancelled (the routine was paused or deleted
 * before the assistant took it).
 */
export const RUN_STATES = Object.freeze([
	"due",
	"running",
	"waiting_approval",
	"done",
	"failed",
	"stopped",
	"cancelled",
] as const);
export type RunState = (typeof RUN_STATES)[number];

export const LIVE_RUN_STATES: readonly RunState[] = Object.freeze([
	"due",
	"running",
	"waiting_approval",
]);

export const RUN_TRIGGERS = Object.freeze(["schedule", "run_now"] as const);
export type RunTrigger = (typeof RUN_TRIGGERS)[number];
