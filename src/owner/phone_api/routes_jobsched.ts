import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import {
	CHECKLIST_ITEMS_MAX,
	CHECKLIST_LABEL_MAX,
	stretchSeconds,
} from "../../domain/jobs/work.js";
import type { OwnerResult } from "../../services/follow_ups/owner_common.js";
import {
	addChecklistItem,
	applyChecklistTemplate,
	jobChecklist,
	removeChecklistItem,
	reorderChecklist,
	saveChecklistTemplate,
	setChecklistItemDone,
} from "../../services/office/job_checklists.js";
import {
	clockIn,
	clockOut,
	editTimeEntry,
	jobTime,
	removeTimeEntry,
	type TimeEntry,
} from "../../services/office/job_time.js";
import { type PhoneContext, send } from "./app.js";
import { iso, isoOrNull } from "./shapes.js";

/*
 * OWNER ONLY. A job's checklist and the time worked on it (lane jobsched, D-185, D-186; contract
 * section "jobsched"). Every answer to a change holds ids, counts and times only, never a line's
 * words, so the four changes a phone may queue offline (a line added, a tick, clock in, clock out:
 * REPLAYABLE_ROUTES in routes_field.ts) leave no words in the replay record. Reordering, removing,
 * templates and corrections of time are done while connected.
 *
 * Every time in and out is UTC (ISO 8601 with Z); the phone shows it in the business's zone.
 */

/** An instant as the phone sends it: ISO 8601 in UTC. */
const instant = z.iso.datetime().transform((value) => new Date(value));

const addBody = z.strictObject({
	// Longer than a line may be, so the service's own words say why it is refused.
	label: z.string().max(CHECKLIST_LABEL_MAX + 200),
});
const tickBody = z.strictObject({
	done: z.boolean(),
	at: instant.optional(),
});
const orderBody = z.strictObject({
	item_ids: z.array(z.string().max(64)).min(1).max(CHECKLIST_ITEMS_MAX),
});
/** No worker field: there is no crew record, so the owner is the only one clocked (FL-392). */
const clockBody = z.strictObject({ at: instant.optional() });
const editBody = z.strictObject({
	started_at: instant,
	ended_at: instant.nullable(),
});

type JobParams = { Params: { id: string } };
type ItemParams = { Params: { id: string; item_id: string } };
type EntryParams = { Params: { id: string; entry_id: string } };

const NO_JOB = (reply: FastifyReply) =>
	send(reply, 404, "not_found", "There is no such job.");
const BAD = (reply: FastifyReply, words: string) =>
	send(reply, 400, "bad_request", words);

/** A refusal in the service's own words: 404 not found, 409 it stands otherwise, 422 not possible. */
function refused(
	reply: FastifyReply,
	error: { code: string; message: string },
) {
	switch (error.code) {
		case "not_found":
			return send(reply, 404, "not_found", error.message);
		case "invalid_transition":
			return send(reply, 409, "conflict", error.message);
		default:
			return send(reply, 422, "refused", error.message);
	}
}

async function answer<T>(
	reply: FastifyReply,
	result: Promise<OwnerResult<T>>,
	shape: (value: T) => unknown,
	status = 200,
) {
	const out = await result;
	return out.ok
		? reply.code(status).send(shape(out.value))
		: refused(reply, out.error);
}

const entryShape = (e: TimeEntry) => ({
	id: e.id,
	started_at: iso(e.started_at),
	ended_at: isoOrNull(e.ended_at),
	seconds: stretchSeconds(e),
	edited: e.edited,
});

export function registerJobsched(
	app: FastifyInstance,
	ctx: PhoneContext,
): void {
	const { services } = ctx;

	app.get<JobParams>("/jobs/:id/checklist", async (req, reply) => {
		const view = await jobChecklist(services, req.params.id);
		if (view === undefined) return NO_JOB(reply);
		return {
			job_id: view.job_id,
			job_type: view.job_type,
			template:
				view.template === null ? null : { lines: view.template.labels.length },
			items: view.items.map((i) => ({
				id: i.id,
				label: i.label,
				done: i.done_at !== null,
				done_at: isoOrNull(i.done_at),
				position: i.position,
			})),
		};
	});

	app.post<JobParams>("/jobs/:id/checklist", async (req, reply) => {
		const body = addBody.safeParse(req.body);
		if (!body.success)
			return BAD(
				reply,
				`Send the line's words (1 to ${CHECKLIST_LABEL_MAX} characters).`,
			);
		return answer(
			reply,
			addChecklistItem(services, {
				job_id: req.params.id,
				label: body.data.label,
			}),
			(v) => ({ item_id: v.item_id, job_id: v.job_id, at: iso(v.created_at) }),
			201,
		);
	});

	app.post<JobParams>("/jobs/:id/checklist/order", async (req, reply) => {
		const body = orderBody.safeParse(req.body);
		if (!body.success)
			return BAD(reply, "Send every line's id, in the order wanted.");
		return answer(
			reply,
			reorderChecklist(services, {
				job_id: req.params.id,
				item_ids: body.data.item_ids,
			}),
			(v) => v,
		);
	});

	app.post<JobParams>("/jobs/:id/checklist/template/save", (req, reply) =>
		answer(
			reply,
			saveChecklistTemplate(services, { job_id: req.params.id }),
			(v) => v,
		),
	);

	app.post<JobParams>("/jobs/:id/checklist/template/apply", (req, reply) =>
		answer(
			reply,
			applyChecklistTemplate(services, { job_id: req.params.id }),
			(v) => v,
		),
	);

	app.post<ItemParams>(
		"/jobs/:id/checklist/:item_id/tick",
		async (req, reply) => {
			const body = tickBody.safeParse(req.body);
			if (!body.success)
				return BAD(
					reply,
					"Send done (true or false), and the time if it was earlier.",
				);
			return answer(
				reply,
				setChecklistItemDone(services, {
					job_id: req.params.id,
					item_id: req.params.item_id,
					done: body.data.done,
					at: body.data.at,
				}),
				(v) => ({
					item_id: v.item_id,
					job_id: v.job_id,
					done: v.done_at !== null,
					done_at: isoOrNull(v.done_at),
				}),
			);
		},
	);

	app.post<ItemParams>("/jobs/:id/checklist/:item_id/remove", (req, reply) =>
		answer(
			reply,
			removeChecklistItem(services, {
				job_id: req.params.id,
				item_id: req.params.item_id,
			}),
			(v) => ({ ...v, removed: true }),
		),
	);

	app.get<JobParams>("/jobs/:id/time", async (req, reply) => {
		const view = await jobTime(services, req.params.id);
		if (view === undefined) return NO_JOB(reply);
		return {
			job_id: view.job_id,
			worker: view.worker,
			now: iso(view.now),
			running:
				view.running === null
					? null
					: {
							entry_id: view.running.id,
							started_at: iso(view.running.started_at),
						},
			running_elsewhere: view.running_elsewhere,
			total_seconds: view.total_seconds,
			entries: view.entries.map(entryShape),
		};
	});

	const CLOCK_WORDS = "Send nothing, or the time (UTC) if it was earlier.";

	app.post<JobParams>("/jobs/:id/time/clock-in", async (req, reply) => {
		const body = clockBody.safeParse(req.body ?? {});
		if (!body.success) return BAD(reply, CLOCK_WORDS);
		return answer(
			reply,
			clockIn(services, { job_id: req.params.id, at: body.data.at }),
			(e) => ({
				entry_id: e.id,
				job_id: e.job_id,
				started_at: iso(e.started_at),
			}),
			201,
		);
	});

	app.post<JobParams>("/jobs/:id/time/clock-out", async (req, reply) => {
		const body = clockBody.safeParse(req.body ?? {});
		if (!body.success) return BAD(reply, CLOCK_WORDS);
		return answer(
			reply,
			clockOut(services, { job_id: req.params.id, at: body.data.at }),
			(e) => ({
				entry_id: e.id,
				job_id: e.job_id,
				started_at: iso(e.started_at),
				ended_at: isoOrNull(e.ended_at),
				seconds: stretchSeconds(e),
			}),
		);
	});

	app.post<EntryParams>("/jobs/:id/time/:entry_id/edit", async (req, reply) => {
		const body = editBody.safeParse(req.body);
		if (!body.success)
			return BAD(
				reply,
				"Send the start and the end (UTC); the end is null while the clock runs.",
			);
		return answer(
			reply,
			editTimeEntry(services, {
				job_id: req.params.id,
				entry_id: req.params.entry_id,
				started_at: body.data.started_at,
				ended_at: body.data.ended_at,
			}),
			entryShape,
		);
	});

	app.post<EntryParams>("/jobs/:id/time/:entry_id/remove", (req, reply) =>
		answer(
			reply,
			removeTimeEntry(services, {
				job_id: req.params.id,
				entry_id: req.params.entry_id,
			}),
			(v) => ({ ...v, removed: true }),
		),
	);
}
