import { leadSourceWords } from "../../domain/lead/source.js";
import type { ContactListRow, ContactView } from "../../services/inspection.js";
import {
	block,
	col,
	flags,
	label,
	links,
	note,
	pagehead,
	pill,
	said,
	stack,
	statusPill,
	table,
	text,
	verifiedPill,
} from "./components.js";
import { type Formatter, maskEmail, maskPhone } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { icon } from "./icons.js";
import { page } from "./layout.js";

/** On the list: one mint pill per verified field, or a neutral "unverified". */
function verifiedList(row: {
	name_verified: boolean;
	phone_verified: boolean;
	email_verified: boolean;
}): SafeHtml {
	const fields = [
		row.name_verified ? "name" : "",
		row.phone_verified ? "phone" : "",
		row.email_verified ? "email" : "",
	].filter((f) => f !== "");
	return fields.length === 0
		? pill("Unverified")
		: html`${fields.map((f) => verifiedPill(f, true))}`;
}

const deletedPill = (): SafeHtml => pill("Deleted", "flag", " pill-tomb");

export function contactsPage(
	rows: readonly ContactListRow[],
	fmt: Formatter,
): SafeHtml {
	return page({
		title: "Contacts",
		active: "/contacts",
		fmt,
		body: html`${pagehead({
			title: "Contacts",
			lede: "Newest first. Numbers and emails are masked here; open a contact for the full record.",
		})}
${table(
	"Contacts",
	[
		col("Name", "name"),
		col("Phone · Email", "contact"),
		col("Verified", "flags"),
		col("Marked", "flags"),
		col("Contact id", "id"),
	],
	rows.map((c) => ({
		cls: c.is_deleted ? "is-deleted" : "",
		cells: [
			c.is_deleted
				? html`<a href="/contacts/${c.id}">Deleted contact</a>`
				: html`<a href="/contacts/${c.id}">${text(c.full_name)}</a>`,
			c.is_deleted ? "-" : stack(maskPhone(c.phone_e164), maskEmail(c.email)),
			c.is_deleted ? "-" : verifiedList(c),
			html`${flags(c)}${c.is_deleted ? deletedPill() : ""}`,
			c.id,
		],
	})),
	"No contacts yet.",
)}`,
	});
}

/** Up to two initials from letters only; anything else falls back to an icon. */
function initials(name: string | null): string {
	if (name === null) return "";
	return name
		.split(/\s+/)
		.map((w) => /^\p{L}/u.exec(w)?.[0] ?? "")
		.filter((c) => c !== "")
		.slice(0, 2)
		.join("")
		.toUpperCase();
}

function identity(view: ContactView, fmt: Formatter): SafeHtml {
	const { contact } = view;
	const deleted = contact.deletedAt !== null;
	const mark = initials(contact.fullName);
	return html`<section class="panel identity${deleted ? " is-deleted" : ""}" aria-label="Identity">
<span class="avatar" aria-hidden="true">${deleted ? icon("tombstone", 26) : mark === "" ? icon("user", 26) : mark}</span>
<div class="identity-main">
<p class="identity-verified">${verifiedPill("name", contact.nameVerifiedAt !== null)}${verifiedPill("phone", contact.phoneVerifiedAt !== null)}${verifiedPill("email", contact.emailVerifiedAt !== null)}</p>
<dl class="facts">
<dt>Name</dt><dd>${text(contact.fullName)}</dd>
<dt>Phone</dt><dd class="mono">${text(contact.phoneE164)}</dd>
<dt>Email</dt><dd>${text(contact.email)}</dd>
<dt>Preferred contact</dt><dd>${contact.preferredContactMethod === null ? "-" : label(contact.preferredContactMethod)}</dd>
<dt>Created</dt><dd class="when">${fmt.time(contact.createdAt)}</dd>
<dt>Notes</dt><dd>${said(contact.notes)}</dd>
<dt>Contact id</dt><dd class="mono copy">${contact.id}</dd>
</dl>
</div>
</section>`;
}

export function contactPage(view: ContactView, fmt: Formatter): SafeHtml {
	const { contact } = view;
	const deleted = contact.deletedAt !== null;
	const title =
		contact.fullName ?? (deleted ? "Deleted contact" : "Unnamed contact");
	return page({
		title: "Contact",
		active: "/contacts",
		detail: true,
		fmt,
		body: html`${pagehead({
			title,
			tags: html`${flags({ is_seeded: contact.isSeeded })}${deleted ? deletedPill() : ""}`,
		})}
${deleted ? note(html`Personal data for this contact was deleted ${fmt.timeInText(contact.deletedAt)}. Only the id and counts remain.`, "neutral") : ""}
${identity(view, fmt)}
${
	deleted
		? ""
		: links(
				[`/estimates/new?contact=${contact.id}`, "New estimate"],
				[`/invoices/new?contact=${contact.id}`, "New invoice"],
			)
}
${block(
	"Job sites",
	table(
		"Job sites",
		[col("Address", "wide"), col("Verified", "status"), col("Notes", "text")],
		view.job_sites.map((j) => ({
			cells: [
				html`<b>${said(j.addressText)}</b>`,
				j.addressVerifiedAt === null
					? pill("Unverified")
					: pill("Verified", "mint", " pill-check"),
				said(j.notes),
			],
		})),
		"No job sites.",
	),
)}
${block(
	"Calls",
	table(
		"Calls",
		[
			col("Started", "time"),
			col("From", "contact"),
			col("How it ended", "label"),
			col("Marked", "flags"),
		],
		view.calls.map((c) => ({
			cells: [
				html`<a href="/calls/${c.id}">${fmt.time(c.started_at)}</a>`,
				maskPhone(c.from_e164),
				c.end_reason === null ? "-" : label(c.end_reason),
				html`${c.urgent ? pill("Urgent", "danger") : ""}${flags(c)}`,
			],
		})),
		"No calls linked to this contact.",
	),
)}
${block(
	html`<a href="/leads">Leads</a>`,
	table(
		"Leads",
		[
			col("Created", "time"),
			col("Kind", "label"),
			col("Status", "status"),
			col("Source", "label"),
			col("Job", "label"),
			col("Call", "label"),
		],
		view.leads.map((l) => ({
			cells: [
				fmt.time(l.created_at),
				label(l.kind),
				statusPill(l.status),
				text(leadSourceWords(l.source)),
				said(l.job_type),
				l.call_id === null
					? "-"
					: html`<a href="/calls/${l.call_id}">Open the call</a>`,
			],
		})),
		"No leads.",
	),
)}
${block(
	html`<a href="/appointments">Appointments</a>`,
	table(
		"Appointments",
		[
			col("Starts", "time"),
			col("Ends", "time"),
			col("Status", "status"),
			col("Purpose", "wide"),
		],
		view.appointments.map((a) => ({
			cells: [
				fmt.time(a.starts_at),
				fmt.time(a.ends_at),
				statusPill(a.status),
				said(a.purpose),
			],
		})),
		"No appointments.",
	),
)}
${block(
	html`<a href="/tasks">Tasks</a>`,
	table(
		"Tasks",
		[
			col("Created", "time"),
			col("Kind", "label"),
			col("Status", "status"),
			col("Title", "wide"),
		],
		view.tasks.map((t) => ({
			cells: [
				fmt.time(t.created_at),
				t.kind === "urgent" ? pill("Urgent", "danger") : label(t.kind),
				statusPill(t.status),
				t.call_id === null
					? said(t.title)
					: html`<a href="/calls/${t.call_id}">${said(t.title)}</a>`,
			],
		})),
		"No tasks.",
	),
)}`,
	});
}
