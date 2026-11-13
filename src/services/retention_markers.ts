/*
 * The one definition of the markers that replace erased text (R-21 contact erase,
 * O-6 age purge). Both erasers write them and the age purge's planner reads them to
 * leave an already-blanked row alone, so each marker exists only here.
 */

/** Text erased by the contact erase (`pnpm contact:delete`, or the age purge's erase). */
export const DELETED = "[deleted]";
/** Text erased because it expired (the age purge). */
export const EXPIRED = "[expired]";
/** A task's title after the contact erase. */
export const TASK_DELETED = "Details removed (contact deleted)";
/** A task's title after the age purge. */
export const TASK_EXPIRED = "Details removed (expired)";
/** A tool invocation's result after the contact erase. */
export const INVOCATION_DELETED: { readonly deleted: true } = Object.freeze({
	deleted: true,
});
/** A tool invocation's result after the age purge. */
export const INVOCATION_EXPIRED: { readonly expired: true } = Object.freeze({
	expired: true,
});
