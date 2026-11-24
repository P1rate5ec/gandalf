import { asc, eq } from "drizzle-orm";
import {
	appointments,
	calls,
	contacts,
	leads,
	productRequests,
	products,
	tasks,
	toolInvocations,
} from "../db/schema.js";
import { err, ok, type Result } from "../domain/shared/result.js";
import { isUuid, type ServiceDeps } from "./deps.js";

/**
 * What one call has put on the record so far: read-only, for the test phone's live panel
 * (src/http/phone). Every list is the call's own rows and bounded. No tool arguments or
 * results, no transcript and no keys.
 */

const LIMIT = 50;

export interface CallRecord {
	call_id: string;
	from_e164: string | null;
	started_at: Date;
	ended_at: Date | null;
	end_reason: string | null;
	urgent: boolean;
	summary: string | null;
	contact: {
		full_name: string | null;
		phone_e164: string | null;
		email: string | null;
		name_verified: boolean;
		phone_verified: boolean;
		email_verified: boolean;
	} | null;
	tools: { name: string; status: string; at: Date }[];
	leads: {
		kind: string;
		job_type: string | null;
		location_text: string | null;
		timing_text: string | null;
		budget_text: string | null;
		details: string | null;
		is_verified: boolean;
	}[];
	appointments: {
		starts_at: Date;
		ends_at: Date;
		status: string;
		purpose: string | null;
	}[];
	tasks: { kind: string; title: string; status: string }[];
	product_requests: {
		product_name: string;
		quantity: number;
		kind: string;
		status: string;
	}[];
}

export async function getCallRecord(
	deps: ServiceDeps,
	call_id: string,
): Promise<Result<CallRecord, { code: "not_found" }>> {
	if (!isUuid(call_id)) return err({ code: "not_found" });
	const { db } = deps;
	const [call] = await db.select().from(calls).where(eq(calls.id, call_id));
	if (call === undefined) return err({ code: "not_found" });
	const [contact, tools, leadRows, booked, taskRows, requests] =
		await Promise.all([
			call.contactId === null
				? undefined
				: db
						.select({
							full_name: contacts.fullName,
							phone_e164: contacts.phoneE164,
							email: contacts.email,
							name_at: contacts.nameVerifiedAt,
							phone_at: contacts.phoneVerifiedAt,
							email_at: contacts.emailVerifiedAt,
						})
						.from(contacts)
						.where(eq(contacts.id, call.contactId))
						.then((rows) => rows[0]),
			db
				.select({
					name: toolInvocations.toolName,
					status: toolInvocations.status,
					at: toolInvocations.createdAt,
				})
				.from(toolInvocations)
				.where(eq(toolInvocations.callId, call_id))
				.orderBy(asc(toolInvocations.createdAt))
				.limit(LIMIT),
			db
				.select({
					kind: leads.kind,
					job_type: leads.jobType,
					location_text: leads.locationText,
					timing_text: leads.timingText,
					budget_text: leads.budgetText,
					details: leads.details,
					is_verified: leads.isVerified,
				})
				.from(leads)
				.where(eq(leads.callId, call_id))
				.orderBy(asc(leads.createdAt))
				.limit(LIMIT),
			db
				.select({
					starts_at: appointments.startsAt,
					ends_at: appointments.endsAt,
					status: appointments.status,
					purpose: appointments.purpose,
				})
				.from(appointments)
				.where(eq(appointments.createdByCallId, call_id))
				.orderBy(asc(appointments.startsAt))
				.limit(LIMIT),
			db
				.select({ kind: tasks.kind, title: tasks.title, status: tasks.status })
				.from(tasks)
				.where(eq(tasks.callId, call_id))
				.orderBy(asc(tasks.createdAt))
				.limit(LIMIT),
			db
				.select({
					product_name: products.name,
					quantity: productRequests.quantity,
					kind: productRequests.kind,
					status: productRequests.status,
				})
				.from(productRequests)
				.innerJoin(products, eq(products.id, productRequests.productId))
				.where(eq(productRequests.callId, call_id))
				.orderBy(asc(productRequests.createdAt))
				.limit(LIMIT),
		]);
	return ok({
		call_id,
		from_e164: call.fromE164,
		started_at: call.startedAt,
		ended_at: call.endedAt,
		end_reason: call.endReason,
		urgent: call.urgent,
		summary: call.summary,
		contact:
			contact === undefined
				? null
				: {
						full_name: contact.full_name,
						phone_e164: contact.phone_e164,
						email: contact.email,
						name_verified: contact.name_at !== null,
						phone_verified: contact.phone_at !== null,
						email_verified: contact.email_at !== null,
					},
		tools,
		leads: leadRows,
		appointments: booked,
		tasks: taskRows,
		product_requests: requests,
	});
}
