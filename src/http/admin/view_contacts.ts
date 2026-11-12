import type { ContactListRow, ContactView } from "../../services/inspection.js";
import { type Formatter, maskEmail, maskPhone } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { badge, flags, page, statusBadge, table } from "./layout.js";

const text = (value: string | null | undefined): string => value ?? "-";

function verified(row: {
	name_verified: boolean;
	phone_verified: boolean;
	email_verified: boolean;
}): SafeHtml {
	const parts = [
		row.name_verified ? "name" : "",
		row.phone_verified ? "phone" : "",
		row.email_verified ? "email" : "",
	].filter((p) => p !== "");
	return parts.length === 0
		? badge("unverified")
		: badge(`verified: ${parts.join(", ")}`, "done");
}

export function contactsPage(
	rows: readonly ContactListRow[],
	fmt: Formatter,
): SafeHtml {
	return page({
		title: "Contacts",
		active: "/contacts",
		fmt,
		body: html`<h1>Contacts</h1>
<p class="lede">Newest first. Numbers and emails are masked here; open a contact for the full record. The id is what <span class="mono">pnpm contact:delete --contact-id</span> takes: select it and copy.</p>
${table(
	"Contacts",
	["Name", "Phone", "Email", "Verified", "Flags", "Contact id"],
	rows.map(
		(c) => html`<tr>
<td>${c.is_deleted ? "-" : html`<a href="/contacts/${c.id}">${text(c.full_name)}</a>`}${c.is_deleted ? html`<a href="/contacts/${c.id}">(open)</a>` : ""}</td>
<td class="mono">${c.is_deleted ? "-" : maskPhone(c.phone_e164)}</td>
<td class="mono">${c.is_deleted ? "-" : maskEmail(c.email)}</td>
<td>${c.is_deleted ? "-" : verified(c)}</td>
<td>${flags(c)}${c.is_deleted ? badge("deleted", "urgent") : ""}</td>
<td class="mono copy">${c.id}</td>
</tr>`,
	),
	"No contacts yet.",
)}`,
	});
}

export function contactPage(view: ContactView, fmt: Formatter): SafeHtml {
	const { contact } = view;
	const deleted = contact.deletedAt !== null;
	return page({
		title: "Contact",
		active: "/contacts",
		fmt,
		body: html`<h1>Contact ${flags({ is_seeded: contact.isSeeded })}${deleted ? badge("deleted", "urgent") : ""}</h1>
${deleted ? html`<p class="note">Personal data for this contact was deleted on ${fmt.time(contact.deletedAt)}. Only the id and counts remain.</p>` : ""}
<dl class="facts">
<dt>Contact id</dt><dd class="mono copy">${contact.id}</dd>
<dt>Name</dt><dd>${text(contact.fullName)}</dd>
<dt>Phone</dt><dd class="mono">${text(contact.phoneE164)}</dd>
<dt>Email</dt><dd>${text(contact.email)}</dd>
<dt>Preferred contact</dt><dd>${text(contact.preferredContactMethod)}</dd>
<dt>Verified</dt><dd>${verified({ name_verified: contact.nameVerifiedAt !== null, phone_verified: contact.phoneVerifiedAt !== null, email_verified: contact.emailVerifiedAt !== null })}</dd>
<dt>Created</dt><dd>${fmt.time(contact.createdAt)}</dd>
<dt>Notes</dt><dd>${text(contact.notes)}</dd>
</dl>
<h2>Job sites</h2>
${table(
	"Job sites",
	["Address", "Verified", "Notes"],
	view.job_sites.map(
		(j) =>
			html`<tr><td>${j.addressText}</td><td>${j.addressVerifiedAt === null ? badge("unverified") : badge("verified", "done")}</td><td>${text(j.notes)}</td></tr>`,
	),
	"No job sites.",
)}
<h2>Calls</h2>
${table(
	"Calls",
	["Started", "From", "End reason", "Flags"],
	view.calls.map(
		(c) =>
			html`<tr><td><a href="/calls/${c.id}">${fmt.time(c.started_at)}</a></td><td class="mono">${maskPhone(c.from_e164)}</td><td>${text(c.end_reason)}</td><td>${c.urgent ? badge("urgent", "urgent") : ""}${flags(c)}</td></tr>`,
	),
	"No calls linked to this contact.",
)}
<h2><a href="/leads">Leads</a></h2>
${table(
	"Leads",
	["Created", "Kind", "Status", "Job", "Call"],
	view.leads.map(
		(l) =>
			html`<tr><td>${fmt.time(l.created_at)}</td><td>${l.kind}</td><td>${statusBadge(l.status)}</td><td>${text(l.job_type)}</td><td>${l.call_id === null ? "-" : html`<a href="/calls/${l.call_id}">call</a>`}</td></tr>`,
	),
	"No leads.",
)}
<h2><a href="/appointments">Appointments</a></h2>
${table(
	"Appointments",
	["Starts", "Ends", "Status", "Purpose"],
	view.appointments.map(
		(a) =>
			html`<tr><td>${fmt.time(a.starts_at)}</td><td>${fmt.time(a.ends_at)}</td><td>${statusBadge(a.status)}</td><td>${text(a.purpose)}</td></tr>`,
	),
	"No appointments.",
)}
<h2><a href="/tasks">Tasks</a></h2>
${table(
	"Tasks",
	["Created", "Kind", "Status", "Title"],
	view.tasks.map(
		(t) =>
			html`<tr><td>${fmt.time(t.created_at)}</td><td>${t.kind.replaceAll("_", " ")}</td><td>${statusBadge(t.status)}</td><td>${t.call_id === null ? t.title : html`<a href="/calls/${t.call_id}">${t.title}</a>`}</td></tr>`,
	),
	"No tasks.",
)}`,
	});
}
