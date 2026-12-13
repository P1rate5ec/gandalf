import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import {
	askCallback,
	askHold,
	askSay,
	LIVE_WORDS,
	type LiveRefusal,
	listLiveCalls,
	liveCallView,
} from "../../services/office/live_feed.js";
import { type PageContext, renderMessage } from "./pages.js";
import { liveCallPage, liveListPage } from "./view_live.js";

/*
 * Live now on the computer (D-165), behind the inspection login. The owner's word into a live call
 * is a row in live_call_requests that the brain reads at the call's next turn; these routes never
 * reach the brain. Every write is a same-origin POST that ends in a redirect, or a page that says
 * what was refused.
 */

const HTML_TYPE = "text/html; charset=utf-8";
const idParams = z.strictObject({ id: z.uuid() });
const sayBody = z.strictObject({ text: z.string().max(2000) });

const statusOf = (r: LiveRefusal): number =>
	r.code === "not_found" ? 404 : r.code === "bad_words" ? 422 : 409;
const wordsOf = (r: LiveRefusal): string =>
	(r.code === "bad_words" ? LIVE_WORDS[r.reason] : LIVE_WORDS[r.code]) ??
	"That was refused.";

export function registerLiveRoutes(
	app: Pick<FastifyInstance, "get" | "post">,
	ctx: PageContext,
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
		message(reply, 404, "Not found", LIVE_WORDS.not_found ?? "Not found.");

	app.get("/live", async (_request, reply) =>
		reply
			.type(HTML_TYPE)
			.send(liveListPage(await listLiveCalls(services), ctx.fmt).value),
	);

	app.get("/live/:id", async (request, reply) => {
		const params = idParams.safeParse(request.params);
		if (!params.success) return notFound(reply);
		const view = await liveCallView(services, params.data.id);
		if (view === undefined) return notFound(reply);
		return reply.type(HTML_TYPE).send(liveCallPage(view, ctx.fmt).value);
	});

	const ACTIONS = {
		callback: (id: string) => askCallback(services, id, "inspection_ui"),
		"take-over": (id: string) =>
			askHold(services, id, "take_over", "inspection_ui"),
		"hand-back": (id: string) =>
			askHold(services, id, "hand_back", "inspection_ui"),
	} as const;
	for (const [action, work] of Object.entries(ACTIONS))
		app.post(`/live/:id/${action}`, async (request, reply) => {
			const params = idParams.safeParse(request.params);
			if (!params.success) return notFound(reply);
			const done = await work(params.data.id);
			if (!done.ok)
				return message(
					reply,
					statusOf(done.error),
					"Refused",
					wordsOf(done.error),
				);
			return reply.redirect(`/live/${params.data.id}`, 303);
		});

	app.post("/live/:id/say", async (request, reply) => {
		const params = idParams.safeParse(request.params);
		if (!params.success) return notFound(reply);
		const body = sayBody.safeParse(request.body);
		if (!body.success)
			return message(reply, 422, "Refused", LIVE_WORDS.too_long ?? "Refused.");
		const done = await askSay(
			services,
			params.data.id,
			body.data.text,
			"inspection_ui",
		);
		if (!done.ok)
			return message(
				reply,
				statusOf(done.error),
				"Refused",
				wordsOf(done.error),
			);
		return reply.redirect(`/live/${params.data.id}`, 303);
	});
}
