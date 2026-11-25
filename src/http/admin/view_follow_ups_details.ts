import type { FollowUpsView } from "../../services/follow_ups/console.js";
import { block, col, details, table } from "./components.js";
import { html, type SafeHtml } from "./html.js";

/**
 * The forms of "Waiting and sent" where a record is named by its id or code, and the settings.
 * They sit in the page's Details block until the records have buttons of their own (C9).
 */

/** A form the owner types into. Every field is plain text; the server checks each one. */
function typed(
	name: string,
	label: string,
	fields: readonly (readonly [name: string, hint: string, value?: string])[],
): SafeHtml {
	return html`<form class="desk-card desk-actions" method="post" action="/follow-ups/${name}">${fields.map(
		([field, hint, value]) =>
			html`<input type="text" name="${field}" placeholder="${hint}" aria-label="${hint}" autocomplete="off" value="${value ?? ""}">`,
	)}<button type="submit">${label}</button></form>`;
}

export function recordByHand(view: FollowUpsView): SafeHtml {
	return details(
		"Details: record by hand",
		html`${block(
			"Jobs",
			html`${typed("job-create", "Create a job", [
				["contact_id", "Contact id"],
				["service_id", "Service key (optional)"],
			])}${typed("job-next-phase", "Set a follow-up date", [
				["job_id", "Job id"],
				["at", "2030-01-31T15:00:00Z"],
			])}`,
		)}${block(
			"Holds and visits",
			html`${typed("hold-end", "Set the end of a hold", [
				["product_request_id", "Hold id"],
				["expires_at", "2030-01-31T15:00:00Z"],
			])}${typed("visit-type", "Set the kind of a visit", [
				["appointment_id", "Visit id"],
				["type", "estimate_visit, pickup, delivery or owner_call"],
			])}`,
		)}${block(
			"A person",
			html`${typed("consent", "Record consent", [
				["contact_id", "Contact id"],
				["channel", "sms or email", "sms"],
				["purpose", "transactional, service or marketing"],
				["status", "given or declined", "given"],
				["source", "call, web_form, paper, in_person or message"],
				["wording_version", "Version of the wording"],
			])}${typed("timezone", "Set their time zone", [
				["contact_id", "Contact id"],
				["timezone", "America/Toronto"],
			])}${typed("opt-out", "Opt them out", [
				["contact_id", "Contact id"],
				["channel", "sms or email", "sms"],
			])}${typed("opt-in", "Opt them in again", [
				["contact_id", "Contact id"],
				["channel", "sms or email", "sms"],
			])}${typed("complaint-open", "Open a complaint", [["contact_id", "Contact id"]])}${typed(
				"contact-event",
				"Record an answer",
				[
					["contact_id", "Contact id"],
					["kind", "declined or invalid_number_or_bounce"],
				],
			)}`,
		)}${block(
			"Wording and offers",
			html`${typed("template-draft", "Draft wording", [
				["trigger_id", "Trigger, such as missed_call"],
				["channel", "sms or email", "sms"],
				["body", "{{business_name}}: ... Reply STOP to opt out."],
			])}${typed("announcement", "Prepare an announcement", [["subject", "What is new"]])}${typed(
				"offer-draft",
				"Draft an offer",
				[
					["kind", "referral_reward or repeat_customer"],
					["amount_minor", "Amount in cents, such as 2500"],
					["currency", "CAD"],
				],
			)}`,
		)}${block(
			"Settings",
			html`${table(
				"Settings",
				[col("Setting", "code"), col("Value", "wide")],
				view.settings.map((s) => ({ cells: [s.key, s.value ?? "not set"] })),
			)}${typed("setting", "Set", [
				["key", "Setting"],
				["value", "JSON value; empty to unset"],
			])}`,
		)}`,
	);
}
