import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import {
	deleteRoutine,
	getRoutine,
	listRoutines,
	pauseRoutine,
	proposeFromWords,
	resumeRoutine,
	routineHistory,
	runRoutineNow,
	saveRoutine,
} from "../../services/recurring/routines.js";
import { type PageContext, renderMessage } from "./pages.js";
import { type AddState, routinePage, routinesPage } from "./view_routines.js";

/*
 * Routines on the computer (D-156), behind the inspection login. The office role writes
 * owner_routines and owner_routine_runs only; a run is carried out by the owner server. Every write
 * is a same-origin POST that ends in a redirect, or a page that says what was refused.
 */

const HTML_TYPE = "text/html; charset=utf-8";
const proposeBody = z.strictObject({
	words: z.string().trim().min(1).max(600),
});
const saveBody = z.strictObject({
	schedule: z.string().max(400),
	instruction: z.string().trim().min(1).max(500),
	read_back_sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
const idParams = z.strictObject({ id: z.uuid() });

export function registerRoutineRoutes(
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
	const list = async (reply: FastifyReply, adding?: AddState, status = 200) =>
		reply
			.code(status)
			.type(HTML_TYPE)
			.send(
				routinesPage(
					{
						rows: await listRoutines(services),
						now: services.clock.now(),
						...(adding === undefined ? {} : { adding }),
					},
					ctx.fmt,
				).value,
			);

	app.get("/routines", async (_request, reply) => list(reply));

	app.post("/routines/propose", async (request, reply) => {
		const body = proposeBody.safeParse(request.body);
		if (!body.success)
			return list(
				reply,
				{
					words: "",
					question: "Say the routine in a sentence (up to 600 characters).",
				},
				422,
			);
		const p = proposeFromWords(services, body.data.words);
		return p.ok
			? list(reply, { words: body.data.words, proposal: p.value })
			: list(
					reply,
					{ words: body.data.words, question: p.error.question },
					422,
				);
	});

	app.post("/routines/save", async (request, reply) => {
		const body = saveBody.safeParse(request.body);
		let schedule: unknown;
		try {
			schedule = body.success ? JSON.parse(body.data.schedule) : undefined;
		} catch {
			schedule = undefined;
		}
		if (!body.success || schedule === undefined)
			return message(
				reply,
				422,
				"Refused",
				"That is not a routine the computer read. Read it again.",
			);
		const saved = await saveRoutine(services, {
			schedule,
			instruction: body.data.instruction,
			read_back_sha256: body.data.read_back_sha256,
			via: "inspection_ui",
		});
		if (!saved.ok) return message(reply, 422, "Refused", saved.error.question);
		return reply.redirect("/routines", 303);
	});

	app.get("/routines/:id", async (request, reply) => {
		const params = idParams.safeParse(request.params);
		const id = params.success ? params.data.id : "";
		const routine = await getRoutine(services, id);
		const runs = await routineHistory(services, id, 30);
		if (routine === undefined || runs === undefined)
			return message(reply, 404, "Not found", "There is no such routine.");
		return reply
			.type(HTML_TYPE)
			.send(
				routinePage({ routine, runs, now: services.clock.now() }, ctx.fmt)
					.value,
			);
	});

	const ACTIONS = {
		pause: (id: string) => pauseRoutine(services, id),
		resume: (id: string) => resumeRoutine(services, id),
		run: (id: string) => runRoutineNow(services, id),
		delete: (id: string) => deleteRoutine(services, id),
	} as const;
	for (const [action, work] of Object.entries(ACTIONS))
		app.post(`/routines/:id/${action}`, async (request, reply) => {
			const params = idParams.safeParse(request.params);
			if (!params.success)
				return message(reply, 404, "Not found", "There is no such routine.");
			const done = await work(params.data.id);
			if (!done.ok)
				return message(
					reply,
					done.error.code === "not_found" ? 404 : 409,
					"Refused",
					done.error.message,
				);
			return reply.redirect(
				action === "delete" ? "/routines" : `/routines/${params.data.id}`,
				303,
			);
		});
}
