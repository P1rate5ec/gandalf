import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { routineScheduleSchema } from "../../domain/recurring/schedule.js";
import {
	ATTENTION_WORDS,
	type ChangeError,
	deleteRoutine,
	getRoutine,
	listRoutines,
	type ProposeError,
	pauseRoutine,
	proposeFromWords,
	type RoutineView,
	type RunView,
	resumeRoutine,
	routineAttention,
	routineHistory,
	runRoutineNow,
	type SaveError,
	saveRoutine,
} from "../../services/recurring/routines.js";
import { type PhoneContext, send } from "./app.js";
import { idParam, sha } from "./schemas.js";
import { clean, cleanOrNull, iso, isoOrNull } from "./shapes.js";

/*
 * Routines on the phone (docs/mobile/api-contract.md, section "recurring", D-156): the list, one
 * routine with its runs, adding one by a sentence (the computer reads it and answers the read-back
 * or one question), saving only what the phone showed (the read-back's SHA-256), pause, resume,
 * run now and delete. The phone never parses a schedule itself.
 */

const proposeBody = z.strictObject({
	words: z.string().trim().min(1).max(600),
});
const saveBody = z.strictObject({
	schedule: routineScheduleSchema,
	instruction: z.string().trim().min(1).max(500),
	read_back_sha256: sha,
});

const runShape = (r: RunView) => ({
	id: r.id,
	trigger: r.trigger,
	state: r.state,
	due_at: iso(r.due_at),
	missed: r.missed,
	result: cleanOrNull(r.result),
	created_at: iso(r.created_at),
	started_at: isoOrNull(r.started_at),
	finished_at: isoOrNull(r.finished_at),
});

const routineShape = (r: RoutineView, now: Date) => {
	const attention = routineAttention(r, now);
	return {
		id: r.id,
		read_back: clean(r.read_back),
		instruction: clean(r.instruction),
		schedule: r.schedule,
		timezone: r.timezone,
		state: r.state,
		next_run_at: isoOrNull(r.next_run_at),
		last_run_at: isoOrNull(r.last_run_at),
		created_via: r.created_via,
		created_at: iso(r.created_at),
		last_run: r.last_run === null ? null : runShape(r.last_run),
		attention,
		attention_words: attention === null ? null : ATTENTION_WORDS[attention],
	};
};

function refusedProposal(reply: FastifyReply, e: ProposeError | SaveError) {
	if (e.code === "not_understood")
		return reply
			.code(422)
			.send({ error: "not_understood", reason: e.reason, message: e.question });
	if (e.code === "timezone_unknown")
		return send(reply, 503, "timezone_unknown", e.question);
	return send(reply, 409, e.code, e.question);
}

function refusedChange(reply: FastifyReply, e: ChangeError) {
	if (e.code === "not_found") return send(reply, 404, "not_found", e.message);
	if (e.code === "timezone_unknown") return send(reply, 503, e.code, e.message);
	return send(reply, 409, e.code, e.message);
}

const BAD_ID = "That is not a routine's id.";

export function registerRecurring(
	app: FastifyInstance,
	ctx: PhoneContext,
): void {
	const { services } = ctx;
	const now = () => services.clock.now();

	app.get("/routines", async () => ({
		routines: (await listRoutines(services)).map((r) => routineShape(r, now())),
	}));

	app.post("/routines/propose", async (req, reply) => {
		const body = proposeBody.safeParse(req.body);
		if (!body.success)
			return send(
				reply,
				400,
				"bad_request",
				"Send the routine in words (1 to 600 characters).",
			);
		const p = proposeFromWords(services, body.data.words);
		if (!p.ok) return refusedProposal(reply, p.error);
		return {
			proposal: {
				schedule: p.value.schedule,
				timezone: p.value.timezone,
				instruction: clean(p.value.instruction),
				read_back: clean(p.value.read_back),
				question: clean(p.value.question),
				read_back_sha256: p.value.read_back_sha256,
				first_run_at: iso(p.value.first_run_at),
			},
		};
	});

	app.post("/routines", async (req, reply) => {
		const body = saveBody.safeParse(req.body);
		if (!body.success)
			return send(
				reply,
				400,
				"bad_request",
				"Send the schedule, the instruction and the read-back's SHA-256 as the computer proposed them.",
			);
		const saved = await saveRoutine(services, {
			...body.data,
			via: "owner_phone",
		});
		if (!saved.ok) return refusedProposal(reply, saved.error);
		return reply
			.code(201)
			.send({ routine: routineShape(saved.value.routine, now()) });
	});

	app.get("/routines/:id", async (req, reply) => {
		const params = idParam.safeParse(req.params);
		if (!params.success) return send(reply, 404, "not_found", BAD_ID);
		const r = await getRoutine(services, params.data.id);
		const runs = await routineHistory(services, params.data.id, 30);
		if (r === undefined || runs === undefined)
			return send(reply, 404, "not_found", "There is no such routine.");
		return { routine: routineShape(r, now()), runs: runs.map(runShape) };
	});

	const change = (
		path: string,
		work: (
			id: string,
		) => Promise<
			| { ok: true; value: { routine: RoutineView } }
			| { ok: false; error: ChangeError }
		>,
	) =>
		app.post(`/routines/:id/${path}`, async (req, reply) => {
			const params = idParam.safeParse(req.params);
			if (!params.success) return send(reply, 404, "not_found", BAD_ID);
			const done = await work(params.data.id);
			if (!done.ok) return refusedChange(reply, done.error);
			return { routine: routineShape(done.value.routine, now()) };
		});
	change("pause", (id) => pauseRoutine(services, id));
	change("resume", (id) => resumeRoutine(services, id));

	app.post("/routines/:id/run", async (req, reply) => {
		const params = idParam.safeParse(req.params);
		if (!params.success) return send(reply, 404, "not_found", BAD_ID);
		const done = await runRoutineNow(services, params.data.id);
		if (!done.ok) return refusedChange(reply, done.error);
		return reply.code(202).send({
			run: runShape(done.value.run),
			note: "Asked. The assistant on the computer runs it within a minute or so; anything it would send waits in Approve.",
		});
	});

	app.post("/routines/:id/delete", async (req, reply) => {
		const params = idParam.safeParse(req.params);
		if (!params.success) return send(reply, 404, "not_found", BAD_ID);
		const done = await deleteRoutine(services, params.data.id);
		if (!done.ok) return refusedChange(reply, done.error);
		return { deleted: true };
	});
}
