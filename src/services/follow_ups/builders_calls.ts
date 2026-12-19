import {
	and,
	eq,
	gt,
	gte,
	inArray,
	isNotNull,
	isNull,
	lt,
	ne,
} from "drizzle-orm";
import {
	calls,
	callTurns,
	contacts,
	followUpQueue,
	inboundMessages,
	jobEvents,
	jobs,
	leads,
	tasks,
} from "../../db/schema.js";
import { wordsForInstant } from "../../domain/automations/run/local_days.js";
import type { LinkKind } from "../website/booking_links.js";
import { type FollowUpContext, templateFor } from "./context.js";
import {
	type Builder,
	DAY_MS,
	draft,
	firstReason,
	MAX_SOURCES,
	MINUTE_MS,
	type Recipient,
	recipientsOf,
	staleMs,
	strangerRecipient,
} from "./drafts.js";

/*
 * Candidates that begin with something someone just did: a missed call (1, 26), a written
 * message (16), an urgent call (10) and a job event (18).
 */

/** The site's own link for this record when the site has an address, else the owner's setting. */
function bookingLink(
	ctx: FollowUpContext,
	kind: LinkKind,
	source_id: string,
	from: Date,
): string | undefined {
	return (
		ctx.deps.booking_links?.linkFor(kind, source_id, from) ??
		ctx.settings.booking_link
	);
}

const UNANSWERED = [
	"caller_hangup",
	"provider_failure",
	"internal_failure",
] as const;

/** 1 and 26: a call that ended with no lead and no task, from a number that can be texted. */
export const missedCall: Builder = {
	needs: ["missed_call_wait_minutes"],
	async drafts(ctx, source_id) {
		const { db } = ctx.deps;
		const wait = (ctx.settings.missed_call_wait_minutes ?? 0) * MINUTE_MS;
		const rows = await db
			.select()
			.from(calls)
			.where(
				and(
					eq(calls.direction, "inbound"),
					isNotNull(calls.fromE164),
					isNotNull(calls.endedAt),
					// D-188: a call screened as spam is never texted back.
					isNull(calls.spamReason),
					source_id === undefined
						? gte(calls.endedAt, new Date(ctx.now_ms - wait - DAY_MS))
						: eq(calls.id, source_id),
				),
			)
			.orderBy(calls.endedAt)
			.limit(MAX_SOURCES);
		const ids = rows.map((row) => row.id);
		const handled = new Set<string | null>();
		if (ids.length > 0) {
			const withLead = await db
				.select({ id: leads.callId })
				.from(leads)
				.where(inArray(leads.callId, ids));
			const withTask = await db
				.select({ id: tasks.callId, kind: tasks.kind, title: tasks.title })
				.from(tasks)
				.where(inArray(tasks.callId, ids));
			const spoke = new Set(
				(
					await db
						.select({ id: callTurns.callId })
						.from(callTurns)
						.where(
							and(
								inArray(callTurns.callId, ids),
								eq(callTurns.role, "caller"),
								eq(callTurns.kind, "speech"),
							),
						)
				).map((row) => row.id),
			);
			for (const row of withLead) handled.add(row.id);
			/*
			 * D-165: a call that never heard the caller speak (they hung up first, or the line
			 * missed it) is texted even though code made it a "recovered call" callback task from
			 * nothing; any other task, or a call where the caller spoke, counts as handled.
			 */
			for (const row of withTask)
				if (spoke.has(row.id ?? "") || !isRecoveredCallback(row))
					handled.add(row.id);
		}
		// D-165: the owner approves each text-back himself unless he chose "automatic".
		const eachSend = ctx.settings.missed_call_text_back_sending !== "automatic";
		const approvedTemplate = templateFor(ctx, "missed_call", "sms");
		const people = await recipientsOf(
			ctx,
			rows.map((row) => row.contactId),
		);
		const byNumber = await contactsByNumber(
			ctx,
			rows.map((row) => row.fromE164),
		);
		return rows.flatMap((row) => {
			if (row.fromE164 === null || row.endedAt === null) return [];
			const known =
				(row.contactId === null ? undefined : people.get(row.contactId)) ??
				byNumber.get(row.fromE164);
			/* The text goes to the number that called, whoever the call was filed under. */
			const recipient: Recipient =
				known === undefined
					? strangerRecipient("call", row.id, row.fromE164)
					: { ...known, phone: row.fromE164 };
			const ended = row.endedAt.getTime();
			const unanswered = UNANSWERED.some((r) => r === row.endReason);
			return [
				draft({
					trigger: "missed_call",
					source_id: row.id,
					entity: "call",
					subject_id: row.id,
					occurrence: "missed_call",
					recipient,
					started_at: ended,
					due_at: ended + wait,
					latest_at: ended + wait + DAY_MS,
					facts: {
						booking_link: bookingLink(ctx, "call", row.id, row.endedAt),
					},
					excluded: firstReason(
						[row.urgent, "urgent_call"],
						[!unanswered, "call_was_answered"],
						[handled.has(row.id), "call_has_a_lead_or_task"],
					),
					approval: eachSend
						? { version_id: approvedTemplate?.id ?? "no_template" }
						: null,
				}),
			];
		});
	},
};

/** The callback task code makes for a recovered call (spool_import.ts), not a person's work. */
const isRecoveredCallback = (task: { kind: string; title: string }): boolean =>
	task.kind === "callback" &&
	(task.title === "Callback (recovered call)" ||
		task.title === "Callback (recovered from outage)");

/** The one contact whose own line the number is; a shared number names nobody. */
async function contactsByNumber(
	ctx: FollowUpContext,
	numbers: readonly (string | null)[],
): Promise<Map<string, Recipient>> {
	const wanted = [...new Set(numbers.filter((n) => n !== null))];
	if (wanted.length === 0) return new Map();
	const rows = await ctx.deps.db
		.select({ id: contacts.id, phoneE164: contacts.phoneE164 })
		.from(contacts)
		.where(
			and(inArray(contacts.phoneE164, wanted), isNull(contacts.deletedAt)),
		);
	const single = rows.filter(
		(row) => rows.filter((o) => o.phoneE164 === row.phoneE164).length === 1,
	);
	const people = await recipientsOf(
		ctx,
		single.map((row) => row.id),
	);
	const out = new Map<string, Recipient>();
	for (const row of single) {
		const person = people.get(row.id);
		if (person !== undefined && row.phoneE164 !== null)
			out.set(row.phoneE164, person);
	}
	return out;
}

/** How long an earlier message keeps a conversation open (16). */
const CONVERSATION_MS = 14 * DAY_MS;

/** 16's written half: one first reply to a message that opens a conversation. */
export const firstReplyWritten: Builder = {
	needs: ["first_reply_window_minutes"],
	async drafts(ctx, source_id) {
		const { db } = ctx.deps;
		const rows = await db
			.select()
			.from(inboundMessages)
			.where(
				and(
					isNotNull(inboundMessages.fromNormal),
					source_id === undefined
						? gte(inboundMessages.receivedAt, new Date(ctx.now_ms - DAY_MS))
						: eq(inboundMessages.id, source_id),
				),
			)
			.orderBy(inboundMessages.receivedAt)
			.limit(MAX_SOURCES);
		const people = await recipientsOf(
			ctx,
			rows.map((row) => row.contactId),
		);
		const out = [];
		for (const row of rows) {
			if (row.fromNormal === null) continue;
			const at = row.receivedAt.getTime();
			const earlier = await db
				.select({ id: inboundMessages.id })
				.from(inboundMessages)
				.where(
					and(
						eq(inboundMessages.fromNormal, row.fromNormal),
						ne(inboundMessages.id, row.id),
						gt(inboundMessages.receivedAt, new Date(at - CONVERSATION_MS)),
						lt(inboundMessages.receivedAt, row.receivedAt),
					),
				)
				.limit(1);
			const known =
				row.contactId === null ? undefined : people.get(row.contactId);
			const own =
				row.channel === "sms"
					? { phone: row.fromNormal, email: null }
					: { phone: null, email: row.fromNormal };
			out.push(
				draft({
					trigger: "first_reply_written",
					source_id: row.id,
					entity: "inbound inquiry",
					subject_id: row.id,
					occurrence: "first_reply",
					/* The reply goes back on the same channel to the same address. */
					recipient: {
						...(known ?? strangerRecipient("inbound", row.id, row.fromNormal)),
						...own,
					},
					started_at: at,
					due_at: at,
					latest_at: at + DAY_MS,
					facts: {
						booking_link: bookingLink(ctx, "inquiry", row.id, row.receivedAt),
					},
					excluded: firstReason(
						[
							row.classification === "stop" || row.classification === "help",
							"not_an_inquiry",
						],
						[earlier.length > 0, "conversation_open"],
					),
				}),
			);
		}
		return out;
	},
};

/** The registry's cap (one alert and two retries); the engine enforces it again. */
const MAX_ALERTS = 3;

/** 10's alert: to the owner's own numbers, again at the interval until he acknowledges. */
export const ownerAlert: Builder = {
	needs: ["owner_alert_addresses"],
	async drafts(ctx, source_id) {
		const { db } = ctx.deps;
		const numbers = ctx.settings.owner_alert_addresses ?? [];
		const interval = ctx.settings.owner_alert_interval_minutes;
		const rows = await db
			.select({ id: calls.id, at: calls.startedAt })
			.from(calls)
			.where(
				and(
					eq(calls.urgent, true),
					source_id === undefined
						? gte(calls.startedAt, new Date(ctx.now_ms - DAY_MS))
						: eq(calls.id, source_id),
				),
			)
			.orderBy(calls.startedAt)
			.limit(MAX_SOURCES);
		const out = [];
		for (const row of rows) {
			const sent = await db
				.select({ at: followUpQueue.sentAt, n: followUpQueue.occurrence })
				.from(followUpQueue)
				.where(
					and(
						eq(followUpQueue.triggerId, "owner_alert"),
						eq(followUpQueue.sourceId, row.id),
					),
				);
			const started = row.at.getTime();
			let due: number | undefined = started;
			for (let n = 1; n <= MAX_ALERTS && due !== undefined; n++) {
				const occurrence = `attempt-${n}`;
				const address = numbers[Math.min(n - 1, numbers.length - 1)];
				if (address === undefined) break;
				out.push(
					draft({
						trigger: "owner_alert",
						source_id: row.id,
						entity: "urgent call",
						subject_id: row.id,
						occurrence,
						recipient: {
							ref: "owner",
							id: null,
							phone: address,
							email: null,
							timezone: null,
							erased_at: null,
						},
						started_at: started,
						due_at: due,
						latest_at: started + DAY_MS,
						facts: { call_time: wordsForInstant(started, ctx.timezone) },
					}),
				);
				/* The next alert counts from the delivery of this one, never from the call. */
				const before: Date | null | undefined = sent.find(
					(s) => s.n === occurrence,
				)?.at;
				due =
					before === null || before === undefined || interval === undefined
						? undefined
						: before.getTime() + interval * MINUTE_MS;
			}
		}
		return out;
	},
};
const EVENT_WORDS: Readonly<Record<string, string>> = {
	arrival: "we are on the way",
	milestone: "a stage of the work is done",
	delay: "there is a delay; we will be in touch about the timing",
};

/** 18: one fixed sentence per event of a kind the owner lets out; the event holds no text. */
export const jobEventSendable: Builder = {
	needs: ["sendable_job_events"],
	async drafts(ctx, source_id) {
		const kinds: readonly string[] = ctx.settings.sendable_job_events ?? [];
		const rows = await ctx.deps.db
			.select({ event: jobEvents, job: jobs })
			.from(jobEvents)
			.innerJoin(jobs, eq(jobs.id, jobEvents.jobId))
			.where(
				source_id === undefined
					? gte(jobEvents.at, new Date(ctx.now_ms - staleMs(ctx)))
					: eq(jobEvents.id, source_id),
			)
			.orderBy(jobEvents.at)
			.limit(MAX_SOURCES);
		const people = await recipientsOf(
			ctx,
			rows.map((row) => row.job.contactId),
		);
		return rows.flatMap(({ event, job }) => {
			const recipient = people.get(job.contactId);
			if (recipient === undefined) return [];
			const at = event.at.getTime();
			return [
				draft({
					trigger: "job_event_sendable",
					source_id: event.id,
					entity: "job event",
					subject_id: event.id,
					occurrence: "job_event",
					recipient,
					started_at: at,
					due_at: at,
					/* An arrival or a delay is worth a day, no more. */
					latest_at: at + DAY_MS,
					facts: { job_update: EVENT_WORDS[event.kind] },
					excluded: firstReason(
						[!kinds.includes(event.kind), "event_kind_not_allowed"],
						[
							job.status !== "scheduled" && job.status !== "in_progress",
							"job_closed",
						],
					),
				}),
			];
		});
	},
};
