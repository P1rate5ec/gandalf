import type { ContactListRow, ContactView } from "../../services/inspection.js";
import {
	block,
	col,
	flags,
	note,
	pagehead,
	pill,
	stack,
	statusPill,
	table,
	text,
	verifiedPill,
	words,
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
		? pill("unverified")
		: html`${fields.map((f) => verifiedPill(f, true))}`;
}

const deletedPill = (): SafeHtml => pill("deleted", "flag", " pill-tomb");

export function contactsPage(
	rows: readonly ContactListRow[],
	fmt: Formatter,
): SafeHtml {
	return page({
		title: "Contacts",
		active: "/contacts",
		fmt,
		body: html`${pagehead({
			eyebrow: "Activity",
			title: "Contacts",
			lede: html`Newest first. Numbers and emails are masked here; open a contact for the full record. The id is what <span class="mono kbd">pnpm contact:delete --contact-id</span> takes: select it and copy.`,
		})}
${table(
	"Contacts",
	[
		col("Name", "name"),
		col("Phone · Email", "contact"),
		col("Verified", "flags"),
		col("Flags", "flags"),
		col("Contact id", "id"),
	],
	rows.map((c) => ({
		cls: c.is_deleted ? "is-deleted" : "",
		cells: [
			c.is_deleted
				? html`- <a href="/contacts/${c.id}">(open)</a>`
				: html`<a href="/contacts/${c.id}">${text(c.full_name)}</a>`,
			c.is_deleted ? "-" : stack(maskPhone(c.phone_e164), maskEmail(c.email)),
			c.is_deleted ? "-" : verifiedList(c),
			html`${flags(c)}${c.is_deleted ? deletedPill() : ""}`,
			// Pinned exactly by tests/integration/http/admin_contacts.test.ts.
			{ pinned: html`<td class="mono copy">${c.id}</td>` },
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
	return html`<section class="panel identity hud${deleted ? " is-deleted" : ""}" aria-label="Identity">
<span class="avatar" aria-hidden="true">${deleted ? icon("tombstone", 26) : mark === "" ? icon("user", 26) : mark}</span>
<div class="identity-main">
<p class="identity-verified">${verifiedPill("name", contact.nameVerifiedAt !== null)}${verifiedPill("phone", contact.phoneVerifiedAt !== null)}${verifiedPill("email", contact.emailVerifiedAt !== null)}</p>
<dl class="facts">
<dt>Contact id</dt><dd class="mono copy">${contact.id}</dd>
<dt>Name</dt><dd>${text(contact.fullName)}</dd>
<dt>Phone</dt><dd class="mono">${text(contact.phoneE164)}</dd>
<dt>Email</dt><dd>${text(contact.email)}</dd>
<dt>Preferred contact</dt><dd>${text(contact.preferredContactMethod)}</dd>
<dt>Created</dt><dd class="when">${fmt.time(contact.createdAt)}</dd>
<dt>Notes</dt><dd>${text(contact.notes)}</dd>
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
			eyebrow: "Contact",
			title,
			tags: html`${flags({ is_seeded: contact.isSeeded })}${deleted ? deletedPill() : ""}`,
		})}
${deleted ? note(html`Personal data for this contact was deleted on ${fmt.time(contact.deletedAt)}. Only the id and counts remain.`, "neutral") : ""}
${identity(view, fmt)}
${block(
	"Job sites",
	table(
		"Job sites",
		[col("Address", "wide"), col("Verified", "status"), col("Notes", "text")],
		view.job_sites.map((j) => ({
			cells: [
				html`<b>${j.addressText}</b>`,
				j.addressVerifiedAt === null
					? pill("unverified")
					: pill("verified", "mint", " pill-check"),
				text(j.notes),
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
			col("End reason", "label"),
			col("Flags", "flags"),
		],
		view.calls.map((c) => ({
			cells: [
				html`<a href="/calls/${c.id}">${fmt.time(c.started_at)}</a>`,
				maskPhone(c.from_e164),
				c.end_reason === null ? "-" : words(c.end_reason),
				html`${c.urgent ? pill("urgent", "danger") : ""}${flags(c)}`,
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
			col("Job", "label"),
			col("Call", "code"),
		],
		view.leads.map((l) => ({
			cells: [
				fmt.time(l.created_at),
				l.kind,
				statusPill(l.status),
				text(l.job_type),
				l.call_id === null ? "-" : html`<a href="/calls/${l.call_id}">call</a>`,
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
				text(a.purpose),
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
				t.kind === "urgent" ? pill("urgent", "danger") : words(t.kind),
				statusPill(t.status),
				t.call_id === null
					? t.title
					: html`<a href="/calls/${t.call_id}">${t.title}</a>`,
			],
		})),
		"No tasks.",
	),
)}`,
	});
}
