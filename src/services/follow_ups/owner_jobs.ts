import { and, eq } from "drizzle-orm";
import {
	appointments,
	appointmentTypes,
	contacts,
	jobEvents,
	jobs,
	leads,
	productHolds,
	productRequests,
	quoteSentEvents,
} from "../../db/schema.js";
import {
	APPOINTMENT_TYPES,
	JOB_EVENT_KINDS,
} from "../../domain/automations/run/settings.js";
import { canTransitionJob, type JobStatus } from "../../domain/jobs/machine.js";
import { canTransitionAppointment } from "../../domain/lead/index.js";
import { MAX_AMOUNT_MINOR_UNITS } from "../../domain/pricing/index.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";
import { advanceLeadInTx } from "../lead_status.js";
import { readSettings } from "./context.js";
import {
	auditOwner,
	done,
	OWNER,
	type OwnerResult,
	refuse,
} from "./owner_common.js";

/*
 * What the owner records about the work: jobs and their events, estimates and quotes sent,
 * missed visits, kinds of visit and the end of a hold. Nothing here sends anything.
 */

export async function createJob(
	deps: ServiceDeps,
	input: { contact_id: string; lead_id?: string; service_id?: string },
): Promise<OwnerResult<{ job_id: string }>> {
	if (!isUuid(input.contact_id))
		return refuse("not_found", "There is no such contact.");
	if (input.lead_id !== undefined && !isUuid(input.lead_id))
		return refuse("not_found", "There is no such lead.");
	const { services } = await readSettings(deps);
	if (
		input.service_id !== undefined &&
		(services === undefined || !Object.hasOwn(services, input.service_id))
	)
		return refuse("invalid_input", "That service is not on the service list.");
	return inTransaction(deps, async (tx, txDeps) => {
		const [contact] = await tx
			.select({ id: contacts.id, deletedAt: contacts.deletedAt })
			.from(contacts)
			.where(eq(contacts.id, input.contact_id));
		if (contact === undefined || contact.deletedAt !== null)
			return refuse("not_found", "There is no such contact.");
		if (input.lead_id !== undefined) {
			const [lead] = await tx
				.select({ contactId: leads.contactId })
				.from(leads)
				.where(eq(leads.id, input.lead_id));
			if (lead === undefined || lead.contactId !== contact.id)
				return refuse("invalid_input", "That lead is not this contact's.");
		}
		const job_id = txDeps.ids.uuid();
		const now = deps.clock.now();
		await tx.insert(jobs).values({
			id: job_id,
			contactId: contact.id,
			leadId: input.lead_id ?? null,
			serviceId: input.service_id ?? null,
			createdAt: now,
			updatedAt: now,
		});
		await auditOwner(tx, deps, "job_created", "job", job_id, {
			contact_id: contact.id,
		});
		return done({ job_id });
	});
}

async function moveJob(
	deps: ServiceDeps,
	job_id: string,
	to: JobStatus,
): Promise<OwnerResult<{ job_id: string }>> {
	if (!isUuid(job_id)) return refuse("not_found", "There is no such job.");
	return inTransaction(deps, async (tx) => {
		const [job] = await tx
			.select()
			.from(jobs)
			.where(eq(jobs.id, job_id))
			.for("update");
		if (job === undefined) return refuse("not_found", "There is no such job.");
		const from = job.status as JobStatus;
		const allowed = canTransitionJob(from, to, "owner");
		if (!allowed.ok)
			return refuse(
				"invalid_transition",
				`A job cannot move from ${from} to ${to}.`,
			);
		const now = deps.clock.now();
		await tx
			.update(jobs)
			.set({
				status: to,
				updatedAt: now,
				...(to === "in_progress" ? { startedAt: now } : {}),
				...(to === "completed" ? { completedAt: now, completedBy: OWNER } : {}),
				...(to === "cancelled" ? { cancelledAt: now } : {}),
			})
			.where(eq(jobs.id, job_id));
		await auditOwner(tx, deps, "job_status_changed", "job", job_id, {
			from,
			to,
		});
		return done({ job_id });
	});
}

export const startJob = (deps: ServiceDeps, input: { job_id: string }) =>
	moveJob(deps, input.job_id, "in_progress");
export const markJobComplete = (deps: ServiceDeps, input: { job_id: string }) =>
	moveJob(deps, input.job_id, "completed");
export const cancelJob = (deps: ServiceDeps, input: { job_id: string }) =>
	moveJob(deps, input.job_id, "cancelled");

export async function addJobEvent(
	deps: ServiceDeps,
	input: { job_id: string; kind: string },
): Promise<OwnerResult<{ event_id: string }>> {
	const kind = JOB_EVENT_KINDS.find((k) => k === input.kind);
	if (kind === undefined)
		return refuse("invalid_input", "That is not a kind of job event.");
	if (!isUuid(input.job_id))
		return refuse("not_found", "There is no such job.");
	return inTransaction(deps, async (tx, txDeps) => {
		const [job] = await tx
			.select({ status: jobs.status })
			.from(jobs)
			.where(eq(jobs.id, input.job_id))
			.for("update");
		if (job === undefined) return refuse("not_found", "There is no such job.");
		if (job.status !== "scheduled" && job.status !== "in_progress")
			return refuse("invalid_transition", "That job is closed.");
		const event_id = txDeps.ids.uuid();
		await tx.insert(jobEvents).values({
			id: event_id,
			jobId: input.job_id,
			kind,
			at: deps.clock.now(),
			recordedBy: OWNER,
		});
		await auditOwner(tx, deps, "job_event_added", "job", input.job_id, {
			event_id,
			kind,
		});
		return done({ event_id });
	});
}

export async function setNextPhaseDate(
	deps: ServiceDeps,
	input: { job_id: string; at: Date | null },
): Promise<OwnerResult<{ job_id: string }>> {
	if (!isUuid(input.job_id))
		return refuse("not_found", "There is no such job.");
	const rows = await deps.db
		.update(jobs)
		.set({ nextPhaseFollowUpAt: input.at, updatedAt: deps.clock.now() })
		.where(eq(jobs.id, input.job_id))
		.returning({ id: jobs.id });
	if (rows.length === 0) return refuse("not_found", "There is no such job.");
	await auditOwner(
		deps.db,
		deps,
		"job_next_phase_date_set",
		"job",
		input.job_id,
		{ set: input.at !== null },
	);
	return done({ job_id: input.job_id });
}

interface QuoteSent {
	readonly channel: string;
	readonly amount_minor?: number;
	readonly currency?: string;
	readonly sent_at?: Date;
}

function quoteProblem(deps: ServiceDeps, input: QuoteSent): string | null {
	if (!["sms", "email", "paper", "in_person"].includes(input.channel))
		return "The channel is sms, email, paper or in_person.";
	if ((input.amount_minor === undefined) !== (input.currency === undefined))
		return "An amount goes with its currency.";
	if (
		input.amount_minor !== undefined &&
		(!Number.isSafeInteger(input.amount_minor) ||
			input.amount_minor < 0 ||
			input.amount_minor > MAX_AMOUNT_MINOR_UNITS ||
			!/^[A-Z]{3}$/.test(input.currency ?? ""))
	)
		return "The amount is in whole minor units of one currency.";
	if (input.sent_at !== undefined && input.sent_at > deps.clock.now())
		return "It cannot have been sent in the future.";
	return null;
}

/** An estimate the owner sent: the lead moves to quoted and the day marks count from here. */
export async function recordEstimateSent(
	deps: ServiceDeps,
	input: QuoteSent & { lead_id: string },
): Promise<OwnerResult<{ event_id: string }>> {
	const problem = quoteProblem(deps, input);
	if (problem !== null) return refuse("invalid_input", problem);
	if (!isUuid(input.lead_id))
		return refuse("not_found", "There is no such lead.");
	return inTransaction(deps, async (tx, txDeps) => {
		const [lead] = await tx
			.select({ kind: leads.kind, status: leads.status })
			.from(leads)
			.where(eq(leads.id, input.lead_id));
		if (lead === undefined)
			return refuse("not_found", "There is no such lead.");
		if (lead.kind !== "construction")
			return refuse("not_allowed", "Only a construction lead has an estimate.");
		if (lead.status !== "quoted") {
			const moved = await advanceLeadInTx(
				tx,
				txDeps,
				input.lead_id,
				"quoted",
				"owner",
			);
			if (!moved.ok) return refuse("invalid_transition", moved.error.message);
		}
		const event_id = txDeps.ids.uuid();
		const now = deps.clock.now();
		await tx.insert(quoteSentEvents).values({
			id: event_id,
			leadId: input.lead_id,
			sentAt: input.sent_at ?? now,
			channel: input.channel,
			amountMinor: input.amount_minor ?? null,
			currency: input.currency ?? null,
			recordedBy: OWNER,
			createdAt: now,
		});
		await auditOwner(
			tx,
			deps,
			"estimate_sent_recorded",
			"lead",
			input.lead_id,
			{
				event_id,
				channel: input.channel,
			},
		);
		return done({ event_id });
	});
}

export async function recordProductQuoteSent(
	deps: ServiceDeps,
	input: QuoteSent & { product_request_id: string },
): Promise<OwnerResult<{ event_id: string }>> {
	const problem = quoteProblem(deps, input);
	if (problem !== null) return refuse("invalid_input", problem);
	const id = input.product_request_id;
	if (!isUuid(id)) return refuse("not_found", "There is no such request.");
	return inTransaction(deps, async (tx, txDeps) => {
		const [request] = await tx
			.select({ kind: productRequests.kind, status: productRequests.status })
			.from(productRequests)
			.where(eq(productRequests.id, id));
		if (request === undefined || request.kind !== "quote")
			return refuse("not_found", "There is no such quote request.");
		if (request.status !== "approved")
			return refuse("not_allowed", "Only an approved quote can be sent.");
		const event_id = txDeps.ids.uuid();
		const now = deps.clock.now();
		await tx.insert(quoteSentEvents).values({
			id: event_id,
			productRequestId: id,
			sentAt: input.sent_at ?? now,
			channel: input.channel,
			amountMinor: input.amount_minor ?? null,
			currency: input.currency ?? null,
			recordedBy: OWNER,
			createdAt: now,
		});
		await auditOwner(
			tx,
			deps,
			"product_quote_sent_recorded",
			"product_request",
			id,
			{ event_id, channel: input.channel },
		);
		return done({ event_id });
	});
}

export async function markNoShow(
	deps: ServiceDeps,
	input: { appointment_id: string },
): Promise<OwnerResult<{ appointment_id: string }>> {
	const id = input.appointment_id;
	if (!isUuid(id)) return refuse("not_found", "There is no such visit.");
	return inTransaction(deps, async (tx) => {
		const [visit] = await tx
			.select()
			.from(appointments)
			.where(eq(appointments.id, id))
			.for("update");
		if (visit === undefined)
			return refuse("not_found", "There is no such visit.");
		const now = deps.clock.now();
		const allowed = canTransitionAppointment(visit.status, "no_show", "owner");
		if (!allowed.ok || visit.startsAt > now)
			return refuse(
				"invalid_transition",
				"Only a booked visit whose time has come can be a no-show.",
			);
		await tx
			.update(appointments)
			.set({ status: "no_show", updatedAt: now })
			.where(eq(appointments.id, id));
		await auditOwner(tx, deps, "appointment_no_show", "appointment", id);
		return done({ appointment_id: id });
	});
}

export async function setAppointmentType(
	deps: ServiceDeps,
	input: { appointment_id: string; type: string },
): Promise<OwnerResult<{ appointment_id: string }>> {
	const type = APPOINTMENT_TYPES.find((t) => t === input.type);
	if (type === undefined)
		return refuse("invalid_input", "That is not a kind of visit.");
	if (!isUuid(input.appointment_id))
		return refuse("not_found", "There is no such visit.");
	return inTransaction(deps, async (tx) => {
		const [visit] = await tx
			.select({ id: appointments.id })
			.from(appointments)
			.where(eq(appointments.id, input.appointment_id));
		if (visit === undefined)
			return refuse("not_found", "There is no such visit.");
		const set = { type, recordedBy: OWNER, recordedAt: deps.clock.now() };
		await tx
			.insert(appointmentTypes)
			.values({ appointmentId: visit.id, ...set })
			.onConflictDoUpdate({ target: appointmentTypes.appointmentId, set });
		await auditOwner(
			tx,
			deps,
			"appointment_type_set",
			"appointment",
			visit.id,
			{
				type,
			},
		);
		return done({ appointment_id: visit.id });
	});
}

export async function setHoldEnd(
	deps: ServiceDeps,
	input: { product_request_id: string; expires_at: Date },
): Promise<OwnerResult<{ product_request_id: string }>> {
	const id = input.product_request_id;
	if (!isUuid(id)) return refuse("not_found", "There is no such hold.");
	return inTransaction(deps, async (tx) => {
		const [hold] = await tx
			.select({ id: productRequests.id })
			.from(productRequests)
			.where(and(eq(productRequests.id, id), eq(productRequests.kind, "hold")));
		if (hold === undefined)
			return refuse("not_found", "There is no such hold.");
		const set = {
			expiresAt: input.expires_at,
			recordedBy: OWNER,
			recordedAt: deps.clock.now(),
		};
		await tx
			.insert(productHolds)
			.values({ productRequestId: id, ...set })
			.onConflictDoUpdate({ target: productHolds.productRequestId, set });
		await auditOwner(tx, deps, "hold_end_set", "product_request", id);
		return done({ product_request_id: id });
	});
}
