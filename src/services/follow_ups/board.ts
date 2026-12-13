import { and, desc, eq, inArray, isNotNull, like } from "drizzle-orm";
import { businessOpenState } from "../../config/open_hours.js";
import {
	appointments,
	calls,
	followUpOutbox,
	followUpQueue,
	followUpTaskKeys,
	leads,
} from "../../db/schema.js";
import { isSwitchOn } from "../../domain/automations/engine/switches.js";
import { AUTOMATION_FUNCTIONS } from "../../domain/automations/index.js";
import {
	isCampaignTrigger,
	NOT_RUNNABLE,
	offerKindOf,
	type RunnableTrigger,
} from "../../domain/automations/run/runnable.js";
import { shownName } from "../../domain/automations/shown_names.js";
import type { ServiceDeps } from "../deps.js";
import { channelsOf, type FollowUpContext, loadContext } from "./context.js";
import { outboxIdsOf } from "./outbox_ids.js";
import { done, type OwnerResult, refuse } from "./owner_common.js";
import { type PreviewReport, previewFollowUps } from "./preview.js";
import { blockedBy, runFollowUps } from "./run.js";
import { triggersOf } from "./scenario_seed.js";
import { raiseSequenceTasks } from "./sequence_tasks.js";

/*
 * The 30 functions on one page: what each is waiting for, its switch, its last decision and
 * the row or call behind it. A function is shown as simulated only when an outbox row of
 * its own exists, and as answering only when a call stands behind it (2026-11-24 ruling).
 */

export type BoardState = "simulated" | "owner_task" | "inbound" | "waiting";

export interface BoardRow {
	readonly number: number;
	readonly name: string;
	readonly state: BoardState;
	readonly waiting_for: string | null;
	readonly switch_on: boolean;
	readonly last: {
		readonly at: Date | null;
		readonly outcome: string;
		readonly reason: string | null;
		/** The message the decision made, where it made one. */
		readonly outbox_id: string | null;
	} | null;
	readonly outbox_id: string | null;
	readonly call_id: string | null;
	readonly task_id: string | null;
	/** Another function that shares the trigger and whose row carried it. */
	readonly sent_under: number | null;
	readonly can_simulate: boolean;
	readonly note: string | null;
}

/** What has to be on record before a trigger has anything to say. */
const RECORD: Readonly<Record<RunnableTrigger, string>> = {
	owner_alert: "an urgent call",
	first_reply_written: "a message someone wrote",
	missed_call: "a call that ended with no lead and no task",
	job_event_sendable: "an event on an open job",
	reminder_before_visit: "a booked visit inside a reminder's time",
	reminder_other_appointment_types:
		"a booked pickup, delivery or call inside a reminder's time",
	no_show_rebook: "a visit marked missed",
	new_lead_not_reached: "a new lead nobody has reached",
	estimate_day_2_5_10: "an estimate recorded as sent 2, 5 or 10 days ago",
	product_quote_day_2_5_10: "a quote recorded as sent 2, 5 or 10 days ago",
	hold_about_to_lapse: "a hold that is about to end",
	hold_not_gone_ahead: "an approved hold with no end date",
	review_after_completion: "a completed job",
	check_in_after_completion: "a job completed the set number of days ago",
	warranty_check: "a job whose warranty is about to end",
	second_phase_mentioned: "a job with a follow-up date of today",
	yearly_maintenance: "a job whose maintenance is due today",
	referral_after_job: "a completed job",
	announcement_run: "an announcement run the owner approved",
	pre_season: "a season run the owner approved",
	past_customer_inactive: "a reactivation run the owner approved",
	cold_lead_30_60_90: "a cold-lead run the owner approved",
	lapsed_buyer: "a lapsed-buyer run the owner approved",
	job_anniversary: "an anniversary run the owner approved",
	repeat_customer_offer: "a customer with enough completed jobs",
	invoice_due: "an issued invoice at one of the set days from its due day",
};

/** The first fact the trigger lacks before any record is looked at. */
function gapOf(
	ctx: FollowUpContext,
	trigger: RunnableTrigger,
): string | undefined {
	const direct = trigger === "owner_alert" || trigger === "first_reply_written";
	if (ctx.business_name === null) return "business.name";
	if (ctx.timezone === "") return "locale.timezone";
	if (!direct && ctx.settings.quiet_hours === undefined)
		return "setting.quiet_hours";
	const perDay =
		ctx.settings.caps?.[trigger]?.per_trigger_per_day ??
		ctx.settings.per_trigger_per_day;
	if (perDay === undefined && trigger !== "owner_alert")
		return "setting.per_trigger_per_day";
	const blocked = blockedBy(ctx, trigger);
	if (blocked !== undefined) return blocked.facts.join(", ");
	const worded = channelsOf(trigger).some((channel) =>
		ctx.templates.some(
			(t) => t.trigger_id === trigger && t.channel === channel,
		),
	);
	return worded ? undefined : `approved wording for ${trigger}`;
}

/** Why the trigger sends nothing now, in the order the owner would put it right. */
function waitingFor(
	ctx: FollowUpContext,
	preview: PreviewReport,
	trigger: RunnableTrigger,
	on: boolean,
): string {
	const gap = gapOf(ctx, trigger);
	if (gap !== undefined) return gap;
	const entries = preview.entries.filter((e) => e.trigger_id === trigger);
	const told = entries.find(
		(e) => e.reason !== null && e.reason !== "switch_off",
	);
	if (entries.length === 0) return RECORD[trigger];
	if (!on) return "its switch (off)";
	if (told?.reason === "no_active_policy")
		return `an active offer policy (${offerKindOf(trigger) ?? ""})`;
	if (told !== undefined)
		return `${told.reason}${told.detail === null ? "" : ` (${told.detail})`}`;
	return isCampaignTrigger(trigger)
		? "the next run of the engine, or its approval"
		: "the next run of the engine";
}

interface Evidence {
	readonly call_id: string | null;
	readonly missing: string;
}

async function oneCall(
	query: Promise<readonly { id: string | null }[]>,
	missing: string,
): Promise<Evidence> {
	const [row] = await query;
	return { call_id: row?.id ?? null, missing };
}

const RECENT = 200;

/** The latest call that stands behind an inbound function, or the fact it waits for. */
async function inboundEvidence(
	deps: ServiceDeps,
	functionNumber: number,
): Promise<Evidence> {
	const { db, config } = deps;
	const inbound = eq(calls.direction, "inbound");
	if (functionNumber === 30)
		return {
			call_id: null,
			missing: "a record that the carrier forwarded the call (none is kept)",
		};
	if (functionNumber === 6 || functionNumber === 21) {
		if (businessOpenState(config, deps.clock.now()) === "unknown")
			return { call_id: null, missing: "hours.weekly and locale.timezone" };
		const rows =
			functionNumber === 6
				? await db
						.select({ id: calls.id, at: calls.startedAt })
						.from(calls)
						.where(and(inbound, isNotNull(calls.aiDisclosedAt)))
						.orderBy(desc(calls.startedAt))
						.limit(RECENT)
				: await db
						.select({ id: calls.id, at: calls.startedAt })
						.from(appointments)
						.innerJoin(calls, eq(calls.id, appointments.createdByCallId))
						.orderBy(desc(calls.startedAt))
						.limit(RECENT);
		const after = rows.find(
			(row) => businessOpenState(config, row.at) === "closed",
		);
		return {
			call_id: after?.id ?? null,
			missing:
				functionNumber === 6
					? "a call answered outside the business hours"
					: "a visit booked on a call outside the business hours",
		};
	}
	if (functionNumber === 19)
		return oneCall(
			db
				.select({ id: leads.callId })
				.from(leads)
				.where(isNotNull(leads.callId))
				.orderBy(desc(leads.createdAt))
				.limit(1),
			"a lead taken on a call",
		);
	if (functionNumber === 17)
		return oneCall(
			db
				.select({ id: appointments.createdByCallId })
				.from(appointments)
				.where(isNotNull(appointments.createdByCallId))
				.orderBy(desc(appointments.createdAt))
				.limit(1),
			"a visit booked on a call",
		);
	const urgent = functionNumber === 10;
	return oneCall(
		db
			.select({ id: calls.id })
			.from(calls)
			.where(
				urgent
					? and(inbound, eq(calls.urgent, true))
					: and(inbound, isNotNull(calls.aiDisclosedAt)),
			)
			.orderBy(desc(calls.startedAt))
			.limit(1),
		urgent ? "an urgent call" : "an answered call",
	);
}

interface Sent {
	readonly id: string;
	readonly trigger: string;
	readonly number: number | null;
}

/** The latest outbox row of each trigger and function. */
async function sentRows(deps: ServiceDeps): Promise<Sent[]> {
	const rows = await deps.db
		.selectDistinctOn(
			[followUpQueue.functionNumber, followUpOutbox.triggerId],
			{
				id: followUpOutbox.id,
				trigger: followUpOutbox.triggerId,
				number: followUpQueue.functionNumber,
			},
		)
		.from(followUpOutbox)
		.innerJoin(followUpQueue, eq(followUpQueue.id, followUpOutbox.queueId))
		.orderBy(
			followUpQueue.functionNumber,
			followUpOutbox.triggerId,
			desc(followUpOutbox.deliveredAt),
		);
	return rows;
}

/** The last decision of a row that is in the outbox. */
export const IN_OUTBOX = "simulated, not sent";

async function lastOf(
	deps: ServiceDeps,
	preview: PreviewReport,
	functionNumber: number,
	triggers: readonly RunnableTrigger[],
): Promise<BoardRow["last"]> {
	if (triggers.length === 0) return null;
	const [row] = await deps.db
		.select()
		.from(followUpQueue)
		.where(
			and(
				eq(followUpQueue.functionNumber, functionNumber),
				inArray(followUpQueue.triggerId, [...triggers]),
			),
		)
		.orderBy(desc(followUpQueue.updatedAt))
		.limit(1);
	if (row !== undefined) {
		const sent = row.state === "sent";
		return {
			at: row.updatedAt,
			outcome: sent ? IN_OUTBOX : row.state,
			reason: row.closedReason ?? row.lastErrorCode,
			outbox_id: sent
				? ((await outboxIdsOf(deps, [row.id])).get(row.id) ?? null)
				: null,
		};
	}
	const entry = preview.entries.find((e) => triggers.includes(e.trigger_id));
	return entry === undefined
		? null
		: {
				at: null,
				outcome: entry.outcome,
				reason: entry.reason,
				outbox_id: null,
			};
}

export async function functionsBoard(
	base: ServiceDeps,
	options: { readonly now: Date },
): Promise<BoardRow[]> {
	const deps: ServiceDeps = { ...base, clock: { now: () => options.now } };
	const ctx = await loadContext(deps, options.now);
	const preview = await previewFollowUps(deps, options);
	const sent = await sentRows(deps);
	const [cancelled] = await deps.db
		.select({ task: followUpTaskKeys.taskId })
		.from(followUpTaskKeys)
		.where(like(followUpTaskKeys.dedupeKey, "sequence:visit_cancelled:%"))
		.orderBy(desc(followUpTaskKeys.updatedAt))
		.limit(1);
	const out: BoardRow[] = [];
	const inOrder = [...AUTOMATION_FUNCTIONS].sort((a, b) => a.number - b.number);
	for (const fn of inOrder) {
		const { number } = fn;
		const triggers = triggersOf(number);
		const on = isSwitchOn(ctx.switches, fn.switch.key);
		const own = sent.find((row) => row.number === number);
		const shared = sent.find(
			(row) =>
				row.number !== number &&
				(triggers as readonly string[]).includes(row.trigger),
		);
		const answers = fn.triggers.some((t) => Object.hasOwn(NOT_RUNNABLE, t.id));
		const evidence =
			answers && number !== 14
				? await inboundEvidence(deps, number)
				: undefined;
		const common = {
			number,
			name: shownName(fn),
			switch_on: on,
			last: await lastOf(deps, preview, number, triggers),
			outbox_id: own?.id ?? null,
			call_id: evidence?.call_id ?? null,
			task_id: null,
			sent_under: own === undefined ? (shared?.number ?? null) : null,
			can_simulate: triggers.length > 0 || number === 14,
			note: null,
		};
		if (number === 14) {
			out.push({
				...common,
				state: cancelled === undefined ? "waiting" : "owner_task",
				task_id: cancelled?.task ?? null,
				waiting_for:
					cancelled !== undefined
						? null
						: ctx.settings.cancellation_task_wait_minutes === undefined
							? "setting.cancellation_task_wait_minutes"
							: on
								? "a cancelled visit nobody booked again"
								: "its switch (off), and a cancelled visit",
				note: "Sends nothing: the follow-up is a task for the owner.",
			});
			continue;
		}
		if (own !== undefined) {
			out.push({ ...common, state: "simulated", waiting_for: null });
			continue;
		}
		if (evidence !== undefined) {
			const alone = triggers.length === 0;
			const first = triggers[0];
			out.push({
				...common,
				state: evidence.call_id === null ? "waiting" : "inbound",
				waiting_for: evidence.call_id === null ? evidence.missing : null,
				note:
					alone || first === undefined
						? "Answered on the call; the engine sends nothing for it."
						: `Its message waits for ${waitingFor(ctx, preview, first, on)}.`,
			});
			continue;
		}
		const reasons = triggers.map((t) => waitingFor(ctx, preview, t, on));
		out.push({
			...common,
			state: "waiting",
			waiting_for: [...new Set(reasons)].join("; or "),
		});
	}
	return out;
}

/**
 * One pass of the engine for one function, over what is on record, into the local outbox.
 * It bypasses nothing: the switch has to be on, and every rule of the engine holds.
 */
export async function simulateFunction(
	deps: ServiceDeps,
	input: { readonly function_number: number },
): Promise<OwnerResult<{ sent: number; awaiting: number; tasks: number }>> {
	const { function_number } = input;
	const fn = AUTOMATION_FUNCTIONS.find((f) => f.number === function_number);
	if (fn === undefined)
		return refuse("not_found", "There is no function with that number.");
	const triggers = triggersOf(function_number);
	if (triggers.length === 0 && function_number !== 14)
		return refuse(
			"not_allowed",
			"This function is answered on the call. Place a test call to try it.",
		);
	const now = deps.clock.now();
	const ctx = await loadContext(deps, now);
	if (!ctx.switches_readable)
		return refuse("not_allowed", "The switches cannot be read.");
	if (!isSwitchOn(ctx.switches, fn.switch.key))
		return refuse("not_allowed", "Turn its switch on first: it ships off.");
	if (function_number === 14) {
		const tasks = await raiseSequenceTasks(ctx);
		return done({ sent: 0, awaiting: 0, tasks });
	}
	const report = await runFollowUps(deps, { now, only: triggers });
	return done({
		sent: report.totals.sent,
		awaiting: report.totals.awaiting_approval,
		tasks: 0,
	});
}
