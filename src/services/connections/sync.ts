import { and, asc, eq, gt, notInArray, sql } from "drizzle-orm";
import type { GmailMessage } from "../../adapters/google_gmail/port.js";
import type { QboInvoice } from "../../adapters/quickbooks/port.js";
import {
	appointments,
	connectionBusy,
	connectionInvoices,
	connectionSeen,
	contacts,
	leads,
} from "../../db/schema.js";
import {
	type ConnectionName,
	inquiryReply,
	invoiceReminder,
	parseFrom,
	plainAddress,
	shownState,
	useIsOn,
	visitEvent,
} from "../../domain/connections/index.js";
import { leadSourceWords } from "../../domain/lead/source.js";
import {
	type ParsedLeadEmail,
	parseLeadEmail,
} from "../../domain/lead_email/index.js";
import { jsonNumberToMinor } from "../../domain/pricing/external_amounts.js";
import { redactCardNumbers } from "../../domain/safety/index.js";
import { recordAudit } from "../audit.js";
import { inTransaction, type ServiceDeps } from "../deps.js";
import { recordInboundMessage } from "../follow_ups/inbound_messages.js";
import { syncReviews } from "../reviews/sync.js";
import { addDraft } from "./drafts.js";
import { gandalfLabel, NO_LABEL_NOTE } from "./gmail_label.js";
import type { ConnectionsKit } from "./kit.js";
import {
	type ConnectionRow,
	connectionRow,
	markSynced,
	purgeOldConnectionRecords,
	setSettings,
} from "./records.js";
import { problemWords, withToken } from "./tokens.js";

/*
 * One read of one connection (D-157), only while it is on, and only for the uses that are on:
 *   Gmail "read inquiries": new mail of the picked label becomes inbound email on the contact's
 *     thread (the follow-up engine's own path: STOP, tasks, matching), and a stranger becomes a
 *     contact with a new lead; card numbers are removed first (invariant 6). "Draft replies" then
 *     prepares a thank-you reply for the owner's yes.
 *   Calendar "busy times": busy and free of the picked calendars for the next 60 days, kept for
 *     booking (times only). "Add visits": each booked visit coming up is prepared for his yes.
 *   QuickBooks "read invoices": open invoices and balances, kept beside Money. "Prepare reminders":
 *     each overdue one with an address is prepared for his yes.
 * A failure is noted on the connection in plain words; nothing already kept is lost by it.
 */

export const GMAIL_DAYS = 14;
export const GMAIL_MAX = 25;
export const BUSY_DAYS = 60;
const VISITS_MAX = 50;
const LEAD_DETAILS_MAX = 600;

export interface SyncResult {
	readonly outcome: "ok" | "failed" | "skipped";
	readonly note: string;
	readonly counts: Readonly<Record<string, number>>;
}

const cardless = (text: string): string => {
	const found = redactCardNumbers(text);
	return found.redactions === 0 ? text : found.text;
};

/** The business's calendar date now (YYYY-MM-DD); UTC when no timezone is configured. */
function today(deps: ServiceDeps): string {
	const zone = deps.config.locale.timezone ?? "UTC";
	return new Intl.DateTimeFormat("en-CA", {
		timeZone: zone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(deps.clock.now());
}

/**
 * D-187: a lead-notification email (a marketplace's, or the website form's from a configured
 * sender). The customer is the person named in the body, never the sender; a field the mail does
 * not label stays unknown. A contact with the same email or phone gets the new lead; otherwise a
 * contact is made from what is known (none when nothing is). Nothing here is verified.
 */
async function importLeadNotification(
	deps: ServiceDeps,
	parsed: ParsedLeadEmail,
	subject: string,
): Promise<{ new_lead: boolean; name: string | null }> {
	const now = deps.clock.now();
	const { name, description, job } = parsed;
	const location = parsed.address ?? parsed.postal_code;
	const details = [
		`From ${leadSourceWords(parsed.source)} (email).`,
		description ?? (subject === "" ? "" : `Subject: ${subject}`),
	]
		.filter((part) => part !== "")
		.join(" ")
		.slice(0, LEAD_DETAILS_MAX);
	await inTransaction(deps, async (tx, txDeps) => {
		const matchBy = [
			...(parsed.email === null
				? []
				: [sql`lower(trim(${contacts.email})) = ${parsed.email}`]),
			...(parsed.phone_e164 === null
				? []
				: [sql`${contacts.phoneE164} = ${parsed.phone_e164}`]),
		];
		const [known] =
			matchBy.length === 0
				? []
				: await tx
						.select({ id: contacts.id })
						.from(contacts)
						.where(
							and(
								sql`(${sql.join(matchBy, sql` or `)})`,
								sql`${contacts.deletedAt} is null`,
							),
						)
						.limit(1);
		let contact_id: string | null = known?.id ?? null;
		if (
			contact_id === null &&
			(name !== null ||
				parsed.email !== null ||
				parsed.phone_e164 !== null ||
				parsed.phone_raw !== null)
		) {
			contact_id = txDeps.ids.uuid();
			const phone = parsed.phone_e164 !== null || parsed.phone_raw !== null;
			await tx.insert(contacts).values({
				id: contact_id,
				fullName: name,
				email: parsed.email,
				phoneE164: parsed.phone_e164,
				phoneRaw: parsed.phone_e164 === null ? parsed.phone_raw : null,
				...(phone ? { phoneOwnership: "stated" as const } : {}),
				preferredContactMethod: null,
				createdAt: now,
				updatedAt: now,
			});
		}
		const lead_id = txDeps.ids.uuid();
		await tx.insert(leads).values({
			id: lead_id,
			contactId: contact_id,
			kind: "general",
			status: "new",
			source: parsed.source,
			jobType: job,
			locationText: location,
			details,
			createdAt: now,
			updatedAt: now,
		});
		await recordAudit(tx, {
			actor_type: "system",
			action: "connection_lead_imported",
			entity_type: "lead",
			entity_id: lead_id,
			data: { connection: "gmail", source: parsed.source },
			at: now,
		});
	});
	return { new_lead: true, name };
}

async function importMessage(
	deps: ServiceDeps,
	message: GmailMessage,
	from: { name: string | null; address: string },
): Promise<{
	classification: string;
	new_contact: boolean;
	duplicate: boolean;
	name: string | null;
	/** D-187: a lead-notification email; nobody is replied to for it. */
	notification: boolean;
}> {
	const now = deps.clock.now();
	const subject = cardless(message.subject);
	const text = cardless(message.text);
	// The text alone goes to the follow-up engine, as every inbound email does (a STOP is read from it).
	const details = subject === "" ? text : `Subject: ${subject}\n\n${text}`;
	let name = from.name;
	const parsed = parseLeadEmail(
		// Card numbers are removed before anything is read from it (invariant 6).
		{ from_address: from.address, subject, text },
		{
			senders: deps.config.lead_intake.senders,
			default_country: deps.config.locale.default_country ?? null,
		},
	);
	const new_contact =
		parsed !== undefined
			? (await importLeadNotification(deps, parsed, subject)).new_lead
			: await inTransaction(deps, async (tx, txDeps) => {
					const known = await tx
						.select({ id: contacts.id, name: contacts.fullName })
						.from(contacts)
						.where(
							and(
								sql`lower(trim(${contacts.email})) = ${from.address}`,
								sql`${contacts.deletedAt} is null`,
							),
						)
						.limit(1);
					const found = known[0];
					if (found !== undefined) {
						name = found.name ?? name;
						return false;
					}
					const contact_id = txDeps.ids.uuid();
					const lead_id = txDeps.ids.uuid();
					await tx.insert(contacts).values({
						id: contact_id,
						fullName: from.name,
						email: from.address,
						preferredContactMethod: "email",
						createdAt: now,
						updatedAt: now,
					});
					await tx.insert(leads).values({
						id: lead_id,
						contactId: contact_id,
						kind: "general",
						status: "new",
						source: "email",
						details: `From Gmail. ${details}`.slice(0, LEAD_DETAILS_MAX),
						createdAt: now,
						updatedAt: now,
					});
					await recordAudit(tx, {
						actor_type: "system",
						action: "connection_lead_imported",
						entity_type: "lead",
						entity_id: lead_id,
						data: { connection: "gmail" },
						at: now,
					});
					return true;
				});
	// Anyone can write a From line: a STOP counts only from a contact's exact stored address (F-6).
	const recorded = await recordInboundMessage(
		deps,
		{
			channel: "email",
			provider: "gmail",
			provider_message_id: message.id,
			from: from.address,
			body: text,
		},
		{ stop_needs_exact_contact: true },
	);
	return {
		classification: recorded.classification,
		new_contact,
		duplicate: recorded.duplicate,
		name,
		notification: parsed !== undefined,
	};
}

async function syncGmail(
	deps: ServiceDeps,
	kit: ConnectionsKit,
	row: ConnectionRow,
): Promise<SyncResult> {
	if (!useIsOn(row, "read_inquiries"))
		return {
			outcome: "ok",
			note: "Reading mail is off; nothing was read.",
			counts: {},
		};
	let label = row.settings.gmail_label;
	if (label === undefined) {
		const found = await withToken(deps, kit, "gmail", async (token) => ({
			ok: true as const,
			value: await gandalfLabel(kit.gmail(token)),
		}));
		if (!found.ok)
			return { outcome: "failed", note: problemWords(found.code), counts: {} };
		if (found.value === undefined)
			return { outcome: "ok", note: NO_LABEL_NOTE, counts: {} };
		label = found.value.id;
		await setSettings(deps, "gmail", {
			gmail_label: found.value.id,
			gmail_label_name: found.value.name,
		});
	}
	const label_id = label;
	const listed = await withToken(deps, kit, "gmail", (token) =>
		kit.gmail(token).messageIds({
			label_id,
			newer_than_days: GMAIL_DAYS,
			max: GMAIL_MAX,
		}),
	);
	if (!listed.ok)
		return { outcome: "failed", note: problemWords(listed.code), counts: {} };
	let imported = 0;
	let leadsMade = 0;
	let drafted = 0;
	let failed = 0;
	const own = row.account === null ? undefined : plainAddress(row.account);
	for (const id of listed.value) {
		const [seen] = await deps.db
			.select({ id: connectionSeen.id })
			.from(connectionSeen)
			.where(
				and(
					eq(connectionSeen.connection, "gmail"),
					eq(connectionSeen.externalId, id),
				),
			);
		if (seen !== undefined) continue;
		const got = await withToken(deps, kit, "gmail", (token) =>
			kit.gmail(token).message(id),
		);
		if (!got.ok) {
			failed++;
			continue;
		}
		const from = parseFrom(got.value.from);
		if (from !== undefined && from.address !== own) {
			const done = await importMessage(deps, got.value, from);
			if (!done.duplicate) imported++;
			if (done.new_contact) leadsMade++;
			const now = await connectionRow(deps.db, "gmail");
			if (
				!done.duplicate &&
				!done.notification &&
				done.classification === "other" &&
				useIsOn(now, "draft_replies")
			) {
				const reply = inquiryReply({
					to: from.address,
					name: done.name,
					subject: got.value.subject,
					business_name: deps.config.business.name ?? null,
				});
				const added = await addDraft(deps, {
					connection: "gmail",
					kind: "gmail_reply",
					source_key: `reply:${got.value.id}`,
					title: `Reply to ${done.name ?? from.address}`,
					payload: reply.payload,
					target: {
						to: reply.to,
						subject: reply.subject,
						body: reply.body,
						thread_id: got.value.thread_id,
						in_reply_to: got.value.message_id,
						references: got.value.references,
					},
				});
				if (added) drafted++;
			}
		}
		await deps.db
			.insert(connectionSeen)
			.values({
				id: deps.ids.uuid(),
				connection: "gmail",
				externalId: id,
				seenAt: deps.clock.now(),
			})
			.onConflictDoNothing();
	}
	const parts = [`${imported} new message${imported === 1 ? "" : "s"} read`];
	if (leadsMade > 0)
		parts.push(`${leadsMade} new lead${leadsMade === 1 ? "" : "s"}`);
	if (drafted > 0)
		parts.push(
			`${drafted} repl${drafted === 1 ? "y waits" : "ies wait"} for your yes`,
		);
	if (failed > 0)
		parts.push(`${failed} could not be read and will be tried again`);
	return {
		outcome: failed > 0 && imported === 0 ? "failed" : "ok",
		note: `${parts.join("; ")}.`,
		counts: { imported, leads: leadsMade, drafted, failed },
	};
}

async function syncCalendar(
	deps: ServiceDeps,
	kit: ConnectionsKit,
	row: ConnectionRow,
): Promise<SyncResult> {
	const counts: Record<string, number> = {};
	const notes: string[] = [];
	const now = deps.clock.now();
	if (useIsOn(row, "busy_times")) {
		const picked = row.settings.calendars ?? [];
		if (picked.length === 0) notes.push("No calendar is picked for busy times");
		else {
			const read = await withToken(deps, kit, "calendar", (token) =>
				kit.calendar(token).busy({
					calendar_ids: picked,
					from: now,
					to: new Date(now.getTime() + BUSY_DAYS * 86_400_000),
				}),
			);
			if (!read.ok)
				return { outcome: "failed", note: problemWords(read.code), counts };
			await inTransaction(deps, async (tx, txDeps) => {
				await tx.delete(connectionBusy);
				for (const block of read.value)
					await tx.insert(connectionBusy).values({
						id: txDeps.ids.uuid(),
						startsAt: block.starts_at,
						endsAt: block.ends_at,
						syncedAt: now,
					});
			});
			counts.busy = read.value.length;
			notes.push(
				`${read.value.length} busy time${read.value.length === 1 ? "" : "s"} read`,
			);
		}
	}
	const write = row.settings.write_calendar;
	if (useIsOn(row, "write_visits")) {
		if (write === undefined) notes.push("No calendar is picked for visits");
		else {
			const visits = await deps.db
				.select({
					id: appointments.id,
					starts_at: appointments.startsAt,
					ends_at: appointments.endsAt,
					purpose: appointments.purpose,
					name: contacts.fullName,
					address: leads.locationText,
				})
				.from(appointments)
				.innerJoin(contacts, eq(contacts.id, appointments.contactId))
				.leftJoin(leads, eq(leads.id, appointments.leadId))
				.where(
					and(
						eq(appointments.status, "booked"),
						gt(appointments.startsAt, now),
					),
				)
				.orderBy(asc(appointments.startsAt))
				.limit(VISITS_MAX);
			let drafted = 0;
			for (const v of visits) {
				const calendarName = row.settings.write_calendar_name ?? write;
				const timezone = deps.config.locale.timezone ?? "UTC";
				const event = visitEvent({
					calendar: calendarName,
					name: v.name,
					purpose: v.purpose ?? "Visit",
					address: v.address,
					starts_at: v.starts_at,
					ends_at: v.ends_at,
					timezone,
					details: deps.config.website.calendar_details,
				});
				if (
					await addDraft(deps, {
						connection: "calendar",
						kind: "calendar_visit",
						source_key: `visit:${v.id}:${v.starts_at.toISOString()}:${write}`,
						title: `Add ${event.summary.toLowerCase()} to your calendar`,
						payload: event.payload,
						target: {
							appointment_id: v.id,
							calendar_id: write,
							summary: event.summary,
							description: event.description,
							location: event.location,
							// What the payload was built from too, so a yes can rebuild it (F-3).
							calendar_name: calendarName,
							timezone,
							starts_at: v.starts_at.toISOString(),
							ends_at: v.ends_at.toISOString(),
						},
					})
				)
					drafted++;
			}
			counts.drafted = drafted;
			notes.push(
				`${drafted} visit${drafted === 1 ? "" : "s"} wait${drafted === 1 ? "s" : ""} for your yes`,
			);
		}
	}
	return {
		outcome: "ok",
		note:
			notes.length === 0 ? "Nothing is on to read." : `${notes.join("; ")}.`,
		counts,
	};
}

/** Each open invoice in minor units, or why it was left out. */
export function invoiceRows(list: readonly QboInvoice[]): {
	rows: {
		invoice: QboInvoice;
		total_minor: number;
		balance_minor: number;
		currency: string;
	}[];
	left_out: number;
} {
	const rows = [];
	let left_out = 0;
	for (const invoice of list) {
		const currency = invoice.currency;
		const total_minor =
			currency === null
				? undefined
				: jsonNumberToMinor(invoice.total, currency);
		const balance_minor =
			currency === null
				? undefined
				: jsonNumberToMinor(invoice.balance, currency);
		if (
			currency === null ||
			total_minor === undefined ||
			balance_minor === undefined ||
			balance_minor <= 0 ||
			total_minor < 0
		) {
			left_out++;
			continue;
		}
		rows.push({ invoice, total_minor, balance_minor, currency });
	}
	return { rows, left_out };
}

async function syncQuickBooks(
	deps: ServiceDeps,
	kit: ConnectionsKit,
	row: ConnectionRow,
): Promise<SyncResult> {
	if (!useIsOn(row, "read_invoices"))
		return {
			outcome: "ok",
			note: "Reading invoices is off; nothing was read.",
			counts: {},
		};
	const realm = row.settings.realm_id;
	if (realm === undefined)
		return {
			outcome: "failed",
			note: "The QuickBooks company is not known. Connect it again on the computer.",
			counts: {},
		};
	const environment = row.settings.environment ?? "sandbox";
	const read = await withToken(deps, kit, "quickbooks", (token) =>
		kit.quickbooks(token, { realm_id: realm, environment }).openInvoices(),
	);
	if (!read.ok)
		return { outcome: "failed", note: problemWords(read.code), counts: {} };
	const { rows, left_out } = invoiceRows(read.value);
	const now = deps.clock.now();
	await inTransaction(deps, async (tx, txDeps) => {
		const ids = rows.map((r) => r.invoice.id);
		if (ids.length === 0) await tx.delete(connectionInvoices);
		else
			await tx
				.delete(connectionInvoices)
				.where(notInArray(connectionInvoices.externalId, ids));
		for (const r of rows) {
			const values = {
				number: r.invoice.number,
				customerName:
					r.invoice.customer_name === null
						? null
						: cardless(r.invoice.customer_name),
				customerEmail:
					r.invoice.customer_email === null
						? null
						: (plainAddress(r.invoice.customer_email) ?? null),
				totalMinor: r.total_minor,
				balanceMinor: r.balance_minor,
				currency: r.currency,
				dueOn: r.invoice.due_on,
				seenAt: now,
			};
			await tx
				.insert(connectionInvoices)
				.values({ id: txDeps.ids.uuid(), externalId: r.invoice.id, ...values })
				.onConflictDoUpdate({
					target: connectionInvoices.externalId,
					set: values,
				});
		}
	});
	let drafted = 0;
	if (useIsOn(row, "draft_reminders")) {
		const date = today(deps);
		for (const r of rows) {
			const to =
				r.invoice.customer_email === null
					? undefined
					: plainAddress(r.invoice.customer_email);
			if (
				to === undefined ||
				r.invoice.due_on === null ||
				r.invoice.due_on >= date
			)
				continue;
			const reminder = invoiceReminder({
				to,
				customer:
					r.invoice.customer_name === null
						? null
						: cardless(r.invoice.customer_name),
				number: r.invoice.number,
				balance_minor: r.balance_minor,
				currency: r.currency,
				due_on: r.invoice.due_on,
				business_name: deps.config.business.name ?? null,
			});
			if (
				await addDraft(deps, {
					connection: "quickbooks",
					kind: "invoice_reminder",
					// Once per invoice, balance and due date: a part payment or a new date makes a new one.
					source_key: `reminder:${r.invoice.id}:${r.balance_minor}:${r.currency}:${r.invoice.due_on}`,
					title: `Remind ${r.invoice.customer_name ?? to} about invoice ${r.invoice.number ?? r.invoice.id}`,
					payload: reminder.payload,
					target: {
						to: reminder.to,
						subject: reminder.subject,
						body: reminder.body,
						thread_id: null,
						in_reply_to: null,
						references: null,
						invoice: r.invoice.id,
					},
					money: { minor: r.balance_minor, currency: r.currency },
				})
			)
				drafted++;
		}
	}
	const parts = [
		`${rows.length} open invoice${rows.length === 1 ? "" : "s"} read`,
	];
	if (left_out > 0)
		parts.push(
			`${left_out} left out (an amount or currency that could not be read exactly)`,
		);
	if (drafted > 0)
		parts.push(
			`${drafted} reminder${drafted === 1 ? " waits" : "s wait"} for your yes`,
		);
	return {
		outcome: "ok",
		note: `${parts.join("; ")}.`,
		counts: { invoices: rows.length, left_out, drafted },
	};
}

/** One read of one connection; skipped (and nothing noted) unless it is on. */
export async function syncConnection(
	deps: ServiceDeps,
	kit: ConnectionsKit,
	name: ConnectionName,
): Promise<SyncResult> {
	const row = await connectionRow(deps.db, name);
	if (row === undefined || shownState(row) !== "on")
		return {
			outcome: "skipped",
			note: "It is off, so nothing was read.",
			counts: {},
		};
	let result: SyncResult;
	try {
		result =
			name === "gmail"
				? await syncGmail(deps, kit, row)
				: name === "calendar"
					? await syncCalendar(deps, kit, row)
					: name === "google_business"
						? await syncReviews(deps, kit, row)
						: await syncQuickBooks(deps, kit, row);
	} catch {
		result = {
			outcome: "failed",
			note: "The read stopped on this computer's side. Nothing already kept was lost.",
			counts: {},
		};
	}
	// A refused grant already marked it (needs reconnecting); otherwise the read is noted.
	const after = await connectionRow(deps.db, name);
	if (after !== undefined && after.state === "connected")
		await markSynced(
			deps,
			name,
			result.outcome === "failed" ? "failed" : "ok",
			result.note,
		);
	await purgeOldConnectionRecords(deps);
	return result;
}
