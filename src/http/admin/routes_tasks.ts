import type { FastifyInstance, FastifyReply } from "fastify";
import type { SafeHtml } from "./html.js";
import {
	type PageContext,
	renderHold,
	renderLeads,
	renderMessage,
	renderTasks,
	renderUrgent,
} from "./pages.js";
import {
	answerAdd,
	answerClose,
	answerHold,
	answerStep,
	answerTask,
	INCOMPLETE,
	type Outcome,
	type Where,
} from "./task_actions.js";

/*
 * The second page of an urgent item, the page of a held STOP, and the five answers of the tasks
 * and leads pages (F-03a), behind the inspection login; a write needs this server's own Origin
 * (app.ts). GET /tasks and GET /leads are registered in app.ts. An answer that moves something
 * ends in a redirect to one of three pages; one about what is no longer so shows a page again.
 */

const HTML_TYPE = "text/html; charset=utf-8";

export function registerTaskRoutes(
	app: Pick<FastifyInstance, "get" | "post">,
	ctx: PageContext,
): void {
	const send = (reply: FastifyReply, status: number, body: SafeHtml) =>
		reply.code(status).type(HTML_TYPE).send(body.value);
	const missing = (reply: FastifyReply) =>
		send(
			reply,
			404,
			renderMessage(ctx, "Not found", "There is nothing at this address."),
		);

	async function pageOf(where: Where, notice: string) {
		switch (where.page) {
			case "tasks":
				return renderTasks(ctx, notice);
			case "leads":
				return renderLeads(ctx, notice);
			case "urgent":
				return (
					(await renderUrgent(ctx, where.ref, notice)) ??
					renderTasks(ctx, notice)
				);
			case "hold":
				return (
					(await renderHold(ctx, where.task_id, notice)) ??
					renderTasks(ctx, notice)
				);
		}
	}

	async function answer(reply: FastifyReply, outcome: Outcome) {
		switch (outcome.said) {
			case "moved":
				return reply.redirect(outcome.back, 303);
			case "missing":
				return missing(reply);
			case "incomplete":
				return send(reply, 422, renderMessage(ctx, "Refused", INCOMPLETE));
			case "show":
				return send(
					reply,
					outcome.status,
					await pageOf(outcome.where, outcome.notice),
				);
		}
	}

	app.get<{ Params: { kind: string; id: string } }>(
		"/urgent/:kind/:id",
		async (request, reply) => {
			const { kind, id } = request.params;
			const body =
				kind === "task" || kind === "alert"
					? await renderUrgent(ctx, { kind, id })
					: undefined;
			return body === undefined ? missing(reply) : send(reply, 200, body);
		},
	);
	app.get<{ Params: { id: string } }>(
		"/tasks/:id/hold",
		async (request, reply) => {
			const body = await renderHold(ctx, request.params.id);
			return body === undefined ? missing(reply) : send(reply, 200, body);
		},
	);
	app.post("/tasks/add", async (request, reply) =>
		answer(reply, await answerAdd(ctx.services, request.body)),
	);
	app.post<{ Params: { id: string; answer: string } }>(
		"/tasks/:id/:answer",
		async (request, reply) =>
			answer(
				reply,
				await answerTask(
					ctx.services,
					request.params.id,
					request.params.answer,
					request.body,
				),
			),
	);
	app.post<{ Params: { kind: string; id: string } }>(
		"/urgent/:kind/:id/close",
		async (request, reply) =>
			answer(
				reply,
				await answerClose(
					ctx.services,
					request.params.kind,
					request.params.id,
					request.body,
				),
			),
	);
	app.post<{ Params: { id: string; answer: string } }>(
		"/tasks/:id/hold/:answer",
		async (request, reply) =>
			answer(
				reply,
				await answerHold(
					ctx.services,
					request.params.id,
					request.params.answer,
					request.body,
				),
			),
	);
	app.post<{ Params: { id: string } }>(
		"/leads/:id/step",
		async (request, reply) =>
			answer(
				reply,
				await answerStep(ctx.services, request.params.id, request.body),
			),
	);
}
