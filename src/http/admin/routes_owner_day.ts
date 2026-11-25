import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { proposeFact } from "../../services/owner_day/facts.js";
import { harvestUnanswered } from "../../services/owner_day/unanswered.js";
import {
	type PageContext,
	renderAssistant,
	renderMessage,
	renderUnanswered,
} from "./pages.js";

/*
 * The assistant's page (reads only) and the unanswered questions, behind the inspection login.
 * The only writes are harvesting and a proposal; neither changes a fact.
 */

const HTML_TYPE = "text/html; charset=utf-8";
const proposal = z.strictObject({
	unanswered_id: z.uuid(),
	topic: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
	answer: z.string().trim().min(1).max(600),
});

export function registerOwnerDayRoutes(
	app: Pick<FastifyInstance, "get" | "post">,
	ctx: PageContext,
	sameOriginWrite: (header: string | string[] | undefined) => boolean,
	/** The port of the owner's own server on this computer. */
	owner_port: number,
): void {
	const crossSite = (request: FastifyRequest) =>
		!sameOriginWrite(request.headers["sec-fetch-site"]);
	app.get("/assistant", async (_request, reply) =>
		reply.type(HTML_TYPE).send((await renderAssistant(ctx)).value),
	);
	app.get("/assistant/open", async (_request, reply) =>
		reply.redirect(`http://127.0.0.1:${owner_port}/`, 303),
	);
	app.get("/unanswered", async (_request, reply) =>
		reply.type(HTML_TYPE).send((await renderUnanswered(ctx)).value),
	);
	app.post("/unanswered/look", async (request, reply) => {
		if (crossSite(request)) return reply.code(403).send("");
		await harvestUnanswered(ctx.services);
		return reply.redirect("/unanswered", 303);
	});
	app.post("/unanswered/propose", async (request, reply) => {
		if (crossSite(request)) return reply.code(403).send("");
		const body = proposal.safeParse(request.body);
		const made = body.success
			? await proposeFact(ctx.services, {
					path: `topics.${body.data.topic}`,
					value: {
						answer: body.data.answer,
						approved_by: "owner",
						approved_on: ctx.services.clock.now().toISOString().slice(0, 10),
					},
					words: body.data.answer,
					source: "inspection_ui",
					unanswered_id: body.data.unanswered_id,
				})
			: undefined;
		return made?.ok === true
			? reply.redirect("/unanswered", 303)
			: reply
					.code(422)
					.type(HTML_TYPE)
					.send(
						renderMessage(
							ctx,
							"Refused",
							"The topic is a short name in small letters, and the answer is needed.",
						).value,
					);
	});
}
