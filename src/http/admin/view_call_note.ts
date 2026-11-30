import type { CallView } from "../../services/inspection.js";
import { pill } from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";

type Note = CallView["note"];

function linesOf(note: Note): readonly string[] {
	switch (note?.state) {
		case "note":
			return note.lines;
		case "not_ended":
			return ["This call has not ended."];
		case "not_kept":
			return ["No longer kept."];
		default:
			return ["This note could not be built."];
	}
}

/** The note of the call, as built for this page: its lines are text and nothing else. */
export function callNote(view: CallView, _fmt: Formatter): SafeHtml {
	const { note } = view;
	const labels = note?.state === "note" ? note.labels : [];
	return html`<section id="note" class="panel call-note" aria-label="Note"><h2>Note</h2>${labels.length === 0 ? "" : html`<div>${labels.map((words) => pill(words))}</div>`}${linesOf(note).map((line) => html`<p>${line}</p>`)}</section>`;
}
