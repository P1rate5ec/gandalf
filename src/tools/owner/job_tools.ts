import { z } from "zod";
import {
	APPOINTMENT_TYPES,
	JOB_EVENT_KINDS,
} from "../../domain/automations/run/settings.js";
import { followUpsView } from "../../services/follow_ups/console.js";
import * as jobs from "../../services/follow_ups/owner_jobs.js";
import * as facts from "../../services/owner/approval_facts.js";
import { about, aboutEach } from "./about.js";
import {
	found,
	instant,
	outside,
	settle,
	uuid,
	uuidOrNone,
} from "./results.js";
import { type AnyOwnerTool, defineOwnerTool } from "./types.js";

/** Jobs and what the owner records about the work. Every change is a customer's record. */

const desk = defineOwnerTool({
	name: "show_job_desk",
	scope: "owner",
	description:
		"Open jobs, leads that can have an estimate, approved quotes and holds, and past visits still marked booked.",
	args: z.strictObject({}),
	effects: () => ["read"],
	summary: () => "look at the jobs",
	async execute(ctx) {
		const v = await followUpsView(ctx.deps, { now: ctx.deps.clock.now() });
		return found(
			{
				jobs: v.jobs.map((r) => ({
					job_id: r.id,
					service_id: r.service,
					status: r.status,
				})),
				leads: v.leads.map((r) => ({ lead_id: r.id, status: r.status })),
				quotes: v.quotes.map((r) => ({
					product_request_id: r.id,
					kind: r.kind,
					status: r.status,
				})),
				visits: v.visits.map((r) => ({
					appointment_id: r.id,
					starts_at: r.starts_at.toISOString(),
				})),
			},
			[
				...v.jobs.map((r) =>
					outside("jobs.contact", r.id, { name: r.contact }),
				),
				...v.leads.map((r) =>
					outside("leads.contact", r.id, { name: r.contact }),
				),
				...v.quotes.map((r) =>
					outside("quotes.product", r.id, { product: r.product }),
				),
				...v.visits.map((r) =>
					outside("visits.contact", r.id, { name: r.contact }),
				),
			],
		);
	},
});

const create = defineOwnerTool({
	name: "create_job",
	scope: "owner",
	description:
		"Open a job for a contact. lead_id and service_id may be empty strings. The owner is asked to approve it.",
	args: z.strictObject({
		contact_id: uuid,
		lead_id: uuidOrNone,
		service_id: z.string().max(41),
	}),
	effects: () => ["crm_record"],
	summary: (a) =>
		`open a job${a.service_id === "" ? "" : ` for ${a.service_id}`}`,
	record: (ctx, a) =>
		aboutEach(ctx, [
			[a.lead_id, facts.leadFacts],
			[a.contact_id, facts.contactFacts],
		]),
	execute: (ctx, a) =>
		settle(
			jobs.createJob(ctx.deps, {
				contact_id: a.contact_id,
				...(a.lead_id === "" ? {} : { lead_id: a.lead_id }),
				...(a.service_id === "" ? {} : { service_id: a.service_id }),
			}),
		),
});

const onJob = (
	name: string,
	words: string,
	run: typeof jobs.startJob,
): AnyOwnerTool =>
	defineOwnerTool({
		name,
		scope: "owner",
		description: `${words}. The owner is asked to approve it.`,
		args: z.strictObject({ job_id: uuid }),
		effects: () => ["crm_record"],
		summary: () => words.toLowerCase(),
		record: about("job_id", facts.jobFacts),
		execute: (ctx, a) => settle(run(ctx.deps, a)),
	});

const event = defineOwnerTool({
	name: "add_job_event",
	scope: "owner",
	description:
		"Record an arrival, a milestone, a delay or a note on a job; a switched-on function may tell the customer. The owner is asked to approve it.",
	args: z.strictObject({ job_id: uuid, kind: z.enum(JOB_EVENT_KINDS) }),
	effects: () => ["crm_record"],
	summary: (a) => `record a job ${a.kind}`,
	record: about("job_id", facts.jobFacts),
	execute: (ctx, a) => settle(jobs.addJobEvent(ctx.deps, a)),
});

const nextPhase = defineOwnerTool({
	name: "set_next_phase",
	scope: "owner",
	description:
		"The date to ask a customer about the next phase; an empty string clears it. The owner is asked to approve it.",
	args: z.strictObject({
		job_id: uuid,
		at: z.union([instant, z.literal("")]),
	}),
	effects: () => ["crm_record"],
	summary: (a) =>
		a.at === "" ? "clear a next-phase date" : `set a next-phase date, ${a.at}`,
	record: about("job_id", facts.jobFacts),
	execute: (ctx, a) =>
		settle(
			jobs.setNextPhaseDate(ctx.deps, {
				job_id: a.job_id,
				at: a.at === "" ? null : new Date(a.at),
			}),
		),
});

const sent = {
	channel: z.enum(["sms", "email", "paper", "in_person"]),
	/** Integer minor units, with its currency; both null when no amount is recorded. */
	amount_minor: z.int().min(0).nullable(),
	currency: z
		.string()
		.regex(/^[A-Z]{3}$/)
		.nullable(),
};
const amount = (a: { amount_minor: number | null; currency: string | null }) =>
	a.amount_minor === null && a.currency === null
		? {}
		: {
				...(a.amount_minor === null ? {} : { amount_minor: a.amount_minor }),
				...(a.currency === null ? {} : { currency: a.currency }),
			};

const estimate = defineOwnerTool({
	name: "record_estimate_sent",
	scope: "owner",
	description:
		"Record that the owner sent an estimate; the amount, if known, in minor units. The owner is asked to approve it.",
	args: z.strictObject({ lead_id: uuid, ...sent }),
	effects: () => ["crm_record"],
	summary: () => "record an estimate as sent",
	record: about("lead_id", facts.leadFacts),
	execute: (ctx, a) =>
		settle(
			jobs.recordEstimateSent(ctx.deps, {
				lead_id: a.lead_id,
				channel: a.channel,
				...amount(a),
			}),
		),
});

const quote = defineOwnerTool({
	name: "record_quote_sent",
	scope: "owner",
	description:
		"Record that the owner sent an approved product quote; the amount, if known, in minor units. The owner is asked to approve it.",
	args: z.strictObject({ product_request_id: uuid, ...sent }),
	effects: () => ["crm_record"],
	summary: () => "record a product quote as sent",
	record: about("product_request_id", facts.requestLine),
	execute: (ctx, a) =>
		settle(
			jobs.recordProductQuoteSent(ctx.deps, {
				product_request_id: a.product_request_id,
				channel: a.channel,
				...amount(a),
			}),
		),
});

const noShow = defineOwnerTool({
	name: "mark_no_show",
	scope: "owner",
	description: "Mark a past visit as missed. The owner is asked to approve it.",
	args: z.strictObject({ appointment_id: uuid }),
	effects: () => ["crm_record"],
	summary: () => "mark a visit as missed",
	record: about("appointment_id", facts.visitFacts),
	execute: (ctx, a) => settle(jobs.markNoShow(ctx.deps, a)),
});

const visitType = defineOwnerTool({
	name: "set_visit_type",
	scope: "owner",
	description:
		"Say what kind of visit it is. The owner is asked to approve it.",
	args: z.strictObject({
		appointment_id: uuid,
		type: z.enum(APPOINTMENT_TYPES),
	}),
	effects: () => ["crm_record"],
	summary: (a) => `mark a visit as ${a.type.replaceAll("_", " ")}`,
	record: about("appointment_id", facts.visitFacts),
	execute: (ctx, a) => settle(jobs.setAppointmentType(ctx.deps, a)),
});

const holdEnd = defineOwnerTool({
	name: "set_hold_end",
	scope: "owner",
	description:
		"Say when a product hold ends. The owner is asked to approve it.",
	args: z.strictObject({ product_request_id: uuid, expires_at: instant }),
	effects: () => ["crm_record"],
	summary: (a) => `end a hold at ${a.expires_at}`,
	record: about("product_request_id", facts.requestFacts),
	execute: (ctx, a) =>
		settle(
			jobs.setHoldEnd(ctx.deps, {
				product_request_id: a.product_request_id,
				expires_at: new Date(a.expires_at),
			}),
		),
});

export const JOB_TOOLS: readonly AnyOwnerTool[] = [
	desk,
	create,
	onJob("start_job", "Start a job", jobs.startJob),
	onJob("finish_job", "Mark a job complete", jobs.markJobComplete),
	onJob("cancel_job", "Cancel a job", jobs.cancelJob),
	event,
	nextPhase,
	estimate,
	quote,
	noShow,
	visitType,
	holdEnd,
];
