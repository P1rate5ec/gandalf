import type { Result } from "../../domain/shared/result.js";

/*
 * What every act on the owner's pages answers (F-03a). A form carries the moment its row last
 * changed, in milliseconds; the act compares it whole. The status is asked before the moment, so
 * a second click says what the row already is, not that it changed.
 */

export type ActRefusal =
	| { readonly code: "not_found" }
	/** done, cancelled, closed, added, cleared, or the status a lead is already at. */
	| { readonly code: "already"; readonly state: string }
	| { readonly code: "stale" }
	| { readonly code: "not_allowed"; readonly message: string };

export type ActResult<T> = Result<T, ActRefusal>;

export const NOT_FOUND: { ok: false; error: ActRefusal } = {
	ok: false,
	error: { code: "not_found" },
};
export const STALE: { ok: false; error: ActRefusal } = {
	ok: false,
	error: { code: "stale" },
};
export const already = (state: string): { ok: false; error: ActRefusal } => ({
	ok: false,
	error: { code: "already", state },
});
export const notAllowed = (
	message: string,
): { ok: false; error: ActRefusal } => ({
	ok: false,
	error: { code: "not_allowed", message },
});

/** The open statuses of a task. */
export const OPEN_TASK = ["open", "in_progress"] as const;
export const isOpenTask = (status: string): boolean =>
	(OPEN_TASK as readonly string[]).includes(status);

/**
 * True when the moment the form was shown is not the row's moment, to the millisecond. A number
 * that is none (NaN, infinite, not whole) is never the row's moment.
 */
export function isStale(row: { updatedAt: Date }, seen_ms: number): boolean {
	if (!Number.isSafeInteger(seen_ms)) return true;
	return row.updatedAt.getTime() !== seen_ms;
}
