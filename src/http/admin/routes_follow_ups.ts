import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { simulateFunction } from "../../services/follow_ups/board.js";
import type { OwnerResult } from "../../services/follow_ups/owner_common.js";
import { setSwitch } from "../../services/follow_ups/owner_switches.js";
import { FOLLOW_UP_ACTIONS } from "./follow_up_actions.js";
import {
	type PageContext,
	renderFollowUps,
	renderFunctions,
	renderMessage,
	renderOutboxMessage,
} from "./pages.js";

/*
 * The follow-up pages and the owner's actions on them, behind the inspection login. Every
 * write is a same-origin POST that ends in a redirect; a refusal is a page with fixed words.
 */

const HTML_TYPE = "text/html; charset=utf-8";

export function registerFollowUpRoutes(
	app: Pick<FastifyInstance, "get" | "post">,
	ctx: PageContext,
	sameOriginWrite: (header: string | string[] | undefined) => boolean,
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
	const missing = (reply: FastifyReply) =>
		message(reply, 404, "Not found", "There is nothing at this address.");
	const answer = (
		reply: FastifyReply,
		result: OwnerResult<unknown>,
		back: string,
	) =>
		result.ok
			? reply.redirect(back, 303)
			: message(
					reply,
					result.error.code === "not_found" ? 404 : 422,
					"Refused",
					result.error.message,
				);
	const crossSite = (request: FastifyRequest) =>
		!sameOriginWrite(request.headers["sec-fetch-site"]);

	app.get("/functions", async (_request, reply) =>
		reply.type(HTML_TYPE).send((await renderFunctions(ctx)).value),
	);
	app.get("/follow-ups", async (_request, reply) =>
		reply.type(HTML_TYPE).send((await renderFollowUps(ctx)).value),
	);
	app.get<{ Params: { id: string } }>(
		"/follow-ups/outbox/:id",
		async (request, reply) => {
			const body = await renderOutboxMessage(ctx, request.params.id);
			return body === undefined
				? missing(reply)
				: reply.type(HTML_TYPE).send(body.value);
		},
	);

	const numberOf = (params: unknown) =>
		z
			.object({ number: z.coerce.number().int().min(1).max(30) })
			.safeParse(params);
	app.post("/functions/:number/switch", async (request, reply) => {
		if (crossSite(request)) return reply.code(403).send("");
		const params = numberOf(request.params);
		if (!params.success) return missing(reply);
		const body = z
			.strictObject({ enabled: z.enum(["on", "off"]) })
			.safeParse(request.body);
		if (!body.success) return message(reply, 422, "Refused", "Say on or off.");
		return answer(
			reply,
			await setSwitch(services, {
				function_number: params.data.number,
				enabled: body.data.enabled === "on",
			}),
			"/functions",
		);
	});
	app.post("/functions/:number/simulate", async (request, reply) => {
		if (crossSite(request)) return reply.code(403).send("");
		const params = numberOf(request.params);
		if (!params.success) return missing(reply);
		return answer(
			reply,
			await simulateFunction(services, {
				function_number: params.data.number,
			}),
			"/functions",
		);
	});
	app.post<{ Params: { action: string } }>(
		"/follow-ups/:action",
		async (request, reply) => {
			if (crossSite(request)) return reply.code(403).send("");
			const action = FOLLOW_UP_ACTIONS.get(request.params.action);
			if (action === undefined) return missing(reply);
			const result = action(services, request.body);
			if (result === undefined)
				return message(
					reply,
					422,
					"Refused",
					"A field is missing or is not in the form it needs.",
				);
			return answer(reply, await result, "/follow-ups");
		},
	);
}
