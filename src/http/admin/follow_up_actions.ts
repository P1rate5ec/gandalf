import { z } from "zod";
import type { ServiceDeps } from "../../services/deps.js";
import {
	addAnnouncement,
	approveCampaignRun,
	cancelCampaignRun,
	prepareCampaignRun,
} from "../../services/follow_ups/owner_campaigns.js";
import type { OwnerResult } from "../../services/follow_ups/owner_common.js";
import {
	acknowledgeUrgentCall,
	closeComplaint,
	consoleOptOut,
	openComplaint,
	recordConsent,
	recordContactEvent,
	recordOptIn,
	setContactTimezone,
} from "../../services/follow_ups/owner_consent.js";
import {
	addJobEvent,
	cancelJob,
	createJob,
	markJobComplete,
	markNoShow,
	recordEstimateSent,
	recordProductQuoteSent,
	setAppointmentType,
	setHoldEnd,
	setNextPhaseDate,
	startJob,
} from "../../services/follow_ups/owner_jobs.js";
import {
	activateOfferPolicy,
	approveSend,
	createOfferPolicy,
	declineSend,
} from "../../services/follow_ups/owner_offers.js";
import { setSetting } from "../../services/follow_ups/owner_switches.js";
import {
	approveTemplate,
	createTemplateDraft,
} from "../../services/follow_ups/owner_templates.js";
import { runFollowUps } from "../../services/follow_ups/run.js";

/*
 * The owner's follow-up actions, by name: which fields a form sends and which service
 * answers. The services validate again and decide; nothing is decided here.
 */

type Action = (
	services: ServiceDeps,
	fields: unknown,
) => Promise<OwnerResult<unknown>> | undefined;

/** undefined: the form's fields are not the action's fields. */
function action<S extends z.ZodType>(
	schema: S,
	run: (
		services: ServiceDeps,
		input: z.output<S>,
	) => Promise<OwnerResult<unknown>>,
): Action {
	return (services, fields) => {
		const parsed = schema.safeParse(fields ?? {});
		return parsed.success ? run(services, parsed.data) : undefined;
	};
}

const text = z.string().trim().min(1).max(600);
const blank = z.literal("").transform(() => undefined);
const maybe = z.union([blank, text]).optional();
const instant = z.iso.datetime().transform((value) => new Date(value));
const channel = z.enum(["sms", "email"]);
const json = z
	.string()
	.max(4000)
	.transform((value, ctx): unknown => {
		if (value.trim() === "") return null;
		try {
			return JSON.parse(value);
		} catch {
			ctx.addIssue({ code: "custom", message: "not JSON" });
			return z.NEVER;
		}
	});
/** Whole minor units only: "2500" is 25.00. */
const minor = z
	.string()
	.trim()
	.regex(/^\d{1,9}$/)
	.transform(Number);

const queueId = z.strictObject({ queue_id: text });
const jobId = z.strictObject({ job_id: text });
const runId = z.strictObject({ run_id: text });
const onChannel = z.strictObject({ contact_id: text, channel });

export const FOLLOW_UP_ACTIONS: ReadonlyMap<string, Action> = new Map<
	string,
	Action
>([
	[
		"run",
		action(z.strictObject({}), async (services) => ({
			ok: true,
			value: await runFollowUps(services, { now: services.clock.now() }),
		})),
	],
	["setting", action(z.strictObject({ key: text, value: json }), setSetting)],
	[
		"template-draft",
		action(
			z.strictObject({ trigger_id: text, channel: text, body: text }),
			createTemplateDraft,
		),
	],
	[
		"template-approve",
		action(z.strictObject({ template_id: text }), approveTemplate),
	],
	[
		"announcement",
		action(z.strictObject({ subject: text }), async (services, input) => {
			const added = await addAnnouncement(services, input);
			return added.ok
				? prepareCampaignRun(services, {
						trigger_id: "announcement_run",
						announcement_id: added.value.announcement_id,
					})
				: added;
		}),
	],
	[
		"run-prepare",
		action(z.strictObject({ trigger_id: text }), prepareCampaignRun),
	],
	["run-approve", action(runId, approveCampaignRun)],
	["run-cancel", action(runId, cancelCampaignRun)],
	[
		"offer-draft",
		action(
			z.strictObject({
				kind: text,
				amount_minor: z.union([z.literal("").transform(() => null), minor]),
				currency: z.union([z.literal("").transform(() => null), text]),
			}),
			createOfferPolicy,
		),
	],
	[
		"offer-activate",
		action(z.strictObject({ policy_id: text }), activateOfferPolicy),
	],
	[
		"send-approve",
		action(queueId.extend({ payload_sha256: text }), approveSend),
	],
	["send-decline", action(queueId, declineSend)],
	[
		"job-create",
		action(
			z.strictObject({ contact_id: text, service_id: maybe }),
			(services, { contact_id, service_id }) =>
				createJob(services, {
					contact_id,
					...(service_id === undefined ? {} : { service_id }),
				}),
		),
	],
	["job-start", action(jobId, startJob)],
	["job-complete", action(jobId, markJobComplete)],
	["job-cancel", action(jobId, cancelJob)],
	["job-event", action(jobId.extend({ kind: text }), addJobEvent)],
	["job-next-phase", action(jobId.extend({ at: instant }), setNextPhaseDate)],
	[
		"estimate-sent",
		action(
			z.strictObject({ lead_id: text, channel: text }),
			recordEstimateSent,
		),
	],
	[
		"quote-sent",
		action(
			z.strictObject({ product_request_id: text, channel: text }),
			recordProductQuoteSent,
		),
	],
	[
		"hold-end",
		action(
			z.strictObject({ product_request_id: text, expires_at: instant }),
			setHoldEnd,
		),
	],
	["no-show", action(z.strictObject({ appointment_id: text }), markNoShow)],
	[
		"visit-type",
		action(
			z.strictObject({ appointment_id: text, type: text }),
			setAppointmentType,
		),
	],
	[
		"consent",
		action(
			z.strictObject({
				contact_id: text,
				channel,
				purpose: z.enum(["transactional", "service", "marketing"]),
				status: z.enum(["given", "declined"]),
				source: z.enum(["call", "web_form", "paper", "in_person", "message"]),
				wording_version: text,
			}),
			recordConsent,
		),
	],
	["opt-out", action(onChannel, consoleOptOut)],
	["opt-in", action(onChannel, recordOptIn)],
	[
		"timezone",
		action(
			z.strictObject({ contact_id: text, timezone: text }),
			setContactTimezone,
		),
	],
	[
		"complaint-open",
		action(z.strictObject({ contact_id: text }), openComplaint),
	],
	[
		"complaint-close",
		action(z.strictObject({ complaint_id: text }), closeComplaint),
	],
	[
		"contact-event",
		action(
			z.strictObject({
				contact_id: text,
				kind: z.enum(["declined", "invalid_number_or_bounce"]),
			}),
			recordContactEvent,
		),
	],
	[
		"acknowledge",
		action(z.strictObject({ call_id: text }), acknowledgeUrgentCall),
	],
]);
