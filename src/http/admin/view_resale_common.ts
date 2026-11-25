import { type Field, field } from "./components.js";
import { html, type SafeHtml } from "./html.js";
import { buttonForm } from "./view_functions.js";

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
	)}${fields.map(field)}<button type="submit">${label}</button></form>`;
}

export const act = (
	name: string,
	label: string,
	fields: Readonly<Record<string, string>> = {},
): SafeHtml => buttonForm(`/resale/${name}`, label, fields);

export const MINOR = "in cents: 2500 is 25.00";

/** A date and time as the forms take it. */
export const instantField = (name: string, called: string): Field => [
	name,
	`${called} (date, time and zone)`,
	undefined,
	undefined,
	"2026-11-24T10:00-05:00",
];

export const RESALE_LEDE =
	"A reply, a receipt and a listing start as drafts; a sale and a published listing are records of what you did.";
