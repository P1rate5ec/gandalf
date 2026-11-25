import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { MessagePort } from "../../services/office/approvals_types.js";
import { APPROVAL_ANSWERS, INCOMPLETE } from "./approval_actions.js";
import { type PageContext, renderMessage } from "./pages.js";
import {
	type ApprovalsContext,
	renderApprovals,
	renderChange,
} from "./pages_approvals.js";

/*
 * The approvals page and its seven answers, behind the inspection login; a write needs this server's
 * own Origin (app.ts). An answer that moves something ends in a redirect to one of two pages; one
 * about what is no longer so shows the list again.
 */

const HTML_TYPE = "text/html; charset=utf-8";

export function registerApprovalRoutes(
	app: Pick<FastifyInstance, "get" | "post">,
	ctx: PageContext,
	messages: MessagePort | undefined,
): void {
	const of = (request: FastifyRequest): ApprovalsContext => ({
		...ctx,
		messages,
		failed: (source, kind) =>
			request.log.warn(
				{ event: "approvals_source_failed", source, kind },
				"approvals source failed",
			),
	});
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

	app.get("/approvals", async (request, reply) =>
		reply.type(HTML_TYPE).send((await renderApprovals(of(request))).value),
	);
	app.get<{ Params: { id: string } }>(
		"/approvals/message/:id",
		async (request, reply) => {
			const body = await renderChange(of(request), request.params.id);
			return body === undefined
				? missing(reply)
				: reply.type(HTML_TYPE).send(body.value);
		},
	);
	app.post<{ Params: { kind: string; answer: string } }>(
		"/approvals/:kind/:answer",
		async (request, reply) => {
			const { kind, answer } = request.params;
			const given = APPROVAL_ANSWERS.get(`${kind}/${answer}`);
			if (given === undefined) return missing(reply);
			const asked = given({ services: ctx.services, messages }, request.body);
			if (asked === undefined)
				return message(reply, 422, "Refused", INCOMPLETE);
			const { back, outcome } = await asked;
			switch (outcome.said) {
				case "done":
					return reply.redirect(back, 303);
				case "missing":
					return message(reply, 404, "Not found", "It is not there.");
				case "refused":
					return message(reply, outcome.status, "Refused", outcome.words);
				case "again":
					return reply
						.code(409)
						.type(HTML_TYPE)
						.send(
							(
								await renderApprovals(of(request), {
									words: outcome.notice,
									estimate_id: outcome.estimate_id,
								})
							).value,
						);
			}
		},
	);
}
