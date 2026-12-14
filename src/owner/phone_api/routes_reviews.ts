import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
	CATALOG,
	shownState,
	useIsOn,
} from "../../domain/connections/index.js";
import {
	bucketLabel,
	isReportPeriod,
	minutesWords,
} from "../../domain/reports/index.js";
import { REPLY_PROBLEM_WORDS } from "../../domain/reviews/index.js";
import { connectionRow } from "../../services/connections/records.js";
import {
	type MoneySum,
	ownerReport,
	type ReportRow,
} from "../../services/reports/report.js";
import {
	BRIEF_SETTING_WORDS,
	briefWhenWords,
	buildWeeklyBrief,
	setWeeklyBrief,
	type WeeklyBriefSettings,
	weeklyBriefSettings,
} from "../../services/reports/weekly_brief.js";
import {
	type AddReply,
	changeReply,
	closeReviewAlert,
	writeReplyFor,
} from "../../services/reviews/replies.js";
import {
	type ReviewView,
	reviewsSummary,
	reviewViews,
} from "../../services/reviews/views.js";
import { type PhoneContext, send } from "./app.js";
import { sha } from "./schemas.js";
import { clean, cleanOrNull, isoOrNull, money } from "./shapes.js";

/*
 * The "reviews" section of docs/mobile/api-contract.md (lane reviews, D-167): the owner's Google
 * reviews with the replies that wait for his yes, his reports by week or month, and the weekly
 * brief's day and time. A reply is approved or declined through /approvals (kind `review`, Face ID),
 * like everything else that waits for his yes; these routes only read, write words for him to check
 * and close a low-rating alert. Nothing here posts to Google.
 */

const replyBody = z.strictObject({
	text: z.string().max(5000),
	/** The reply waiting now, as it was shown; null when none was. */
	replacing: z
		.strictObject({ approval_id: z.string().max(80), shown_sha256: sha })
		.nullable(),
});
const briefBody = z.strictObject({
	enabled: z.boolean(),
	weekday: z.int().min(0).max(6),
	at: z.string().max(5),
});
const reportQuery = z.strictObject({
	period: z.string().max(10).optional(),
	count: z
		.string()
		.regex(/^\d{1,2}$/)
		.optional(),
});

const sha256 = (text: string): string =>
	createHash("sha256").update(text, "utf8").digest("hex");

const REVIEW_ID = /^[0-9a-f-]{36}$/;
const APPROVAL_ID = /^review:([0-9a-f-]{36})$/;

function reviewShape(r: ReviewView) {
	const waiting = r.waiting;
	const payload = waiting === null ? null : clean(waiting.comment);
	return {
		id: r.id,
		reviewer: cleanOrNull(r.reviewer),
		rating: r.rating,
		comment: cleanOrNull(r.comment),
		written_at: r.written_at.toISOString(),
		reply:
			r.reply === null
				? null
				: {
						comment: clean(r.reply.comment),
						at: isoOrNull(r.reply.at),
						state: r.reply.state,
					},
		needs_you: r.needs_you,
		waiting:
			waiting === null || payload === null
				? null
				: {
						// The same id, words and hash /approvals lists; answer it there.
						approval_id: `review:${waiting.id}`,
						payload,
						payload_sha256: sha256(payload),
						written_by: waiting.written_by,
						styled: waiting.styled,
						expires_at: waiting.expires_at.toISOString(),
					},
	};
}

const sums = (list: readonly MoneySum[]) =>
	list.map((m) => money(m.minor, m.currency));

function rowShape(period: "week" | "month", r: ReportRow) {
	return {
		key: r.key,
		label: bucketLabel(period, r.key),
		starts_at: r.starts_at.toISOString(),
		ends_at: r.ends_at.toISOString(),
		partial: r.partial,
		calls: r.calls,
		leads: r.leads,
		estimates: r.estimates,
		money: { invoiced: sums(r.money.invoiced), paid: sums(r.money.paid) },
		response: {
			...r.response,
			words:
				r.response.median_minutes === null
					? null
					: minutesWords(r.response.median_minutes),
		},
	};
}

function briefShape(s: WeeklyBriefSettings) {
	return {
		enabled: s.enabled,
		weekday: s.weekday,
		at: s.at,
		timezone: s.timezone,
		when_words: `${s.enabled ? "On" : "Off"}: ${briefWhenWords(s)}, ${s.timezone}`,
		next_at: isoOrNull(s.next_run_at),
		last_sent_at: isoOrNull(s.last_sent_at),
	};
}

const ADD_WORDS: Readonly<Record<string, [number, string, string]>> = {
	not_found: [404, "not_found", "There is no such review."],
	already_waiting: [
		409,
		"already_waiting",
		"A reply already waits for this review. Change it or answer it in Approve.",
	],
	changed: [
		409,
		"changed",
		"The reply changed since you saw it. Look at it again.",
	],
};

export function registerReviews(app: FastifyInstance, ctx: PhoneContext): void {
	const { services } = ctx;

	const added = async (
		reply: Parameters<typeof send>[0],
		done: AddReply | { ok: false; code: "changed" },
		review_id: string,
	) => {
		if (!done.ok) {
			const known = ADD_WORDS[done.code];
			if (known !== undefined) return send(reply, known[0], known[1], known[2]);
			return send(
				reply,
				422,
				"bad_reply",
				REPLY_PROBLEM_WORDS[done.code as keyof typeof REPLY_PROBLEM_WORDS] ??
					"That reply can't be used.",
			);
		}
		const found = (await reviewViews(services)).find((r) => r.id === review_id);
		if (found === undefined)
			return send(reply, 404, "not_found", "There is no such review.");
		return { review: reviewShape(found) };
	};

	app.get("/reviews", async () => {
		const row = await connectionRow(services.db, "google_business");
		const summary = await reviewsSummary(services);
		return {
			connection: {
				state: shownState(row),
				reading: useIsOn(row, "read_reviews"),
				can_reply: useIsOn(row, "reply_reviews"),
				business: cleanOrNull(
					row?.settings.business_location_name ??
						row?.settings.business_location ??
						null,
				),
				connect_command: CATALOG.google_business.command,
			},
			summary: {
				...summary,
				last_read_at: isoOrNull(summary.last_read_at),
			},
			reviews: (await reviewViews(services)).map(reviewShape),
			can_reach_providers: ctx.connections !== undefined,
		};
	});

	app.post<{ Params: { id: string } }>(
		"/reviews/:id/seen",
		async (req, reply) => {
			if (!REVIEW_ID.test(req.params.id))
				return send(reply, 404, "not_found", "There is no such review.");
			const done = await closeReviewAlert(services, req.params.id);
			if (done === "not_found")
				return send(reply, 404, "not_found", "There is no such review.");
			return { seen: true as const, already: done === "already" };
		},
	);

	app.post<{ Params: { id: string } }>(
		"/reviews/:id/write",
		async (req, reply) => {
			if (!REVIEW_ID.test(req.params.id))
				return send(reply, 404, "not_found", "There is no such review.");
			return added(
				reply,
				await writeReplyFor(services, req.params.id),
				req.params.id,
			);
		},
	);

	app.post<{ Params: { id: string } }>(
		"/reviews/:id/reply",
		async (req, reply) => {
			if (!REVIEW_ID.test(req.params.id))
				return send(reply, 404, "not_found", "There is no such review.");
			const body = replyBody.safeParse(req.body);
			if (!body.success)
				return send(
					reply,
					400,
					"bad_request",
					"Send the reply's words and the reply it replaces.",
				);
			let replacing: { id: string; shown_sha256: string } | null = null;
			if (body.data.replacing !== null) {
				const id = APPROVAL_ID.exec(body.data.replacing.approval_id)?.[1];
				if (id === undefined)
					return send(reply, 409, "changed", "Look at the reply again.");
				// The phone's hash is of the shown words; the stored hash is of the same words, as
				// every listed reply is shown unchanged (no card number can be in one).
				replacing = { id, shown_sha256: body.data.replacing.shown_sha256 };
			}
			return added(
				reply,
				await changeReply(services, {
					review_id: req.params.id,
					text: body.data.text,
					replacing,
				}),
				req.params.id,
			);
		},
	);

	app.get("/reports", async (req, reply) => {
		const query = reportQuery.safeParse(req.query);
		const period = query.success ? (query.data.period ?? "week") : undefined;
		if (!query.success || !isReportPeriod(period))
			return send(reply, 400, "bad_request", "Ask for week or month.");
		const count =
			query.data.count === undefined ? undefined : Number(query.data.count);
		const got = await ownerReport(services, period, count);
		if (!got.ok)
			return got.problem === "bad_count"
				? send(reply, 400, "bad_request", "Ask for 1 to 26 periods.")
				: send(
						reply,
						409,
						"bad_timezone",
						"The business time zone is not valid, so weeks can't be counted.",
					);
		const r = got.report;
		return {
			period: r.period,
			timezone: r.timezone,
			rows: r.rows.map((row) => rowShape(period, row)),
			overdue: { count: r.overdue.count, sums: sums(r.overdue.sums) },
			as_of: r.as_of.toISOString(),
		};
	});

	app.get("/reports/weekly-brief", async () => {
		const settings = await weeklyBriefSettings(services);
		let preview: string | null = null;
		try {
			preview = clean((await buildWeeklyBrief(services)).words);
		} catch {
			preview = null;
		}
		return { settings: briefShape(settings), preview };
	});

	app.post("/reports/weekly-brief", async (req, reply) => {
		const body = briefBody.safeParse(req.body);
		if (!body.success)
			return send(
				reply,
				400,
				"bad_request",
				"Send on or off, a day (0 is Sunday) and a time like 08:00.",
			);
		const done = await setWeeklyBrief(services, body.data);
		if (!done.ok)
			return send(reply, 422, done.problem, BRIEF_SETTING_WORDS[done.problem]);
		return { settings: briefShape(done.settings) };
	});
}
