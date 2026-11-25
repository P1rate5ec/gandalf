import { html, type SafeHtml } from "./html.js";
import { buttonForm } from "./view_functions.js";

export type Field = readonly [name: string, hint: string, value?: string];

/** A form the owner types into. Every field is plain text; the server checks each one. */
export function form(
	name: string,
	label: string,
	fields: readonly Field[],
	hidden: Readonly<Record<string, string>> = {},
): SafeHtml {
	return html`<form class="desk-card desk-actions" method="post" action="/resale/${name}">${Object.entries(
		hidden,
	).map(
		([key, value]) =>
			html`<input type="hidden" name="${key}" value="${value}">`,
	)}${fields.map(
		([key, hint, value]) =>
			html`<input type="text" name="${key}" placeholder="${hint}" aria-label="${hint}" autocomplete="off" value="${value ?? ""}">`,
	)}<button type="submit">${label}</button></form>`;
}

export const act = (
	name: string,
	label: string,
	fields: Readonly<Record<string, string>> = {},
): SafeHtml => buttonForm(`/resale/${name}`, label, fields);

export const MINOR = "in whole minor units, 2500 is 25.00";

export const RESALE_LEDE =
	"Nothing on this page is posted, sent or charged. A reply, a receipt and a listing are drafts; a sale and a published listing are records of what you did.";
