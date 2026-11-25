import { APPOINTMENT_TYPES } from "../../domain/automations/run/settings.js";
import type { FollowUpsView } from "../../services/follow_ups/console.js";
import { block, col, details, type Field, field, table } from "./components.js";
import { html, type SafeHtml } from "./html.js";

/**
 * The forms of "Waiting and sent" where a record is named by its id or code, and the settings.
 * They sit in the page's Details block until the records have buttons of their own (C9).
 */

const CHANNEL: Field = ["channel", "how", "sms", ["sms", "email"]];
const CONTACT: Field = ["contact_id", "contact id"];
const instant = (name: string, called: string): Field => [
	name,
	`${called} (date, time and zone)`,
	undefined,
	undefined,
	"2030-01-31T15:00:00Z",
];

/** A form the owner fills in. The server checks every field. */
function typed(
	name: string,
	label: string,
	fields: readonly Field[],
): SafeHtml {
	return html`<form class="desk-card desk-actions" method="post" action="/follow-ups/${name}">${fields.map(field)}<button type="submit">${label}</button></form>`;
}

export function recordByHand(view: FollowUpsView): SafeHtml {
	return details(
		"Details: record by hand",
		html`${block(
			"Jobs",
			html`${typed("job-create", "Create a job", [
				CONTACT,
				["service_id", "service, or empty"],
			])}${typed("job-next-phase", "Set a follow-up date", [
				["job_id", "job id"],
				instant("at", "when"),
			])}`,
		)}${block(
			"Holds and visits",
			html`${typed("hold-end", "Set the end of a hold", [
				["product_request_id", "hold id"],
				instant("expires_at", "when it ends"),
			])}${typed("visit-type", "Set the kind of a visit", [
				["appointment_id", "visit id"],
				["type", "kind", undefined, APPOINTMENT_TYPES],
			])}`,
		)}${block(
			"A person",
			html`${typed("consent", "Record consent", [
				CONTACT,
				CHANNEL,
				[
					"purpose",
					"what for",
					undefined,
					["transactional", "service", "marketing"],
				],
				["status", "answer", "given", ["given", "declined"]],
				[
					"source",
					"how they said it",
					undefined,
					["call", "web_form", "paper", "in_person", "message"],
				],
				["wording_version", "version of the wording"],
			])}${typed("timezone", "Set their time zone", [
				CONTACT,
				["timezone", "time zone", undefined, undefined, "America/Toronto"],
			])}${typed("opt-out", "Opt them out", [CONTACT, CHANNEL])}${typed(
				"opt-in",
				"Opt them in again",
				[CONTACT, CHANNEL],
			)}${typed("complaint-open", "Open a complaint", [CONTACT])}${typed(
				"contact-event",
				"Record an answer",
				[
					CONTACT,
					[
						"kind",
						"what they answered",
						undefined,
						["declined", "invalid_number_or_bounce"],
					],
				],
			)}`,
		)}${block(
			"Wording and offers",
			html`${typed("template-draft", "Draft wording", [
				["trigger_id", "kind of message", undefined, undefined, "missed_call"],
				CHANNEL,
				[
					"body",
					"words",
					undefined,
					undefined,
					"{{business_name}}: ... Reply STOP to opt out.",
				],
			])}${typed("announcement", "Draft an announcement", [["subject", "what is new"]])}${typed(
				"offer-draft",
				"Draft an offer",
				[
					["kind", "kind", undefined, ["referral_reward", "repeat_customer"]],
					["amount_minor", "amount in cents: 2500 is 25.00"],
					["currency", "currency", undefined, undefined, "CAD"],
				],
			)}`,
		)}${block(
			"Settings",
			html`${table(
				"Settings",
				[col("Setting", "code"), col("Value", "wide")],
				view.settings.map((s) => ({ cells: [s.key, s.value ?? "Not set"] })),
			)}${typed("setting", "Set", [
				["key", "setting"],
				["value", "value, or empty to unset it"],
			])}`,
		)}`,
	);
}
