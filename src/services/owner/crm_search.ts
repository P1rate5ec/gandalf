import { and, desc, eq, gte, ilike, inArray, isNull, or } from "drizzle-orm";
import {
	appointments,
	calls,
	contacts,
	leads,
	tasks,
} from "../../db/schema.js";
import type { ServiceDeps } from "../deps.js";

/* OWNER ONLY, read-only: bounded searches over the CRM for the owner agent. */

const LIMIT = 20;
const pattern = (query: string): string =>
	`%${query
		.trim()
		.slice(0, 100)
		.replace(/[\\%_]/g, "\\$&")}%`;

export function searchContacts(deps: ServiceDeps, query: string) {
	const like = pattern(query);
	const digits = query.replace(/\D/g, "");
	return deps.db
		.select({
			id: contacts.id,
			full_name: contacts.fullName,
			phone: contacts.phoneE164,
			email: contacts.email,
			notes: contacts.notes,
			created_at: contacts.createdAt,
		})
		.from(contacts)
		.where(
			and(
				isNull(contacts.deletedAt),
				or(
					ilike(contacts.fullName, like),
					ilike(contacts.email, like),
					ilike(contacts.notes, like),
					...(digits.length >= 4
						? [ilike(contacts.phoneE164, `%${digits}%`)]
						: []),
				),
			),
		)
		.orderBy(desc(contacts.createdAt), desc(contacts.id))
		.limit(LIMIT);
}

export function searchLeads(deps: ServiceDeps, query: string) {
	const like = pattern(query);
	return deps.db
		.select({
			id: leads.id,
			contact_id: leads.contactId,
			call_id: leads.callId,
			contact_name: contacts.fullName,
			kind: leads.kind,
			status: leads.status,
			job_type: leads.jobType,
			location_text: leads.locationText,
			timing_text: leads.timingText,
			budget_text: leads.budgetText,
			details: leads.details,
			created_at: leads.createdAt,
		})
		.from(leads)
		.leftJoin(contacts, eq(contacts.id, leads.contactId))
		.where(
			or(
				ilike(leads.jobType, like),
				ilike(leads.locationText, like),
				ilike(leads.details, like),
				ilike(contacts.fullName, like),
			),
		)
		.orderBy(desc(leads.createdAt), desc(leads.id))
		.limit(LIMIT);
}

export function recentCalls(deps: ServiceDeps, contact_id?: string) {
	return deps.db
		.select({
			id: calls.id,
			contact_id: calls.contactId,
			started_at: calls.startedAt,
			end_reason: calls.endReason,
			urgent: calls.urgent,
			summary: calls.summary,
		})
		.from(calls)
		.where(
			contact_id === undefined ? undefined : eq(calls.contactId, contact_id),
		)
		.orderBy(desc(calls.startedAt), desc(calls.id))
		.limit(LIMIT);
}

export function openTasks(deps: ServiceDeps) {
	return deps.db
		.select({
			id: tasks.id,
			kind: tasks.kind,
			status: tasks.status,
			title: tasks.title,
			body: tasks.body,
			contact_id: tasks.contactId,
			call_id: tasks.callId,
			due_at: tasks.dueAt,
			created_at: tasks.createdAt,
		})
		.from(tasks)
		.where(inArray(tasks.status, ["open", "in_progress"]))
		.orderBy(desc(tasks.priority), desc(tasks.createdAt))
		.limit(50);
}

export function upcomingAppointments(deps: ServiceDeps) {
	return deps.db
		.select({
			id: appointments.id,
			contact_id: appointments.contactId,
			contact_name: contacts.fullName,
			starts_at: appointments.startsAt,
			ends_at: appointments.endsAt,
			status: appointments.status,
			purpose: appointments.purpose,
		})
		.from(appointments)
		.innerJoin(contacts, eq(contacts.id, appointments.contactId))
		.where(
			and(
				eq(appointments.status, "booked"),
				gte(appointments.startsAt, deps.clock.now()),
			),
		)
		.orderBy(appointments.startsAt)
		.limit(50);
}
