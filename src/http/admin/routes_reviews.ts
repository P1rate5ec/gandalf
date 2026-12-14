import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { shownState, useIsOn } from "../../domain/connections/index.js";
import { isReportPeriod } from "../../domain/reports/index.js";
import { REPLY_PROBLEM_WORDS } from "../../domain/reviews/index.js";
import type { ConnectionsKit } from "../../services/connections/kit.js";
import { connectionRow } from "../../services/connections/records.js";
import { ownerReport } from "../../services/reports/report.js";
import {
	BRIEF_SETTING_WORDS,
	buildWeeklyBrief,
	setWeeklyBrief,
	weeklyBriefSettings,
} from "../../services/reports/weekly_brief.js";
import {
	changeReply,
	closeReviewAlert,
	decideReply,
	writeReplyFor,
} from "../../services/reviews/replies.js";
import { reviewsSummary, reviewViews } from "../../services/reviews/views.js";
import { type PageContext, renderMessage } from "./pages.js";
import { reportsPage } from "./view_reports.js";
import { reviewsPage } from "./view_reviews.js";

/*
 * Reviews and Reports on the computer (D-167), behind the inspection login. Every write is a
 * same-origin POST ending in a redirect, or a page with fixed words saying what was refused. A reply
 * goes to Google only on the owner's yes to the exact words shown, while the use is on.
 */

const HTML_TYPE = "text/html; charset=utf-8";
const sha = z.string().regex(/^[0-9a-f]{64}$/);
const decideBody = z.strictObject({
	answer: z.enum(["approve", "decline"]),
	shown_sha256: sha,
});
const replyBody = z.strictObject({
	text: z.string().max(5000),
	replacing_id: z.uuid().optional(),
	shown_sha256: sha.optional(),
});
const briefBody = z.strictObject({
	enabled: z.enum(["on", "off"]),
	weekday: z.string().regex(/^[0-6]$/),
	at: z.string().max(5),
});

export function registerReviewRoutes(
	app: Pick<FastifyInstance, "get" | "post">,
	ctx: PageContext,
	kit: ConnectionsKit | undefined,
): void {
	const { services } = ctx;
	const message = (
		reply: FastifyReply,
		status: number,
		title: string,
		text: string,
	) =>
		reply
			.code(status)
			.type(HTML_TYPE)
			.send(renderMessage(ctx, title, text).value);
	const notFound = (reply: FastifyReply) =>
		message(reply, 404, "Not found", "There is no such review.");

	app.get("/reviews", async (_req, reply) => {
		const row = await connectionRow(services.db, "google_business");
		return reply.type(HTML_TYPE).send(
			reviewsPage(
				{
					summary: await reviewsSummary(services),
					reviews: await reviewViews(services),
					connection: {
						state: shownState(row),
						can_reply: useIsOn(row, "reply_reviews"),
						business:
							row?.settings.business_location_name ??
							row?.settings.business_location ??
							null,
					},
					reachable: kit !== undefined,
				},
				ctx.fmt,
			).value,
		);
	});

	app.post<{ Params: { id: string } }>(
		"/reviews/:id/seen",
		async (req, reply) => {
			const done = await closeReviewAlert(services, req.params.id);
			return done === "not_found"
				? notFound(reply)
				: reply.redirect("/reviews", 303);
		},
	);

	app.post<{ Params: { id: string } }>(
		"/reviews/:id/write",
		async (req, reply) => {
			const done = await writeReplyFor(services, req.params.id);
			if (!done.ok)
				return done.code === "not_found"
					? notFound(reply)
					: message(
							reply,
							409,
							"Refused",
							"A reply already waits for this review.",
						);
			return reply.redirect("/reviews", 303);
		},
	);

	app.post<{ Params: { id: string } }>(
		"/reviews/:id/reply",
		async (req, reply) => {
			const body = replyBody.safeParse(req.body);
			if (!body.success)
				return message(reply, 422, "Refused", "The form was not understood.");
			const { replacing_id, shown_sha256 } = body.data;
			const done = await changeReply(services, {
				review_id: req.params.id,
				text: body.data.text,
				replacing:
					replacing_id === undefined || shown_sha256 === undefined
						? null
						: { id: replacing_id, shown_sha256 },
			});
			if (!done.ok) {
				if (done.code === "not_found") return notFound(reply);
				if (done.code === "changed" || done.code === "already_waiting")
					return message(
						reply,
						409,
						"Changed",
						"The reply changed since you saw it. Nothing was saved. Go back and look again.",
					);
				return message(reply, 422, "Refused", REPLY_PROBLEM_WORDS[done.code]);
			}
			return reply.redirect("/reviews", 303);
		},
	);

	app.post<{ Params: { id: string } }>(
		"/reviews/replies/:id",
		async (req, reply) => {
			const body = decideBody.safeParse(req.body);
			if (!body.success)
				return message(reply, 422, "Refused", "The form was not understood.");
			const done = await decideReply(services, kit, {
				id: req.params.id,
				...body.data,
			});
			switch (done.outcome) {
				case "posted":
					return message(reply, 200, "Posted", done.note);
				case "declined":
					return reply.redirect("/reviews", 303);
				case "changed":
					return message(
						reply,
						409,
						"Changed",
						"What you saw is not what is there now. Nothing was posted. Go back and look again.",
					);
				case "expired":
					return message(
						reply,
						409,
						"Too late",
						"It waited too long and was withdrawn. Ask for a new reply.",
					);
				case "not_found":
					return message(reply, 404, "Not found", "There is no such reply.");
				case "already_answered":
					return message(
						reply,
						409,
						"Already answered",
						"It was answered already.",
					);
				default:
					return message(
						reply,
						done.outcome === "failed" ? 502 : 409,
						"Not posted",
						done.note,
					);
			}
		},
	);

	app.get<{ Querystring: { period?: string } }>(
		"/reports",
		async (req, reply) => {
			const period = req.query.period ?? "week";
			if (!isReportPeriod(period))
				return message(reply, 400, "Refused", "Ask for week or month.");
			const got = await ownerReport(services, period);
			if (!got.ok)
				return message(
					reply,
					409,
					"Not counted",
					"The business time zone is not valid, so weeks can't be counted.",
				);
			let preview: string | null = null;
			try {
				preview = (await buildWeeklyBrief(services)).words;
			} catch {
				preview = null;
			}
			return reply.type(HTML_TYPE).send(
				reportsPage(
					{
						report: got.report,
						brief: await weeklyBriefSettings(services),
						preview,
					},
					ctx.fmt,
				).value,
			);
		},
	);

	app.post("/reports/weekly-brief", async (req, reply) => {
		const body = briefBody.safeParse(req.body);
		if (!body.success)
			return message(
				reply,
				422,
				"Refused",
				"Pick on or off, a day and a time like 08:00.",
			);
		const done = await setWeeklyBrief(services, {
			enabled: body.data.enabled === "on",
			weekday: Number(body.data.weekday),
			at: body.data.at,
		});
		if (!done.ok)
			return message(reply, 422, "Refused", BRIEF_SETTING_WORDS[done.problem]);
		return reply.redirect("/reports", 303);
	});
}
