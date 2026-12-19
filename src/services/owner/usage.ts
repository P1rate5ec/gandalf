import { and, eq, gte, lt, notInArray, sql } from "drizzle-orm";
import { calls, outboundMessages } from "../../db/schema.js";
import { ownerAgentTasks } from "../../db/schema_owner_agent.js";
import { periodBuckets } from "../../domain/reports/index.js";
import {
	WEB_CHAT_PROVIDER,
	WEB_FORM_PROVIDERS,
} from "../../domain/shared/web_forms.js";
import {
	checkedCount,
	readSpendCapLimits,
	SPEND_CAP_LIMIT_KEYS,
	type SpendCapLimitKey,
} from "../../domain/spend_caps/index.js";
import type { ServiceDeps } from "../deps.js";
import { SPEND_CAP_WINDOW_MS } from "../spend_caps.js";

/*
 * Lane settler (D-184): what Gandalf used this month and how close the call caps are, for the
 * phone's More > Usage and the low-headroom warning on Today. Counted by SQL over the records,
 * never by a model; read only.
 *
 *   month     the calendar month in the business zone (as the reports, D-167), the current one.
 *   calls     inbound phone calls started this month (a website form or chat is not a call);
 *             simulated ones said apart; demo (seeded) rows left out. Website chats counted apart.
 *   messages  outbound messages sent (status sent, by the day sent).
 *   model     the owner's assistant's turns and tokens (owner_agent_tasks, by the day the task
 *             began). The receptionist's tokens are not recorded anywhere and no price is
 *             configured, so both are null: unknown, never zero (FL-381).
 *   caps      the configured call caps (src/services/spend_caps.ts) over the same rolling 24 hours
 *             and the same rows they count: not simulated, not a website form. A cap at or over
 *             USAGE_WARN_PCT of its limit is flagged, and `warning` names every flagged one.
 */

export const USAGE_WARN_PCT = 80;

export interface CapUse {
	readonly key: SpendCapLimitKey;
	readonly label: string;
	readonly used: number;
	readonly limit: number;
	/** Whole percent of the limit, rounded down. */
	readonly pct: number;
	readonly warn: boolean;
}

export interface OwnerUsage {
	readonly month: {
		readonly key: string;
		readonly starts_at: Date;
		readonly ends_at: Date;
	};
	readonly timezone: string;
	readonly calls: {
		readonly handled: number;
		readonly simulated: number;
		readonly web_chats: number;
	};
	readonly messages_sent: number;
	readonly model: {
		readonly assistant: {
			readonly turns: number;
			readonly input_tokens: number;
			readonly output_tokens: number;
		};
		/** Not recorded by the call path (FL-381). */
		readonly receptionist_tokens: null;
		/** No model price is configured (FL-381). */
		readonly spend: null;
	};
	readonly caps: readonly CapUse[];
	readonly warn_at_pct: number;
	readonly warning: string | null;
	readonly as_of: Date;
}

export type UsageProblem = "bad_timezone" | "bad_limits";

const LABELS: Record<SpendCapLimitKey, string> = {
	max_calls_per_day: "Calls with a caller ID",
	max_calls_per_number_per_day: "Calls from the busiest number",
	max_withheld_calls_per_day: "Calls with no caller ID",
	max_web_chats_per_day: "Website chats",
};

/** The order the caps are shown in; the warning names the fullest first. */
const ORDER: readonly SpendCapLimitKey[] = [
	SPEND_CAP_LIMIT_KEYS.per_day,
	SPEND_CAP_LIMIT_KEYS.per_number,
	SPEND_CAP_LIMIT_KEYS.withheld,
	SPEND_CAP_LIMIT_KEYS.web_chat,
];

const count = (value: unknown, which: string) =>
	checkedCount(value ?? 0, which);

/** True when `used` is at least `pct` percent of `limit` (integers only, no rounding). */
export function atLeastPct(used: number, limit: number, pct: number): boolean {
	return used * 100 >= limit * pct;
}

export async function ownerUsage(
	deps: ServiceDeps,
): Promise<
	{ ok: true; usage: OwnerUsage } | { ok: false; problem: UsageProblem }
> {
	const now = deps.clock.now();
	const timezone = deps.config.locale.timezone ?? "UTC";
	const month = periodBuckets("month", 1, now, timezone)?.[0];
	if (month === undefined) return { ok: false, problem: "bad_timezone" };
	let limits: ReturnType<typeof readSpendCapLimits>;
	try {
		limits = readSpendCapLimits(deps.config?.limits);
	} catch {
		return { ok: false, problem: "bad_limits" };
	}
	const inMonth = (column: typeof calls.startedAt) =>
		and(gte(column, month.starts_at), lt(column, now));
	const isChat = sql`${calls.provider} = ${WEB_CHAT_PROVIDER}`;

	const [monthCalls] = await deps.db
		.select({
			handled: sql<number>`count(*) filter (where not ${calls.isSimulated} and not (${isChat}))::int`,
			simulated: sql<number>`count(*) filter (where ${calls.isSimulated} and not (${isChat}))::int`,
			web_chats: sql<number>`count(*) filter (where not ${calls.isSimulated} and ${isChat})::int`,
		})
		.from(calls)
		.where(
			and(
				inMonth(calls.startedAt),
				eq(calls.direction, "inbound"),
				eq(calls.isSeeded, false),
				notInArray(calls.provider, [...WEB_FORM_PROVIDERS]),
			),
		);
	const [sent] = await deps.db
		.select({ n: sql<number>`count(*)::int` })
		.from(outboundMessages)
		.where(
			and(
				eq(outboundMessages.status, "sent"),
				gte(outboundMessages.sentAt, month.starts_at),
				lt(outboundMessages.sentAt, now),
			),
		);
	const [assistant] = await deps.db
		.select({
			turns: sql<number>`coalesce(sum(${ownerAgentTasks.turnCount}), 0)::bigint`,
			input: sql<number>`coalesce(sum(${ownerAgentTasks.inputTokens}), 0)::bigint`,
			output: sql<number>`coalesce(sum(${ownerAgentTasks.outputTokens}), 0)::bigint`,
		})
		.from(ownerAgentTasks)
		.where(
			and(
				gte(ownerAgentTasks.createdAt, month.starts_at),
				lt(ownerAgentTasks.createdAt, now),
			),
		);

	// The caps' own window and rows (src/services/spend_caps.ts): not simulated, not a form.
	const since = new Date(now.getTime() - SPEND_CAP_WINDOW_MS);
	const capRows = and(
		sql`${calls.startedAt} > ${since.toISOString()}::timestamptz`,
		eq(calls.isSimulated, false),
		notInArray(calls.provider, [...WEB_FORM_PROVIDERS]),
	);
	const [window] = await deps.db
		.select({
			identified: sql<number>`count(*) filter (where ${calls.fromE164} is not null)::int`,
			withheld: sql<number>`count(*) filter (where ${calls.fromE164} is null and not (${isChat}))::int`,
			web_chat: sql<number>`count(*) filter (where ${calls.fromE164} is null and ${isChat})::int`,
		})
		.from(calls)
		.where(capRows);
	const [busiest] = await deps.db
		.select({ n: sql<number>`count(*)::int` })
		.from(calls)
		.where(and(capRows, sql`${calls.fromE164} is not null`))
		.groupBy(calls.fromE164)
		.orderBy(sql`count(*) desc`)
		.limit(1);

	const used: Record<SpendCapLimitKey, number> = {
		max_calls_per_day: count(window?.identified, "identified"),
		max_calls_per_number_per_day: count(busiest?.n, "per-number"),
		max_withheld_calls_per_day: count(window?.withheld, "withheld"),
		max_web_chats_per_day: count(window?.web_chat, "web chat"),
	};
	const limitOf: Record<SpendCapLimitKey, number> = {
		max_calls_per_day: limits.per_day,
		max_calls_per_number_per_day: limits.per_number,
		max_withheld_calls_per_day: limits.withheld,
		max_web_chats_per_day: limits.web_chat,
	};
	const caps: CapUse[] = ORDER.map((key) => ({
		key,
		label: LABELS[key],
		used: used[key],
		limit: limitOf[key],
		pct: Math.floor((used[key] * 100) / limitOf[key]),
		warn: atLeastPct(used[key], limitOf[key], USAGE_WARN_PCT),
	}));
	const flagged = caps
		.filter((c) => c.warn)
		.sort(
			(a, b) => b.pct - a.pct || ORDER.indexOf(a.key) - ORDER.indexOf(b.key),
		);
	const warning =
		flagged.length === 0
			? null
			: `${flagged
					.map(
						(c) =>
							`${c.label}: ${c.used} of ${c.limit} in the last 24 hours (${c.pct}%).`,
					)
					.join(
						" ",
					)} A call over a limit is answered by fixed lines that take a message for a callback, without the assistant.`;

	return {
		ok: true,
		usage: {
			month: {
				key: month.key.slice(0, 7),
				starts_at: month.starts_at,
				ends_at: month.ends_at,
			},
			timezone,
			calls: {
				handled: count(monthCalls?.handled, "calls"),
				simulated: count(monthCalls?.simulated, "simulated calls"),
				web_chats: count(monthCalls?.web_chats, "web chats"),
			},
			messages_sent: count(sent?.n, "messages"),
			model: {
				assistant: {
					turns: count(assistant?.turns, "turns"),
					input_tokens: count(assistant?.input, "input tokens"),
					output_tokens: count(assistant?.output, "output tokens"),
				},
				receptionist_tokens: null,
				spend: null,
			},
			caps,
			warn_at_pct: USAGE_WARN_PCT,
			warning,
			as_of: now,
		},
	};
}
