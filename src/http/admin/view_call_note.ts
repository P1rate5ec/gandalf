import type { CallView } from "../../services/inspection.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { isWords } from "./view_call_words.js";

/**
 * The note's place on a call page. Until notes are written (F-01 replaces this body and nothing
 * else) it says so. The stored summary is counts, not a note, and is in Details.
 */
export function callNote(view: CallView, _fmt: Formatter): SafeHtml {
	const words =
		view.call.endedAt === null
			? "This call has not ended."
			: `There is no note for this call yet.${view.turns.some(isWords) ? " The words are below." : ""}`;
	return html`<section id="note" class="panel call-note" aria-label="Note"><h2>Note</h2><p>${words}</p></section>`;
}
