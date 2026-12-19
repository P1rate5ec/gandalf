import {
	and,
	asc,
	count,
	eq,
	gt,
	gte,
	inArray,
	lt,
	lte,
	sql,
} from "drizzle-orm";
import {
	appointments,
	calls,
	followUpQueue,
	leads,
	ownerAgentApprovals,
	ownerAgentSchedules,
	ownerAlerts,
	ownerRoutineRuns,
	tasks,
	unansweredQuestions,
} from "../../db/schema.js";
import { localDayAfter } from "../../domain/automations/run/local_days.js";
import { zonedAt } from "../../domain/scheduling/zone.js";
import {
	type SendingStalled,
	sendingStalled,
	stalledWords,
} from "../delivery/stalled.js";
import type { ServiceDeps } from "../deps.js";

/*
 * The morning briefing and the evening debrief, built by code from rows: counts and times, and
 * no name, number or caller's word. A model never supplies or changes a figure; what is spoken
 * is `words`. Reads only.
 */

export type BriefingKind = "briefing" | "debrief";

export interface Briefing {
	readonly kind: BriefingKind;
	readonly timezone: string;
	readonly figures: Readonly<Record<string, number>>;
	/** HH:MM, business time, in order. */
	readonly visits_today: readonly string[];
	/** Approved messages unsent past the threshold (count and oldest age only); none: absent. */
	readonly sending_stalled?: SendingStalled;
	readonly words: string;
}

const MAX_TIMES = 8;

const n = (value: number, one: string, many = `${one}s`): string =>
	`${value === 0 ? "no" : value} ${value === 1 ? one : many}`;

export async function buildBriefing(
	deps: ServiceDeps,
	kind: BriefingKind,
): Promise<Briefing> {
	const { db } = deps;
	const now = deps.clock.now();
	const timezone = deps.config.locale.timezone ?? "UTC";
	const day = (offset: number) => {
		const found = localDayAfter(now.getTime(), offset, timezone);
		if (found === undefined)
			throw new Error("the business time zone is not valid");
		return { start: new Date(found.start), end: new Date(found.end) };
	};
	const today = day(0);
	const tomorrow = day(1);
	const from = kind === "briefing" ? day(-1).start : today.start;
	const real = eq(calls.isSeeded, false);
	const one = async (query: Promise<{ n: number }[]>): Promise<number> =>
		(await query)[0]?.n ?? 0;
	const callCount = (extra?: ReturnType<typeof eq>) =>
		one(
			db
				.select({ n: count() })
				.from(calls)
				.where(
					and(
						real,
						gte(calls.startedAt, from),
						lte(calls.startedAt, now),
						extra,
					),
				),
		);
	const openTasks = (urgent: boolean) =>
		one(
			db
				.select({ n: count() })
				.from(tasks)
				.where(
					and(
						inArray(tasks.status, ["open", "in_progress"]),
						urgent ? eq(tasks.kind, "urgent") : sql`${tasks.kind} <> 'urgent'`,
					),
				),
		);
	const booked = (span: { start: Date; end: Date }, after: Date) =>
		db
			.select({ at: appointments.startsAt })
			.from(appointments)
			.where(
				and(
					eq(appointments.status, "booked"),
					gte(appointments.startsAt, after > span.start ? after : span.start),
					lt(appointments.startsAt, span.end),
				),
			)
			.orderBy(asc(appointments.startsAt))
			.limit(50);
	const visitsToday = await booked(
		today,
		kind === "briefing" ? today.start : now,
	);
	const visitsTomorrow = await booked(tomorrow, tomorrow.start);
	const followUps = (state: "queued" | "pending_approval") =>
		one(
			db
				.select({ n: count() })
				.from(followUpQueue)
				.where(
					and(
						eq(followUpQueue.state, state),
						state === "queued" ? lte(followUpQueue.dueAt, now) : undefined,
					),
				),
		);
	const routineRuns = (states: string[], since: Date | undefined) =>
		one(
			db
				.select({ n: count() })
				.from(ownerRoutineRuns)
				.where(
					and(
						inArray(ownerRoutineRuns.state, states),
						since === undefined
							? undefined
							: and(
									gte(ownerRoutineRuns.finishedAt, since),
									lte(ownerRoutineRuns.finishedAt, now),
								),
					),
				),
		);
	const figures = {
		calls: await callCount(),
		simulated_calls: await callCount(eq(calls.isSimulated, true)),
		urgent_calls: await callCount(eq(calls.urgent, true)),
		leads: await one(
			db
				.select({ n: count() })
				.from(leads)
				.where(
					and(
						eq(leads.isSeeded, false),
						gte(leads.createdAt, from),
						lte(leads.createdAt, now),
					),
				),
		),
		urgent_tasks: await openTasks(true),
		open_tasks: await openTasks(false),
		alerts_unacknowledged: await one(
			db
				.select({ n: count() })
				.from(ownerAlerts)
				.where(sql`${ownerAlerts.acknowledgedAt} is null`),
		),
		visits_today: visitsToday.length,
		visits_tomorrow: visitsTomorrow.length,
		follow_ups_due: await followUps("queued"),
		follow_ups_to_approve: await followUps("pending_approval"),
		approvals_waiting: await one(
			db
				.select({ n: count() })
				.from(ownerAgentApprovals)
				.where(
					and(
						eq(ownerAgentApprovals.state, "open"),
						gt(ownerAgentApprovals.expiresAt, now),
					),
				),
		),
		unanswered_questions: await one(
			db
				.select({ n: count() })
				.from(unansweredQuestions)
				.where(eq(unansweredQuestions.state, "open")),
		),
		// Routines (D-156): what ran since `from`, and what waits for the owner now.
		routines_ran: await routineRuns(["done"], from),
		routines_failed: await routineRuns(["failed", "stopped"], from),
		routines_waiting: await routineRuns(["waiting_approval"], undefined),
		reminders_today: await one(
			db
				.select({ n: count() })
				.from(ownerAgentSchedules)
				.where(
					and(
						eq(ownerAgentSchedules.state, "active"),
						gte(ownerAgentSchedules.nextAt, now),
						lt(ownerAgentSchedules.nextAt, today.end),
					),
				),
		),
	};
	const visits_today = visitsToday
		.slice(0, MAX_TIMES)
		.map((row) => clockTime(row.at, timezone));
	const stalled = await sendingStalled(deps);
	const words = wordsOf(kind, figures, visits_today, deps, stalled);
	return {
		kind,
		timezone,
		figures,
		visits_today,
		...(stalled === undefined ? {} : { sending_stalled: stalled }),
		words,
	};
}

function clockTime(at: Date, timezone: string): string {
	const z = zonedAt(at, timezone);
	const two = (v: number) => String(v).padStart(2, "0");
	return `${two(z.hour)}:${two(z.minute)}`;
}

function wordsOf(
	kind: BriefingKind,
	f: Readonly<Record<string, number>>,
	visits: readonly string[],
	deps: ServiceDeps,
	stalled?: SendingStalled,
): string {
	const at = (key: string): number => f[key] ?? 0;
	const since = kind === "briefing" ? "Since yesterday morning" : "Today";
	const out: string[] = [
		kind === "briefing" ? "Good morning." : "Here is the day.",
		`${since}: ${n(at("calls"), "call")}${at("simulated_calls") > 0 ? `, of which ${at("simulated_calls")} simulated` : ""}, and ${n(at("leads"), "new lead")}.`,
	];
	if (at("urgent_calls") > 0)
		out.push(`${n(at("urgent_calls"), "call was", "calls were")} urgent.`);
	if (at("urgent_tasks") > 0 || at("alerts_unacknowledged") > 0)
		out.push(
			`Open now: ${n(at("urgent_tasks"), "urgent task")} and ${n(at("alerts_unacknowledged"), "alert")} nobody has acknowledged.`,
		);
	else out.push("Nothing urgent is open.");
	if (stalled !== undefined) out.push(stalledWords(stalled));
	out.push(
		`${kind === "briefing" ? "Visits today" : "Visits left today"}: ${
			at("visits_today") === 0
				? "none"
				: `${at("visits_today")}, at ${visits.join(", ")}${at("visits_today") > visits.length ? " and later" : ""}`
		}. Tomorrow: ${at("visits_tomorrow") === 0 ? "none" : at("visits_tomorrow")}.`,
	);
	out.push(
		`Follow-ups due: ${at("follow_ups_due")}. Messages waiting for your answer: ${at("follow_ups_to_approve")}. Approvals waiting: ${at("approvals_waiting")}.`,
	);
	if (at("open_tasks") > 0)
		out.push(
			`${n(at("open_tasks"), "other task is", "other tasks are")} open.`,
		);
	if (at("unanswered_questions") > 0)
		out.push(
			`${n(at("unanswered_questions"), "question")} the receptionist could not answer ${at("unanswered_questions") === 1 ? "waits" : "wait"} for you.`,
		);
	const routines = [
		at("routines_ran") > 0 ? `${at("routines_ran")} ran` : "",
		at("routines_failed") > 0 ? `${at("routines_failed")} did not finish` : "",
		at("routines_waiting") > 0
			? `${at("routines_waiting")} ${at("routines_waiting") === 1 ? "waits" : "wait"} for your approval`
			: "",
	].filter((part) => part !== "");
	if (routines.length > 0)
		out.push(
			`Routines: ${routines.join(", ")}. Their answers are in Routines.`,
		);
	if (at("reminders_today") > 0)
		out.push(
			`${n(at("reminders_today"), "reminder or standing task is", "reminders and standing tasks are")} still due today.`,
		);
	if (deps.config.locale.timezone === undefined)
		out.push(
			"The business time zone is not set, so the days are counted in UTC.",
		);
	return out.join(" ");
}

export interface CallLine {
	readonly call_id: string;
	readonly at: Date;
	readonly urgent: boolean;
	readonly simulated: boolean;
	/** What was recorded, in code's words. */
	readonly line: string;
}

/** One line for each recent call: when, and what it left behind. No caller's word. */
export async function callLines(
	deps: ServiceDeps,
	limit = 20,
): Promise<CallLine[]> {
	const rows = await deps.db
		.select({
			id: calls.id,
			at: calls.startedAt,
			ended: calls.endedAt,
			reason: calls.endReason,
			urgent: calls.urgent,
			simulated: calls.isSimulated,
		})
		.from(calls)
		.orderBy(sql`${calls.startedAt} desc`)
		.limit(Math.min(limit, 50));
	if (rows.length === 0) return [];
	const ids = rows.map((row) => row.id);
	const [leadRows, taskRows, visitRows] = [
		await deps.db
			.select({ call: leads.callId, kind: leads.kind })
			.from(leads)
			.where(inArray(leads.callId, ids)),
		await deps.db
			.select({ call: tasks.callId, kind: tasks.kind })
			.from(tasks)
			.where(inArray(tasks.callId, ids)),
		await deps.db
			.select({ call: appointments.createdByCallId })
			.from(appointments)
			.where(inArray(appointments.createdByCallId, ids)),
	];
	const timezone = deps.config.locale.timezone ?? "UTC";
	return rows.map((row) => {
		const left = [
			...(row.urgent ? ["urgent"] : []),
			...leadRows
				.filter((l) => l.call === row.id)
				.map((l) => `${l.kind.replaceAll("_", " ")} lead`),
			...taskRows
				.filter((t) => t.call === row.id)
				.map((t) => `${t.kind.replaceAll("_", " ")} task`),
			...visitRows.filter((v) => v.call === row.id).map(() => "visit booked"),
		];
		const minutes =
			row.ended === null
				? "not ended"
				: `${Math.max(1, Math.round((row.ended.getTime() - row.at.getTime()) / 60_000))} min`;
		const when = zonedAt(row.at, timezone);
		return {
			call_id: row.id,
			at: row.at,
			urgent: row.urgent,
			simulated: row.simulated,
			line:
				`${when.toPlainDate().toString()} ${clockTime(row.at, timezone)} ${timezone === "UTC" ? "UTC" : ""}`.trim() +
				`, ${minutes}${row.simulated ? ", simulated" : ""}: ${left.length === 0 ? "nothing recorded" : [...new Set(left)].join(", ")}${row.reason === null ? "" : ` (${row.reason.replaceAll("_", " ")})`}.`,
		};
	});
}
