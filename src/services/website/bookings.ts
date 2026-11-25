import { and, eq } from "drizzle-orm";
import type { BusinessConfig } from "../../config/business.js";
import { appointments } from "../../db/schema.js";
import type { EmergencyLexicon } from "../../domain/safety/index.js";
import {
	type AppointmentType,
	configuredTypes,
	formatSlotForSpeech,
	type Interval,
	OWNER_APPOINTMENT,
} from "../../domain/scheduling/index.js";
import { err, ok, type Result } from "../../domain/shared/result.js";
import { requestAppointment } from "../appointment_requests.js";
import { recordAudit } from "../audit.js";
import { bookAppointment, schedulingRules } from "../booking.js";
import { saveUnverifiedCallerDetails } from "../contacts.js";
import type { ServiceDeps } from "../deps.js";
import { upsertLeadForCall } from "../intake.js";
import { upsertTaskForCall } from "../tasks.js";
import type { LinkKind } from "./booking_links.js";
import { draftWebReply, type ReplyBy } from "./replies.js";
import {
	callerDetailsOf,
	fileOnce,
	isDangerous,
	raiseWebUrgent,
	type VisitorDetails,
	withoutCards,
} from "./submissions.js";

/*
 * Visits booked on the website. Called only after the visitor confirmed the written read-back
 * page. The visit goes through the booking service a call uses: the same rules, the same calendar
 * lock, the same visit number. What was typed is saved unverified: agreeing to one's own typing
 * does not show that the number or the mailbox is one's own.
 */

export interface VisitInput extends VisitorDetails {
	readonly submission_key: string;
	readonly reply_by: ReplyBy;
	readonly address?: string | undefined;
	readonly purpose: string;
	readonly type?: AppointmentType | undefined;
	/** The booking link that opened the page, when one did. */
	readonly link?: { kind: LinkKind; source_id: string } | undefined;
}

export interface VisitTools {
	readonly lexicon: EmergencyLexicon;
}

export interface VisitFiled {
	readonly status: "booked" | "requested";
	readonly label: string | null;
	readonly visit_number: string | null;
	readonly urgent: boolean;
}

/** The booking service said no after all; nothing of the form was stored. */
export interface VisitRefused {
	readonly code:
		| "slot_taken"
		| "not_bookable"
		| "scheduling_disabled"
		| "contact_not_confirmed";
	/** The words describe a danger: the page must say what to do, though nothing was stored. */
	readonly urgent: boolean;
}

class Refused extends Error {
	constructor(readonly code: VisitRefused["code"]) {
		super(code);
	}
}

export function canChooseTimes(config: BusinessConfig): boolean {
	const types = configuredTypes(config.scheduling.types);
	return types.length === 0
		? schedulingRules(config).ok
		: types.some((type) => schedulingRules(config, type).ok);
}

/** An estimate is sales work, so it is a lead; a pickup, a delivery or a call is not. */
const isLead = (type: AppointmentType | undefined) =>
	type === undefined || type === "estimate_visit";

async function leadOf(
	deps: ServiceDeps,
	call_id: string,
	input: VisitInput,
	purpose: string,
): Promise<string | undefined> {
	if (!isLead(input.type)) return undefined;
	const lead = await upsertLeadForCall(
		deps,
		call_id,
		{
			kind: "construction",
			job_type: purpose.slice(0, 120),
			details: purpose,
			...(input.address === undefined
				? {}
				: { location_text: withoutCards(input.address) }),
		},
		"system",
	);
	if (!lead.ok) throw new Error(`booking: ${lead.error.code}`);
	return lead.value.lead_id;
}

async function noteLink(
	deps: ServiceDeps,
	call_id: string,
	link: VisitInput["link"],
): Promise<void> {
	if (link === undefined) return;
	await recordAudit(deps.db, {
		actor_type: "system",
		action: "booking_link_used",
		entity_type: link.kind,
		entity_id: link.source_id,
		call_id,
		data: {},
		at: deps.clock.now(),
	});
}

/** Books the time, or asks the team for it when its kind is one the team confirms. */
export async function bookVisit(
	deps: ServiceDeps,
	tools: VisitTools,
	input: VisitInput & { readonly starts_at: Date },
): Promise<Result<VisitFiled, VisitRefused>> {
	const purpose = withoutCards(input.purpose);
	const urgent = isDangerous([input.purpose], tools.lexicon);
	const { type } = input;
	const isDraft =
		type !== undefined && deps.config.scheduling.types[type]?.mode === "draft";
	const label = (slot: Interval) =>
		formatSlotForSpeech(
			slot,
			deps.config.locale.timezone ?? "UTC",
			deps.clock.now(),
		);
	try {
		const filed = await fileOnce(
			deps,
			{ provider: "web_booking", submission_key: input.submission_key },
			async (_tx, txDeps, call_id) => {
				const saved = await saveUnverifiedCallerDetails(txDeps, call_id, {
					...callerDetailsOf(input),
					...(input.address === undefined
						? {}
						: { address: withoutCards(input.address) }),
				});
				if (saved === undefined) throw new Refused("contact_not_confirmed");
				const { contact_id } = saved;
				const lead_id = await leadOf(txDeps, call_id, input, purpose);
				let sentence: string;
				if (isDraft) {
					const asked = await requestAppointment(txDeps, {
						call_id,
						contact_id,
						type,
						starts_at: input.starts_at,
						purpose,
					});
					if (!asked.ok) throw new Refused(asked.error.code);
					sentence = `You asked for ${label(asked.value)}; the team confirms the time before it is set.`;
				} else {
					const booked = await bookAppointment(txDeps, {
						call_id,
						contact_id,
						starts_at: input.starts_at,
						purpose,
						agreed_in_writing: true,
						...(lead_id === undefined ? {} : { lead_id }),
						...(type === undefined ? {} : { type }),
					});
					if (!booked.ok) {
						const { code } = booked.error;
						throw code === "lead_not_in_call"
							? new Error(code)
							: new Refused(code);
					}
					const { visit_number } = booked.value;
					sentence = `Your visit is booked for ${label(booked.value)}.${visit_number === undefined ? "" : ` Your visit number is ${visit_number}.`}`;
				}
				if (urgent) await raiseWebUrgent(txDeps, call_id);
				await noteLink(txDeps, call_id, input.link);
				await draftWebReply(txDeps, {
					call_id,
					contact_id,
					visitor: input,
					reply_by: input.reply_by,
					extra: sentence,
				});
				return {
					kind: isDraft ? "booking_request" : "booking",
					lead_id,
					contact_id,
				};
			},
		);
		// Read back from what is stored: a form sent twice gets the visit it already made.
		const [visit] = await deps.db
			.select()
			.from(appointments)
			.where(
				and(
					eq(appointments.createdByCallId, filed.inquiry.callId),
					eq(appointments.status, "booked"),
				),
			);
		return ok({
			status: filed.inquiry.kind === "booking" ? "booked" : "requested",
			label:
				visit === undefined
					? isDraft
						? label({ starts_at: input.starts_at, ends_at: input.starts_at })
						: null
					: label({ starts_at: visit.startsAt, ends_at: visit.endsAt }),
			visit_number: visit?.visitNumber ?? null,
			urgent,
		});
	} catch (error) {
		if (error instanceof Refused) return err({ code: error.code, urgent });
		throw error;
	}
}

/** No self-service: the wish becomes a task for the team (and a lead), and nothing is booked. */
export async function requestVisit(
	deps: ServiceDeps,
	tools: VisitTools,
	input: VisitInput & { readonly preferred: string },
): Promise<VisitFiled> {
	const purpose = withoutCards(input.purpose);
	const preferred = withoutCards(input.preferred);
	const urgent = isDangerous([input.purpose, input.preferred], tools.lexicon);
	await fileOnce(
		deps,
		{ provider: "web_booking", submission_key: input.submission_key },
		async (_tx, txDeps, call_id) => {
			const saved = await saveUnverifiedCallerDetails(txDeps, call_id, {
				...callerDetailsOf(input),
				...(input.address === undefined
					? {}
					: { address: withoutCards(input.address) }),
			});
			const lead_id = await leadOf(txDeps, call_id, input, purpose);
			const kind =
				input.type === undefined
					? "visit"
					: OWNER_APPOINTMENT[input.type].toLowerCase();
			await upsertTaskForCall(txDeps, call_id, {
				kind: "follow_up",
				title: `Appointment request from the website: ${kind}`,
				body: [
					`When, in their words: ${preferred}`,
					`What for, in their words: ${purpose}`,
					"Nothing was booked. Agree a time with them.",
				].join("\n"),
				match: "kind_and_title",
				actor: "system",
				...(lead_id === undefined ? {} : { lead_id }),
			});
			if (urgent) await raiseWebUrgent(txDeps, call_id);
			await noteLink(txDeps, call_id, input.link);
			await draftWebReply(txDeps, {
				call_id,
				contact_id: saved?.contact_id ?? null,
				visitor: input,
				reply_by: input.reply_by,
			});
			return {
				kind: "booking_request",
				lead_id,
				contact_id: saved?.contact_id,
			};
		},
	);
	return { status: "requested", label: null, visit_number: null, urgent };
}
