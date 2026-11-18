/**
 * Shared settings of the two `pnpm ui:preview` steps (data, then render). This file
 * imports nothing, so either step can read it without joining the other's closure.
 */

/**
 * The preview's "now": the current minute. The simulated calls are moved to the hours
 * before it, so their times sit next to the demo seed's own (which the database stamps
 * with the real time) and the pages read like a working day.
 */
export function previewNow(): Date {
	const ms = Date.now();
	return new Date(ms - (ms % 60_000));
}

/** The preview shows the configured-timezone look; config/business sets none yet (Q-open). */
export const PREVIEW_LOCALE = { timezone: "America/Toronto", currency: "CAD" };

/** Where the data step leaves its database snapshot for the render step (git-ignored). */
export const DEFAULT_SNAPSHOT = "var/ui_preview_work/preview.tar";

/** Where the render step writes the static pages (git-ignored). */
export const DEFAULT_OUT = "var/ui_preview";

/**
 * Written into the database by the data step, and required by the render step, so a
 * snapshot of any other database is refused. It guards against a mistake (pointing
 * `--snapshot` at the wrong file), not against someone with access to the files.
 */
export const PREVIEW_PROVENANCE =
	"nick-ai-os ui:preview data step v1: demo seed and simulator runs only";

/** The marker file in the output folder: the preview's own files, one per line. */
export const MARKER_FILE = ".ui-preview";
