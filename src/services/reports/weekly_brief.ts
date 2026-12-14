import { and, count, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import {
	weeklyBriefSettings as briefTable,
	connectionDrafts,
	followUpQueue,
	ownerAgentApprovals,
	ownerAlerts,
	tasks,
	unansweredQuestions,
} from "../../db/schema.js";
import { reportMoneyText } from "../../domain/pricing/index.js";
import { HM, nextRunAfter } from "../../domain/recurring/index.js";
import {
	bucketLabel,
	minutesWords,
	periodBuckets,
} from "../../domain/reports/index.js";
import { isValidTimezone } from "../../domain/scheduling/zone.js";
import { recordAudit } from "../audit.js";
import type { DbOrTx, ServiceDeps } from "../deps.js";
import { lowReviewsWaiting, reviewsSummary } from "../reviews/views.js";
import { type MoneySum, type ReportRow, reportFor } from "./report.js";

/*
 * The weekly brief (D-167): last week's figures from the reports and what waits for the owner now,
 * in words written by code (no model, no name, no customer's words), delivered as a briefing on the
 * owner's event stream, so it shows on his pages and in the app and is pushed when push is on
 * (src/owner/push/signals.ts: "Your brief is ready."). Off until he picks a day and a time; the day
 * and time are business time, stored with their zone, and the next one is computed in UTC
 * (src/domain/recurring/next_run.ts). A brief missed while nothing ran is sent once when something
 * runs again, never once per missed week. One firing per due time across every process
 * (owner_agent_schedule_fires).
 */

export const WEEKDAY_NAMES = [
	"Sunday",
	"Monday",
	"Tuesday",
	"Wednesday",
	"Thursday",
	"Friday",
	"Saturday",
] as const;

export interface WeeklyBriefSettings {
	readonly enabled: boolean;
	readonly weekday: number;
	readonly at: string;
	readonly timezone: string;
	readonly next_run_at: Date | null;
	readonly last_sent_at: Date | null;
}

const DEFAULTS = { weekday: 1, at: "08:00" } as const;

const zoneOf = (deps: ServiceDeps): string =>
	deps.config.locale.timezone ?? "UTC";

export async function weeklyBriefSettings(
	deps: Pick<ServiceDeps, "db" | "config">,
	db: DbOrTx = deps.db,
): Promise<WeeklyBriefSettings> {
	const [row] = await db.select().from(briefTable).where(eq(briefTable.id, 1));
	if (row === undefined)
		return {
			enabled: false,
			...DEFAULTS,
			timezone: deps.config.locale.timezone ?? "UTC",
			next_run_at: null,
			last_sent_at: null,
		};
	return {
		enabled: row.enabled,
		weekday: row.weekday,
		at: row.at,
		timezone: row.timezone,
		next_run_at: row.nextRunAt,
		last_sent_at: row.lastSentAt,
	};
}

export type BriefSettingProblem = "bad_day" | "bad_time" | "bad_timezone";

export const BRIEF_SETTING_WORDS: Readonly<
	Record<BriefSettingProblem, string>
> = {
	bad_day: "Pick a day of the week.",
	bad_time: "Pick a time like 08:00.",
	bad_timezone:
		"The business time zone is not valid, so no time can be set. Fix it in the business settings.",
};

/** The owner's choice: on or off, the day (0 is Sunday) and the time, in business time. */
export async function setWeeklyBrief(
	deps: ServiceDeps,
	input: { enabled: boolean; weekday: number; at: string },
): Promise<
	| { ok: true; settings: WeeklyBriefSettings }
	| { ok: false; problem: BriefSettingProblem }
> {
	if (
		!Number.isInteger(input.weekday) ||
		input.weekday < 0 ||
		input.weekday > 6
	)
		return { ok: false, problem: "bad_day" };
	if (!HM.test(input.at)) return { ok: false, problem: "bad_time" };
	const timezone = zoneOf(deps);
	if (!isValidTimezone(timezone)) return { ok: false, problem: "bad_timezone" };
	const now = deps.clock.now();
	const next = input.enabled
		? nextRunAfter(
				{ kind: "weekly", days: [input.weekday], time: input.at },
				timezone,
				now,
			)
		: null;
	if (next === undefined) return { ok: false, problem: "bad_timezone" };
	const values = {
		enabled: input.enabled,
		weekday: input.weekday,
		at: input.at,
		timezone,
		nextRunAt: next,
		updatedAt: now,
	};
	await deps.db
		.insert(briefTable)
		.values({ id: 1, ...values })
		.onConflictDoUpdate({ target: briefTable.id, set: values });
	await recordAudit(deps.db, {
		actor_type: "owner",
		action: "weekly_brief_set",
		entity_type: "weekly_brief",
		entity_id: "1",
		data: { enabled: input.enabled, weekday: input.weekday, at: input.at },
		at: now,
	});
	return { ok: true, settings: await weeklyBriefSettings(deps) };
}

/** "on Mondays at 08:00", for the read-back. */
export function briefWhenWords(s: { weekday: number; at: string }): string {
	return `${WEEKDAY_NAMES[s.weekday] ?? "?"}s at ${s.at}`;
}

export interface WeeklyBrief {
	readonly week: ReportRow;
	readonly label: string;
	readonly overdue: {
		readonly count: number;
		readonly sums: readonly MoneySum[];
	};
	readonly needs: Readonly<Record<string, number>>;
	readonly words: string;
}

const n = (value: number, one: string, many = `${one}s`): string =>
	`${value === 0 ? "no" : value} ${value === 1 ? one : many}`;

const moneyList = (list: readonly MoneySum[]): string =>
	list.length === 0
		? "nothing"
		: list.map((m) => reportMoneyText(m.minor, m.currency)).join(" and ");

async function one(query: Promise<{ n: number }[]>): Promise<number> {
	return Number((await query)[0]?.n ?? 0);
}

/** What waits for the owner now, by kind; counts only. */
export async function ownerNeeds(
	deps: ServiceDeps,
): Promise<Record<string, number>> {
	const { db } = deps;
	const now = deps.clock.now();
	const reviews = await reviewsSummary(deps);
	return {
		approvals: await one(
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
		messages_to_approve: await one(
			db
				.select({ n: count() })
				.from(followUpQueue)
				.where(eq(followUpQueue.state, "pending_approval")),
		),
		connection_drafts: await one(
			db
				.select({ n: count() })
				.from(connectionDrafts)
				.where(
					and(
						eq(connectionDrafts.state, "waiting"),
						isNull(connectionDrafts.decidedAt),
						gt(connectionDrafts.expiresAt, now),
					),
				),
		),
		review_replies: reviews.replies_waiting,
		low_reviews: (await lowReviewsWaiting(deps)).length,
		urgent_tasks: await one(
			db
				.select({ n: count() })
				.from(tasks)
				.where(
					and(
						inArray(tasks.status, ["open", "in_progress"]),
						eq(tasks.kind, "urgent"),
					),
				),
		),
		open_tasks: await one(
			db
				.select({ n: count() })
				.from(tasks)
				.where(
					and(
						inArray(tasks.status, ["open", "in_progress"]),
						sql`${tasks.kind} <> 'urgent'`,
					),
				),
		),
		alerts: await one(
			db
				.select({ n: count() })
				.from(ownerAlerts)
				.where(isNull(ownerAlerts.acknowledgedAt)),
		),
		unanswered_questions: await one(
			db
				.select({ n: count() })
				.from(unansweredQuestions)
				.where(eq(unansweredQuestions.state, "open")),
		),
	};
}

/** Last full week (Monday to Sunday, business time) and what waits now. Reads only. */
export async function buildWeeklyBrief(
	deps: ServiceDeps,
): Promise<WeeklyBrief> {
	const timezone = zoneOf(deps);
	const buckets = periodBuckets("week", 2, deps.clock.now(), timezone);
	const last = buckets?.[0];
	if (buckets === undefined || last === undefined)
		throw new Error("the business time zone is not valid");
	const report = await reportFor(deps, "week", [last]);
	const week = report.rows[0];
	if (week === undefined) throw new Error("reports: no row for last week");
	const needs = await ownerNeeds(deps);
	const label = bucketLabel("week", week.key);
	const c = week.calls;
	const l = week.leads;
	const out: string[] = [
		`Your week: ${label.replace(/^Week of /, "the week of ")}.`,
		`Calls: ${c.answered} answered, ${c.missed} missed${c.simulated > 0 ? ` (${c.simulated} simulated)` : ""}.`,
		l.total === 0
			? "No new leads."
			: `${n(l.total, "new lead")}: ${l.phone} by phone, ${l.website} from the website, ${l.email} by email, ${l.other} other. ${l.estimate_sent} got an estimate and ${l.became_job} became a job.`,
		`Estimates: ${week.estimates.sent} sent, ${week.estimates.accepted} accepted.`,
		`Invoiced ${moneyList(week.money.invoiced)}; paid ${moneyList(week.money.paid)}.`,
	];
	if (week.response.median_minutes !== null)
		out.push(
			`You answered new leads in ${minutesWords(week.response.median_minutes)} (the middle one)${week.response.waiting > 0 ? `; ${n(week.response.waiting, "lead has", "leads have")} no answer yet` : ""}.`,
		);
	else if (week.response.waiting > 0)
		out.push(
			`${n(week.response.waiting, "lead from the website or email has", "leads from the website or email have")} no answer yet.`,
		);
	if (report.overdue.count > 0)
		out.push(
			`Overdue now: ${n(report.overdue.count, "invoice")}, ${moneyList(report.overdue.sums)}.`,
		);
	const waiting = [
		needs.approvals ?? 0,
		needs.messages_to_approve ?? 0,
		needs.connection_drafts ?? 0,
		needs.review_replies ?? 0,
	].reduce((a, b) => a + b, 0);
	const parts = [
		waiting > 0 ? `${n(waiting, "thing")} to approve` : "",
		(needs.low_reviews ?? 0) > 0
			? `${n(needs.low_reviews ?? 0, "low review")}`
			: "",
		(needs.urgent_tasks ?? 0) + (needs.alerts ?? 0) > 0
			? `${n((needs.urgent_tasks ?? 0) + (needs.alerts ?? 0), "urgent item")}`
			: "",
		(needs.open_tasks ?? 0) > 0
			? `${n(needs.open_tasks ?? 0, "open task")}`
			: "",
		(needs.unanswered_questions ?? 0) > 0
			? `${n(needs.unanswered_questions ?? 0, "question")} callers asked that Gandalf couldn't answer`
			: "",
	].filter((p) => p !== "");
	out.push(
		parts.length === 0
			? "Nothing waits for you."
			: `Waiting for you: ${parts.join(", ")}.`,
	);
	if (deps.config.locale.timezone === undefined)
		out.push("The business time zone is not set, so weeks are counted in UTC.");
	return {
		week,
		label,
		overdue: report.overdue,
		needs,
		words: out.join(" "),
	};
}
