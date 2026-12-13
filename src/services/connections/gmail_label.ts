import type { GmailPort } from "../../adapters/google_gmail/port.js";

/*
 * Which Gmail mail is read (review F-6 of 2026-12-13, D-161): only one label the owner chose, never
 * the whole inbox by default. With no choice made, the label named "Gandalf" (any case) is used when
 * his Gmail has one; a filter in Gmail can put inquiries there. `pnpm connect label <name>` picks
 * another, INBOX included if he really wants every message read.
 */

export const DEFAULT_LABEL_NAME = "Gandalf";

export const NO_LABEL_NOTE = `No Gmail label is chosen, so nothing was read. Make a label named "${DEFAULT_LABEL_NAME}" in Gmail and put inquiries in it (a Gmail filter can do this), or pick a label with: pnpm connect label <name>`;

/** The owner's "Gandalf" label, or undefined when there is none or the list cannot be read. */
export async function gandalfLabel(
	gmail: Pick<GmailPort, "labels">,
): Promise<{ id: string; name: string } | undefined> {
	try {
		const labels = await gmail.labels();
		if (!labels.ok) return undefined;
		return labels.value.find(
			(l) => l.name.toLowerCase() === DEFAULT_LABEL_NAME.toLowerCase(),
		);
	} catch {
		return undefined;
	}
}
