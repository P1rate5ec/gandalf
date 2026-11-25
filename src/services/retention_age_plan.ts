import { isNull, sql } from "drizzle-orm";
import {
	appointments,
	calls,
	contacts,
	leads,
	outboundMessages,
	productRequests,
	tasks,
} from "../db/schema.js";
import type { DbOrTx } from "./deps.js";
import {
	DELETED,
	EXPIRED,
	TASK_DELETED,
	TASK_EXPIRED,
} from "./retention_markers.js";
import { type OfficeActivity, officeActivity } from "./retention_office.js";

/*
 * O-6 part 1: the read-only half of the age purge (retention_age.ts). It loads ids,
 * statuses and dates, decides which contacts are kept and which old records may be
 * blanked. It writes nothing; only retention_age.ts acts on the plan.
 */

export const CLOSED_LEAD = ["won", "lost"] as const;
export const OPEN_TASK = ["open", "in_progress"] as const;
export const OPEN_REQUEST = "pending_owner_approval";
export const OPEN_MESSAGE = "pending_approval";

type WorkTable = "leads" | "tasks" | "product_requests" | "outbound_messages";
type RecordTable = WorkTable | "appointments" | "calls";
interface ContactRow {
	id: string;
	phone: string | null;
	ownership: string | null;
}
interface CallRow {
	id: string;
	contactId: string | null;
	from: string | null;
	startedAt: Date;
}
/** A lead, task, product request or outbound message; `at` is the date it ages from. */
interface WorkRow {
	table: WorkTable;
	id: string;
	contactId: string | null;
	callId: string | null;
	open: boolean;
	at: Date;
	blank: boolean;
}
interface AppointmentRow {
	id: string;
	contactId: string;
	at: Date;
	blank: boolean;
}
export interface Snapshot {
	contacts: ContactRow[];
	calls: CallRow[];
	work: WorkRow[];
	appointments: AppointmentRow[];
	/** Estimates, invoices, change orders and photos of the back office. */
	office: readonly OfficeActivity[];
}

/** Ids, statuses, dates and blank flags of every row; the only personal values read are the phone numbers matched on. */
export async function loadSnapshot(db: DbOrTx): Promise<Snapshot> {
	const contactRows = await db
		.select({
			id: contacts.id,
			phone: contacts.phoneE164,
			ownership: contacts.phoneOwnership,
		})
		.from(contacts)
		.where(isNull(contacts.deletedAt));
	const callRows = await db
		.select({
			id: calls.id,
			contactId: calls.contactId,
			from: calls.fromE164,
			startedAt: calls.startedAt,
		})
		.from(calls);
	const leadRows = await db
		.select({
			id: leads.id,
			contactId: leads.contactId,
			callId: leads.callId,
			status: leads.status,
			at: leads.updatedAt,
			blank: sql<boolean>`(${leads.jobType} is null and ${leads.locationText} is null and ${leads.timingText} is null and ${leads.budgetText} is null and ${leads.details} is null)`,
		})
		.from(leads);
	const taskRows = await db
		.select({
			id: tasks.id,
			contactId: tasks.contactId,
			callId: tasks.callId,
			status: tasks.status,
			at: tasks.updatedAt,
			blank: sql<boolean>`(${tasks.title} in (${TASK_EXPIRED}, ${TASK_DELETED}))`,
		})
		.from(tasks);
	const requestRows = await db
		.select({
			id: productRequests.id,
			contactId: productRequests.contactId,
			callId: productRequests.callId,
			status: productRequests.status,
			at: productRequests.updatedAt,
			blank: sql<boolean>`(${productRequests.terms} is null)`,
		})
		.from(productRequests);
	const messageRows = await db
		.select({
			id: outboundMessages.id,
			contactId: outboundMessages.contactId,
			callId: outboundMessages.callId,
			status: outboundMessages.status,
			at: outboundMessages.createdAt,
			blank: sql<boolean>`(${outboundMessages.body} in (${EXPIRED}, ${DELETED}))`,
		})
		.from(outboundMessages);
	const appointmentRows = await db
		.select({
			id: appointments.id,
			contactId: appointments.contactId,
			at: appointments.endsAt,
			blank: sql<boolean>`(${appointments.purpose} is null)`,
		})
		.from(appointments);
	const closedLead: readonly string[] = CLOSED_LEAD;
	const openTask: readonly string[] = OPEN_TASK;
	const tag = <T>(table: WorkTable, rows: T[], open: (row: T) => boolean) =>
		rows.map((row) => ({ ...row, table, open: open(row) }));
	return {
		contacts: contactRows,
		calls: callRows,
		work: [
			...tag("leads", leadRows, (r) => !closedLead.includes(r.status)),
			...tag("tasks", taskRows, (r) => openTask.includes(r.status)),
			...tag("product_requests", requestRows, (r) => r.status === OPEN_REQUEST),
			...tag(
				"outbound_messages",
				messageRows,
				(r) => r.status === OPEN_MESSAGE,
			),
		],
		appointments: appointmentRows,
		office: await officeActivity(db),
	};
}

interface Index {
	callsByContact: Map<string, CallRow[]>;
	callsByFrom: Map<string, CallRow[]>;
	workByContact: Map<string, WorkRow[]>;
	workByCall: Map<string, WorkRow[]>;
	appointmentsByContact: Map<string, AppointmentRow[]>;
}

function groupBy<T>(rows: readonly T[], key: (row: T) => string | null) {
	const map = new Map<string, T[]>();
	for (const row of rows) {
		const k = key(row);
		if (k === null) continue;
		const group = map.get(k);
		if (group === undefined) map.set(k, [row]);
		else group.push(row);
	}
	return map;
}

function indexOf(s: Snapshot): Index {
	return {
		callsByContact: groupBy(s.calls, (c) => c.contactId),
		callsByFrom: groupBy(s.calls, (c) => c.from),
		workByContact: groupBy(s.work, (w) => w.contactId),
		workByCall: groupBy(s.work, (w) => w.callId),
		appointmentsByContact: groupBy(s.appointments, (a) => a.contactId),
	};
}

interface ContactRows {
	calls: CallRow[];
	work: WorkRow[];
	appointments: AppointmentRow[];
}

/** A contact's rows: exactly the scope `deleteContactData` erases. */
function rowsOf(idx: Index, c: ContactRow): ContactRows {
	const attributed = new Map<string, CallRow>();
	for (const call of idx.callsByContact.get(c.id) ?? [])
		attributed.set(call.id, call);
	if (c.phone !== null && c.ownership === "caller_id")
		for (const call of idx.callsByFrom.get(c.phone) ?? [])
			attributed.set(call.id, call);
	const work = new Map<string, WorkRow>();
	for (const w of idx.workByContact.get(c.id) ?? []) work.set(workKey(w), w);
	for (const callId of attributed.keys())
		for (const w of idx.workByCall.get(callId) ?? []) work.set(workKey(w), w);
	return {
		calls: [...attributed.values()],
		work: [...work.values()],
		appointments: idx.appointmentsByContact.get(c.id) ?? [],
	};
}

const workKey = (w: WorkRow) => `${w.table}:${w.id}`;
function keysOf(rows: ContactRows): string[] {
	return [
		...rows.calls.map((c) => `calls:${c.id}`),
		...rows.work.map(workKey),
		...rows.appointments.map((a) => `appointments:${a.id}`),
	];
}

export interface Assessment {
	/** Contacts kept with all their rows. */
	kept: Set<string>;
	/** Inactive contacts with no open work: erased through `deleteContactData`. */
	erase: string[];
	/** The calls those erases reach. */
	erasedCallIds: Set<string>;
	/** Inactive contacts kept only because of open work among their rows. */
	withOpenWork: number;
}

export function assessContacts(s: Snapshot, cutoff: Date): Assessment {
	const idx = indexOf(s);
	const kept = new Set<string>();
	const rows = new Map<string, ContactRows>();
	const office = groupBy(s.office, (o) => o.contactId);
	let withOpenWork = 0;
	for (const c of s.contacts) {
		const own = rowsOf(idx, c);
		rows.set(c.id, own);
		const ofOffice = office.get(c.id) ?? [];
		// A recent call matches the contact's number under any ownership (R2-W1-C2).
		const recentCall = [
			...(idx.callsByContact.get(c.id) ?? []),
			...(c.phone === null ? [] : (idx.callsByFrom.get(c.phone) ?? [])),
		].some((call) => call.startedAt >= cutoff);
		const recent =
			recentCall ||
			own.appointments.some((a) => a.at >= cutoff) ||
			own.work.some((w) => w.at >= cutoff) ||
			ofOffice.some((o) => o.at >= cutoff);
		if (recent) kept.add(c.id);
		else if (own.work.some((w) => w.open) || ofOffice.some((o) => o.open)) {
			kept.add(c.id);
			withOpenWork++;
		}
	}
	const rowsOfId = (id: string) => rows.get(id) as ContactRows;
	// An erase must never reach a kept contact's rows (one call from a shared line can
	// be two contacts' rows), so a contact whose rows overlap a kept one's is kept too.
	for (let changed = true; changed; ) {
		changed = false;
		const keptKeys = new Set([...kept].flatMap((id) => keysOf(rowsOfId(id))));
		for (const c of s.contacts) {
			if (
				kept.has(c.id) ||
				!keysOf(rowsOfId(c.id)).some((k) => keptKeys.has(k))
			)
				continue;
			kept.add(c.id);
			changed = true;
		}
	}
	const erase = s.contacts.filter((c) => !kept.has(c.id)).map((c) => c.id);
	const erasedCallIds = new Set(
		erase.flatMap((id) => rowsOfId(id).calls.map((c) => c.id)),
	);
	return { kept, erase, erasedCallIds, withOpenWork };
}

export type BlankIds = Record<RecordTable, string[]>;
export interface RecordPlan {
	/** Old rows to blank (`calls` means the call number). */
	blank: BlankIds;
	skipped: { not_terminal: number; kept_contact: number };
}

/** Old rows to blank; each old row kept is counted once, as a kept contact's row first, else as open. */
export function planRecords(
	s: Snapshot,
	kept: ReadonlySet<string>,
	cutoff: Date,
): RecordPlan {
	const idx = indexOf(s);
	const keptKeys = new Set(
		s.contacts
			.filter((c) => kept.has(c.id))
			.flatMap((c) => keysOf(rowsOf(idx, c))),
	);
	// A call number is open while its call has open work: for a caller who gave no
	// details it is the only way to call back (invariant 7).
	const openCalls = new Set(s.work.filter((w) => w.open).map((w) => w.callId));
	const blank: BlankIds = {
		calls: [],
		leads: [],
		tasks: [],
		appointments: [],
		product_requests: [],
		outbound_messages: [],
	};
	const skipped = { not_terminal: 0, kept_contact: 0 };
	const consider = (
		table: RecordTable,
		row: { id: string; at: Date; open: boolean; blank: boolean },
	) => {
		if (row.at >= cutoff) return;
		if (keptKeys.has(`${table}:${row.id}`)) skipped.kept_contact++;
		else if (row.open) skipped.not_terminal++;
		else if (!row.blank) blank[table].push(row.id);
	};
	for (const c of s.calls)
		if (c.from !== null)
			consider("calls", {
				id: c.id,
				at: c.startedAt,
				open: openCalls.has(c.id),
				blank: false,
			});
	for (const w of s.work) consider(w.table, w);
	for (const a of s.appointments)
		consider("appointments", { ...a, open: false });
	return { blank, skipped };
}
