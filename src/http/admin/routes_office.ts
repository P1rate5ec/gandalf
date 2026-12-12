import type { FastifyInstance, FastifyReply } from "fastify";
import { OFFICE_ACTIONS } from "./office_actions.js";
import { type PageContext, renderMessage } from "./pages.js";
import {
	OFFICE_DETAIL_PAGES,
	OFFICE_FORM_PAGES,
	OFFICE_LIST_PAGES,
} from "./pages_office.js";

/*
 * The office pages and the owner's actions on them, behind the inspection login. Every write
 * is a same-origin POST that ends in a redirect; a refusal is a page with the service's words.
 */

const HTML_TYPE = "text/html; charset=utf-8";

export function registerOfficeRoutes(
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

	for (const { path, render } of OFFICE_LIST_PAGES)
		app.get(path, async (_request, reply) =>
			reply.type(HTML_TYPE).send((await render(ctx)).value),
		);
	for (const { path, render } of OFFICE_FORM_PAGES)
		app.get<{ Querystring: { contact?: unknown } }>(
			path,
			async (request, reply) => {
				const { contact } = request.query;
				return reply
					.type(HTML_TYPE)
					.send(
						(
							await render(
								ctx,
								typeof contact === "string" ? contact : undefined,
							)
						).value,
					);
			},
		);
	const missing = (reply: FastifyReply) =>
		message(reply, 404, "Not found", "There is nothing at this address.");
	for (const { path, render } of OFFICE_DETAIL_PAGES)
		app.get<{ Params: { id: string } }>(path, async (request, reply) => {
			const body = await render(ctx, request.params.id);
			return body === undefined
				? missing(reply)
				: reply.type(HTML_TYPE).send(body.value);
		});

	app.post<{ Params: { action: string } }>(
		"/office/:action",
		async (request, reply) => {
			const action = OFFICE_ACTIONS.get(request.params.action);
			if (action === undefined) return missing(reply);
			const result = await action.run(services, request.body);
			if (result === undefined)
				return message(
					reply,
					422,
					"Refused",
					"A field is missing or is not in the form it needs.",
				);
			return result.ok
				? reply.redirect(
						action.back(
							(request.body ?? {}) as Record<string, unknown>,
							result.value,
						),
						303,
					)
				: message(
						reply,
						result.error.code === "not_found" ? 404 : 422,
						"Refused",
						result.error.message,
					);
		},
	);
}
