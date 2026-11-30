import {
	and,
	asc,
	desc,
	eq,
	inArray,
	isNull,
	like,
	or,
	sql,
} from "drizzle-orm";
import {
	appointments,
	auditEvents,
	calls,
	callTurns,
	leads,
	outboundMessages,
	ownerAlerts,
	pendingActions,
	productRequests,
	products,
	tasks,
} from "../db/schema.js";
import type {
	CallSort,
	DetailsAction,
	NoteRecords,
	VisitStep,
} from "../domain/call_note/records.js";
import { mayBeCard } from "../domain/call_note/strip.js";
import {
	CARD_REDACTION_MARK,
	SECURITY_CODE_REDACTION_MARK,
} from "../domain/safety/redact_card_numbers.js";
import {
	WEB_CHAT_PROVIDER,
	WEB_FORM_PROVIDERS,
} from "../domain/shared/web_forms.js";
import { isUuid, type ServiceDeps } from "./deps.js";
import {
	DETAILS,
	PHONE_NOT_KEPT,
	rejectedByCaller,
	resultOf,
} from "./details_marks.js";
import { isErasedCall } from "./erased_call.js";

/*
 * The records of one call's note, every one read by the call's id: never the contact's record,
 * another call's rows, what was said (beyond whether there was any, and the marks that stand for
 * removed digits), the stored summary, or a task's words. It reads and writes nothing.
 */

const CARD_EVENTS = [
	"card_redacted",
	"action_card_withdrawn",
	"contact_phone_withdrawn",
];
const VISIT_EVENTS: ReadonlyMap<string, VisitStep["kind"]> = new Map([
	["appointment_booked", "booked"],
	["appointment_rescheduled", "moved"],
	["appointment_cancelled", "cancelled"],
	["appointment_change_requested", "change_requested"],
]);
const UNVERIFIED = "contact_details_saved_unverified";
/** RD-N32: a complete phone the caller said was masked (rule D). Its record holds no digit. */
const PHONE_MASKED = "caller_phone_masked";
const CONNECTED = "transfer_connected";

type Row = Record<string, unknown>;
const asRow = (value: unknown): Row =>
	value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Row)
		: {};
const words = (value: unknown): string | undefined =>
	typeof value === "string" && value.trim() !== "" ? value : undefined;

/**
 * The number as given. The tool keeps the number alone in `phone_e164` and the number with its
 * extension in `phone_raw`, so the raw one comes first: card digits said as a number and its
 * extension are judged whole (security review S-1). Two that differ otherwise are judged together,
 * so a card split between them is hidden, never shown.
 */
function phoneOfPayload(payload: Row): string | undefined {
	const raw = words(payload.phone_raw);
	const e164 = words(payload.phone_e164);
	if (raw === undefined || e164 === undefined || raw.includes(e164))
		return raw ?? e164;
	const together = `${raw} ${e164}`;
	return mayBeCard(together) ? together : raw;
}

function sortOf(provider: string): CallSort {
	if (WEB_FORM_PROVIDERS.some((form) => form === provider)) return "web_form";
	if (provider === WEB_CHAT_PROVIDER) return "web_chat";
	if (provider === "text_sms") return "text";
	return provider === "testphone" ? "test_phone" : "phone";
}

async function detailsOf(
	{ db }: ServiceDeps,
	call_id: string,
): Promise<DetailsAction[]> {
	const rows = await db
		.select({
			status: pendingActions.status,
			payload: pendingActions.payload,
			result: pendingActions.result,
			createdAt: pendingActions.createdAt,
			resolvedAt: pendingActions.resolvedAt,
		})
		.from(pendingActions)
		.where(
			and(
				eq(pendingActions.callId, call_id),
				eq(pendingActions.toolName, DETAILS),
			),
		)
		// Of two made at one moment, the one last written is taken as the later (`age(xmin)`
		// survives a wrap of transaction ids). Only a tie of times is decided so.
		.orderBy(
			asc(pendingActions.createdAt),
			desc(sql`age(${pendingActions}.xmin)`),
			asc(pendingActions.id),
		);
	return rows.map((row) => {
		const payload = asRow(row.payload);
		const result = resultOf(row);
		const name = words(payload.full_name);
		const phone = phoneOfPayload(payload);
		return {
			status: row.status,
			committed: row.status === "confirmed" && result.status === "ok",
			rejected_by_caller: rejectedByCaller(row),
			phone_withdrawn: PHONE_NOT_KEPT in result,
			created_at: row.createdAt,
			resolved_at: row.resolvedAt,
			...(name === undefined ? {} : { name }),
			...(phone === undefined ? {} : { phone }),
		};
	});
}

async function heardOf({ db }: ServiceDeps, call_id: string) {
	const marked = or(
		...[CARD_REDACTION_MARK, SECURITY_CODE_REDACTION_MARK].map((mark) =>
			like(callTurns.text, `%${mark}%`),
		),
	);
	const [row] = await db
		.select({
			heard: sql<boolean>`coalesce(bool_or(${callTurns.kind} in ('speech', 'dtmf')), false)`,
			marked: sql<boolean>`coalesce(bool_or(${marked}), false)`,
		})
		.from(callTurns)
		.where(and(eq(callTurns.callId, call_id), eq(callTurns.role, "caller")));
	return { heard: row?.heard === true, marked: row?.marked === true };
}

const eventsOf = ({ db }: ServiceDeps, call_id: string) =>
	db
		.select({
			action: auditEvents.action,
			entityId: auditEvents.entityId,
			data: auditEvents.data,
			at: auditEvents.at,
		})
		.from(auditEvents)
		.where(
			and(
				eq(auditEvents.callId, call_id),
				inArray(auditEvents.action, [
					...CARD_EVENTS,
					...VISIT_EVENTS.keys(),
					UNVERIFIED,
					CONNECTED,
					PHONE_MASKED,
				]),
			),
		)
		.orderBy(asc(auditEvents.id));
type Event = Awaited<ReturnType<typeof eventsOf>>[number];

/** A visit that is gone, or an event that names none, is left out. */
async function visitsOf(
	{ db }: ServiceDeps,
	events: readonly Event[],
): Promise<VisitStep[]> {
	const named = events.flatMap(({ action, entityId, data }) => {
		const kind = VISIT_EVENTS.get(action);
		return kind === undefined || entityId === null || !isUuid(entityId)
			? []
			: [{ kind, appointment_id: entityId, from: asRow(data) }];
	});
	// Read whether or not there is one: a table that cannot be read is no note, every time.
	const rows = await db
		.select({ id: appointments.id, startsAt: appointments.startsAt })
		.from(appointments)
		.where(
			inArray(
				appointments.id,
				named.map((one) => one.appointment_id),
			),
		);
	const starts = new Map(rows.map((row) => [row.id, row.startsAt]));
	return named.flatMap(({ kind, appointment_id, from }) => {
		const starts_at = starts.get(appointment_id);
		return starts_at === undefined
			? []
			: [
					{
						kind,
						appointment_id,
						from_id:
							kind === "moved"
								? (words(from.from_appointment_id) ?? null)
								: null,
						starts_at,
					},
				];
	});
}

async function wantedOf({ db }: ServiceDeps, call_id: string) {
	return {
		leads: await db
			.select({ kind: leads.kind, jobType: leads.jobType })
			.from(leads)
			.where(eq(leads.callId, call_id))
			.orderBy(asc(leads.createdAt), asc(leads.id)),
		requests: await db
			.select({ name: products.name, status: productRequests.status })
			.from(productRequests)
			.innerJoin(products, eq(products.id, productRequests.productId))
			.where(eq(productRequests.callId, call_id))
			.orderBy(asc(productRequests.createdAt), asc(productRequests.id)),
		tasks: await db
			.select({ kind: tasks.kind, status: tasks.status })
			.from(tasks)
			.where(eq(tasks.callId, call_id))
			.orderBy(asc(tasks.createdAt), asc(tasks.id)),
	};
}

async function askingOf({ db }: ServiceDeps, call_id: string) {
	const alerts = await db
		.select({ id: ownerAlerts.id })
		.from(ownerAlerts)
		.where(
			and(eq(ownerAlerts.callId, call_id), isNull(ownerAlerts.acknowledgedAt)),
		)
		.limit(1);
	const messages = await db
		.select({ id: outboundMessages.id })
		.from(outboundMessages)
		.where(
			and(
				eq(outboundMessages.callId, call_id),
				eq(outboundMessages.status, "pending_approval"),
			),
		);
	return { alert: alerts.length > 0, messages: messages.length };
}

function cardOf(
	events: readonly Event[],
	undated: boolean,
): NoteRecords["card"] {
	const times = events
		.filter(({ action }) => CARD_EVENTS.includes(action))
		.map(({ at }) => at.getTime());
	return {
		any: times.length > 0 || undated,
		undated: times.length === 0 && undated,
		last_at: times.length === 0 ? null : new Date(Math.max(...times)),
	};
}

function fieldsOf(events: readonly Event[]): string[] {
	return events
		.filter(({ action }) => action === UNVERIFIED)
		.flatMap(({ data }) => {
			const { fields } = asRow(data);
			return Array.isArray(fields) ? fields : [];
		})
		.filter((field) => typeof field === "string");
}

/** Undefined: no such call. */
export async function readNoteRecords(
	deps: ServiceDeps,
	call_id: string,
): Promise<NoteRecords | undefined> {
	if (!isUuid(call_id)) return undefined;
	const [call] = await deps.db
		.select({
			provider: calls.provider,
			endedAt: calls.endedAt,
			endReason: calls.endReason,
			fromE164: calls.fromE164,
			urgent: calls.urgent,
			isSimulated: calls.isSimulated,
			isSeeded: calls.isSeeded,
		})
		.from(calls)
		.where(eq(calls.id, call_id));
	if (call === undefined) return undefined;
	const erased = await isErasedCall(deps.db, call_id);
	const details = await detailsOf(deps, call_id);
	const { heard, marked } = await heardOf(deps, call_id);
	const events = await eventsOf(deps, call_id);
	const visits = await visitsOf(deps, events);
	const wanted = await wantedOf(deps, call_id);
	const asking = await askingOf(deps, call_id);
	return {
		call: {
			sort: sortOf(call.provider),
			ended_at: call.endedAt,
			end_reason: call.endReason,
			from_e164: call.fromE164,
			urgent: call.urgent,
			simulated: call.isSimulated,
			seeded: call.isSeeded,
		},
		erased,
		caller_heard: heard,
		details,
		unverified_fields: fieldsOf(events),
		card: cardOf(
			events,
			marked || details.some((action) => action.phone_withdrawn),
		),
		phone_masked: events.some(({ action }) => action === PHONE_MASKED),
		lead_kinds: wanted.leads.map((lead) => lead.kind),
		job_types: wanted.leads.flatMap(({ jobType }) =>
			jobType === null ? [] : [jobType],
		),
		products: wanted.requests.map((request) => request.name),
		task_kinds: wanted.tasks.map((task) => task.kind),
		visits,
		transferred:
			call.endReason === "transferred" ||
			events.some(({ action }) => action === CONNECTED),
		waiting: {
			open_tasks: wanted.tasks
				.filter(({ status }) => status === "open" || status === "in_progress")
				.map((task) => task.kind),
			...asking,
			product_requests: wanted.requests.filter(
				({ status }) => status === "pending_owner_approval",
			).length,
		},
		services: deps.config.website.services.map((service) => service.name),
		timezone: deps.config.locale.timezone ?? null,
	};
}
