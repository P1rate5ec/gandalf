import { type SQL, sql } from "drizzle-orm";
import {
	LEAD_EMAIL_SOURCES,
	type LeadEmailSource,
} from "../../domain/lead_email/index.js";
import {
	type Bucket,
	DEFAULT_BUCKETS,
	median,
	percent,
	periodBuckets,
	type ReportPeriod,
} from "../../domain/reports/index.js";
import type { ServiceDeps } from "../deps.js";

/*
 * The owner's reports (D-167), counted by SQL over the records, never by a model: per week or month
 * in the business zone, oldest first, the current one partial.
 *   calls      inbound phone calls (a website form's row is not a call) answered (ended by either side, transferred or at the length limit) and
 *              missed (voicemail, or a failure on the line or here); simulated ones are counted too
 *              and said apart. A call still under way is in neither.
 *   leads      new leads by where they came from (email: imported from Gmail; website: a web
 *              inquiry; phone: a call; other), and how many of them got an estimate sent and a job.
 *              `sources` (D-187) breaks the email ones down by the marketplace or website form
 *              whose notification they came in. A lead of a call screened as spam (D-188) is not
 *              counted.
 *   estimates  sent, and accepted, in the period.
 *   money      invoiced (issued, not void, by issue day) and paid (payments by the day received,
 *              reversals taken off), each per currency in integer minor units; overdue is as of now.
 *   response   for leads that did not come by phone (a call is answered as it rings): minutes from
 *              the lead to the first message sent to that person; the median, and how many still
 *              have none.
 * Demo (seeded) records are left out. Money is only ever summed here in minor units; it is shown
 * through src/domain/pricing.
 */

export interface MoneySum {
	readonly currency: string;
	readonly minor: number;
}

export interface ReportRow {
	readonly key: string;
	readonly starts_at: Date;
	readonly ends_at: Date;
	readonly partial: boolean;
	readonly calls: {
		readonly answered: number;
		readonly missed: number;
		readonly simulated: number;
	};
	readonly leads: {
		readonly total: number;
		readonly phone: number;
		readonly website: number;
		readonly email: number;
		readonly other: number;
		/** D-187: leads from lead-notification emails, by marketplace or website form; none at 0. */
		readonly sources: readonly {
			readonly source: LeadEmailSource;
			readonly count: number;
		}[];
		readonly estimate_sent: number;
		readonly became_job: number;
		/** Whole percents of `total`; null with no leads. */
		readonly to_estimate_pct: number | null;
		readonly to_job_pct: number | null;
	};
	readonly estimates: { readonly sent: number; readonly accepted: number };
	readonly money: {
		readonly invoiced: readonly MoneySum[];
		readonly paid: readonly MoneySum[];
	};
	readonly response: {
		readonly median_minutes: number | null;
		readonly answered: number;
		readonly waiting: number;
	};
}

export interface OwnerReport {
	readonly period: ReportPeriod;
	readonly timezone: string;
	readonly rows: readonly ReportRow[];
	readonly overdue: {
		readonly count: number;
		readonly sums: readonly MoneySum[];
	};
	readonly as_of: Date;
}

const ANSWERED = sql.raw(
	"('caller_hangup', 'assistant_hangup', 'transferred', 'limit_reached')",
);
const MISSED = sql.raw("('voicemail', 'provider_failure', 'internal_failure')");

const num = (value: unknown): number => {
	const n = typeof value === "string" ? Number(value) : Number(value ?? 0);
	if (!Number.isSafeInteger(n))
		throw new Error("reports: a count or sum is not a safe integer");
	return n;
};

function bucketsSql(buckets: readonly Bucket[]): SQL {
	const values = sql.join(
		buckets.map(
			(b, i) =>
				sql`(${i}::int, ${b.starts_at.toISOString()}::timestamptz, ${b.ends_at.toISOString()}::timestamptz)`,
		),
		sql`, `,
	);
	return sql`(values ${values}) as b(i, s, e)`;
}

type Rows = Record<string, unknown>[];

/** A lead of a call screened as spam (D-188) is left out; an urgent call is never spam. */
const NOT_SPAM = sql.raw(
	"not exists (select 1 from calls sc where sc.id = l.call_id and sc.spam_reason is not null and not sc.urgent)",
);

async function rows(deps: ServiceDeps, query: SQL): Promise<Rows> {
	const result = await deps.db.execute(query);
	return result.rows as Rows;
}

function byBucket(found: Rows): Map<number, Record<string, unknown>> {
	return new Map(found.map((r) => [num(r.i), r]));
}

function sums(found: Rows, i: number): MoneySum[] {
	return found
		.filter((r) => num(r.i) === i && typeof r.currency === "string")
		.map((r) => ({ currency: String(r.currency), minor: num(r.minor) }))
		.filter((m) => m.minor !== 0)
		.sort((a, b) => a.currency.localeCompare(b.currency));
}

/** Counts in the given buckets; `now` caps the current one. */
export async function reportFor(
	deps: ServiceDeps,
	period: ReportPeriod,
	buckets: readonly Bucket[],
): Promise<OwnerReport> {
	const now = deps.clock.now();
	const timezone = deps.config.locale.timezone ?? "UTC";
	const b = bucketsSql(buckets);
	const calls = byBucket(
		await rows(
			deps,
			sql`select b.i,
				count(c.id) filter (where c.end_reason in ${ANSWERED}) as answered,
				count(c.id) filter (where c.end_reason in ${MISSED}) as missed,
				count(c.id) filter (where c.is_simulated and c.end_reason is not null) as simulated
			from ${b} left join calls c
				on c.started_at >= b.s and c.started_at < b.e
				and c.direction = 'inbound' and not c.is_seeded
				and c.provider not like 'web\_%'
				and not exists (select 1 from web_inquiries w where w.call_id = c.id)
			group by b.i`,
		),
	);
	const leadRows = byBucket(
		await rows(
			deps,
			sql`select b.i,
				count(x.id) as total,
				count(x.id) filter (where x.src = 'phone') as phone,
				count(x.id) filter (where x.src = 'website') as website,
				count(x.id) filter (where x.src = 'email') as email,
				count(x.id) filter (where x.src = 'other') as other,
				count(x.id) filter (where x.est) as estimate_sent,
				count(x.id) filter (where x.job) as became_job
			from ${b} left join lateral (
				select l.id,
					case
						when exists (select 1 from audit_events a where a.action = 'connection_lead_imported' and a.entity_type = 'lead' and a.entity_id = l.id::text) then 'email'
						when exists (select 1 from web_inquiries w where w.lead_id = l.id) then 'website'
						when l.call_id is not null then 'phone'
						else 'other'
					end as src,
					exists (select 1 from estimates e where e.lead_id = l.id and e.sent_at is not null and not e.is_seeded) as est,
					exists (select 1 from jobs j where j.lead_id = l.id and j.status <> 'cancelled') as job
				from leads l
				where l.created_at >= b.s and l.created_at < b.e and not l.is_seeded
					and ${NOT_SPAM}
			) x on true
			group by b.i`,
		),
	);
	const sourceRows = await rows(
		deps,
		sql`select b.i, l.source, count(*) as n
			from ${b} join leads l
				on l.created_at >= b.s and l.created_at < b.e and not l.is_seeded
				and l.source in (${sql.join(
					LEAD_EMAIL_SOURCES.map((s) => sql`${s}`),
					sql`, `,
				)})
				and ${NOT_SPAM}
			group by b.i, l.source`,
	);
	const estimateRows = byBucket(
		await rows(
			deps,
			sql`select b.i,
				(select count(*) from estimates e where e.sent_at >= b.s and e.sent_at < b.e and not e.is_seeded) as sent,
				(select count(*) from estimates e where e.state = 'accepted' and e.closed_at >= b.s and e.closed_at < b.e and not e.is_seeded) as accepted
			from ${b}`,
		),
	);
	const invoiced = await rows(
		deps,
		sql`select b.i, v.currency, sum(v.total_minor) as minor
			from ${b} join invoices v
				on v.issued_at >= b.s and v.issued_at < b.e and v.state <> 'void' and not v.is_seeded
			group by b.i, v.currency`,
	);
	const paid = await rows(
		deps,
		sql`select b.i, p.currency,
				sum(case when p.reverses_id is null then p.amount_minor else -p.amount_minor end) as minor
			from ${b} join payments p
				on p.received_at >= b.s and p.received_at < b.e and not p.is_seeded
			group by b.i, p.currency`,
	);
	const response = await rows(
		deps,
		sql`select b.i,
				(select extract(epoch from (min(m.sent_at) - l.created_at)) / 60
					from outbound_messages m
					where m.contact_id = l.contact_id and m.status = 'sent' and m.sent_at >= l.created_at) as minutes
			from ${b} join leads l
				on l.created_at >= b.s and l.created_at < b.e and not l.is_seeded
				and l.contact_id is not null and ${NOT_SPAM}
				and (l.call_id is null or exists (select 1 from web_inquiries w where w.lead_id = l.id))`,
	);
	const overdueRows = await rows(
		deps,
		sql`select v.currency, count(*) as n, sum(v.total_minor - v.paid_minor) as minor
			from invoices v
			where v.state in ('issued', 'part_paid') and v.due_at < ${now.toISOString()}::timestamptz and not v.is_seeded
			group by v.currency`,
	);
	const out: ReportRow[] = buckets.map((bucket, i) => {
		const c = calls.get(i) ?? {};
		const l = leadRows.get(i) ?? {};
		const e = estimateRows.get(i) ?? {};
		const minutes = response
			.filter((r) => num(r.i) === i)
			.map((r) => (r.minutes === null ? null : Number(r.minutes)));
		const total = num(l.total);
		const estimate_sent = num(l.estimate_sent);
		const became_job = num(l.became_job);
		const answeredMinutes = minutes.filter(
			(m): m is number => m !== null && Number.isFinite(m),
		);
		const mid = median(answeredMinutes);
		return {
			key: bucket.key,
			starts_at: bucket.starts_at,
			ends_at: bucket.ends_at,
			partial: bucket.partial,
			calls: {
				answered: num(c.answered),
				missed: num(c.missed),
				simulated: num(c.simulated),
			},
			leads: {
				total,
				phone: num(l.phone),
				website: num(l.website),
				email: num(l.email),
				other: num(l.other),
				sources: LEAD_EMAIL_SOURCES.flatMap((source) => {
					const count = num(
						sourceRows.find((r) => num(r.i) === i && r.source === source)?.n,
					);
					return count > 0 ? [{ source, count }] : [];
				}),
				estimate_sent,
				became_job,
				to_estimate_pct: percent(estimate_sent, total),
				to_job_pct: percent(became_job, total),
			},
			estimates: { sent: num(e.sent), accepted: num(e.accepted) },
			money: { invoiced: sums(invoiced, i), paid: sums(paid, i) },
			response: {
				median_minutes: mid === null ? null : Math.round(mid),
				answered: answeredMinutes.length,
				waiting: minutes.length - answeredMinutes.length,
			},
		};
	});
	return {
		period,
		timezone,
		rows: out,
		overdue: {
			count: overdueRows.reduce((n, r) => n + num(r.n), 0),
			sums: overdueRows
				.map((r) => ({ currency: String(r.currency), minor: num(r.minor) }))
				.filter((m) => m.minor > 0)
				.sort((a, b) => a.currency.localeCompare(b.currency)),
		},
		as_of: now,
	};
}

export type ReportProblem = "bad_timezone" | "bad_count";

/** The last weeks or months up to now (8 weeks or 6 months unless asked). */
export async function ownerReport(
	deps: ServiceDeps,
	period: ReportPeriod,
	count: number = DEFAULT_BUCKETS[period],
): Promise<
	{ ok: true; report: OwnerReport } | { ok: false; problem: ReportProblem }
> {
	if (!Number.isInteger(count) || count < 1 || count > 26)
		return { ok: false, problem: "bad_count" };
	const buckets = periodBuckets(
		period,
		count,
		deps.clock.now(),
		deps.config.locale.timezone ?? "UTC",
	);
	if (buckets === undefined) return { ok: false, problem: "bad_timezone" };
	return { ok: true, report: await reportFor(deps, period, buckets) };
}
