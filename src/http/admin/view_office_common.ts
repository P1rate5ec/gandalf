import { sentenceCase } from "../../domain/design/owner_words.js";
import { CHANNELS } from "../../services/office/messages.js";
import { type Field, field } from "./components.js";
import { html, raw, type SafeHtml } from "./html.js";

/** The forms of the office pages. Every field is plain text; the service checks each one. */

export function officeForm(
	action: string,
	label: string,
	fields: readonly Field[] = [],
	hidden: Readonly<Record<string, string>> = {},
): SafeHtml {
	return html`<form class="desk-card desk-actions" method="post" action="/office/${action}">${hiddenInputs(hidden)}${fields.map(field)}<button type="submit">${label}</button></form>`;
}

/** One button; hidden fields only. */
export function officeButton(
	action: string,
	label: string,
	hidden: Readonly<Record<string, string>>,
	look: "" | "primary" = "",
): SafeHtml {
	return html`<form class="desk-actions" method="post" action="/office/${action}">${hiddenInputs(hidden)}<button type="submit"${look === "" ? "" : html` class="btn-primary"`}>${label}</button></form>`;
}

/** A form with one large text box (on its own page: lists stay free of text boxes). */
export function officeTextForm(
	action: string,
	label: string,
	box: { name: string; hint: string; value?: string; example?: string },
	fields: readonly Field[] = [],
	hidden: Readonly<Record<string, string>> = {},
): SafeHtml {
	return html`<form class="desk-card desk-form" method="post" action="/office/${action}">${hiddenInputs(hidden)}${fields.map(field)}<label class="field"><span>${sentenceCase(box.hint)}</span><textarea name="${box.name}" placeholder="${box.example ?? ""}" rows="10" cols="60">${box.value ?? ""}</textarea></label><button type="submit" class="btn-primary">${label}</button></form>`;
}

function hiddenInputs(hidden: Readonly<Record<string, string>>): SafeHtml {
	return html`${Object.entries(hidden).map(
		([name, value]) =>
			html`<input type="hidden" name="${name}" value="${value}">`,
	)}`;
}

export const OFFICE_NOTE =
	"A document you send waits for your yes first. No money moves here.";

export const percent = (bps: number): string =>
	bps === 0 ? "-" : `${(bps / 100).toString()}%`;

export const BLANK: SafeHtml = raw("");

/** A document whose message is made and not yet released. */
export const RELEASE_NOTE = html`<p class="note note-neutral">Its message waits for your release of exactly its words and address: ask your assistant for the messages that wait. Until then nothing counts as sent.</p>`;
export const SENT_HOW: readonly Field[] = [
	["channel", "how", "email", CHANNELS],
];
