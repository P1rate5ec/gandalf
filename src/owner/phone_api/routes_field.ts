import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { JOB_NOTE_MAX } from "../../db/schema_field.js";
import { addJobNote, jobNotes } from "../../services/owner/job_notes.js";
import {
	claimKey,
	finishKey,
	IDEMPOTENCY_KEY,
	type Written,
} from "../../services/owner/phone_idempotency.js";
import { type PhoneContext, PREFIX, send } from "./app.js";
import { iso } from "./shapes.js";

/*
 * OWNER ONLY. The phone in the field (lane field, D-168, contract section "field"):
 *
 * - `Idempotency-Key` on the safe actions the phone may queue while offline and send again: a job
 *   note, a job photo, a task closed, stock taken in, a draft message (it waits for approval like
 *   any draft), an alert acknowledged. The same key with the same words is answered once and
 *   replayed after; nothing is done twice. Money, approvals and Face ID actions take no key: they
 *   are never queued (the phone needs a live check of the exact bytes, and Face ID, for those).
 * - The owner's job notes: `GET` and `POST /jobs/:id/notes`. A voice note is heard by
 *   `POST /voice/hear` first and sent here only after the owner read and confirmed the words.
 */

/** The safe actions (method and path under the prefix) that accept an Idempotency-Key. */
export const REPLAYABLE_ROUTES: readonly string[] = [
	"POST /jobs/:id/notes",
	"POST /jobs/:id/photos",
	"POST /tasks/:id/close",
	"POST /stock/intake",
	"POST /inbox/:contact_id/draft",
	"POST /alerts/:id/ack",
	// Lane jobsched (D-185, D-186): a checklist line added or ticked, clock in, clock out.
	// (Their routes are in routes_jobsched.ts; named here because that module loads after this one.)
	"POST /jobs/:id/checklist",
	"POST /jobs/:id/checklist/:item_id/tick",
	"POST /jobs/:id/time/clock-in",
	"POST /jobs/:id/time/clock-out",
];

const noteBody = z.strictObject({
	text: z
		.string()
		.min(1)
		.max(JOB_NOTE_MAX + 200),
	source: z.enum(["typed", "voice"]).default("typed"),
});

declare module "fastify" {
	interface FastifyRequest {
		/** Set when this request claimed an Idempotency-Key (lane field). */
		idempotency?:
			| {
					readonly device_id: string;
					readonly key: string;
					/** What the route knows it did, when an error answer would hide it (FL-332). */
					written?: Written;
			  }
			| undefined;
	}
}

/**
 * A route that answers an error says what it knows (FL-332): "nothing" frees the replay key even on
 * a 5xx (refused before any write, e.g. no photo folder yet), "some" keeps it claimed even on a 4xx
 * (a row was written before the refusal), so a retry is never done twice.
 */
export function noteWritten(
	req: { idempotency?: { written?: Written } | undefined },
	written: Written,
): void {
	if (req.idempotency !== undefined) req.idempotency.written = written;
}

/**
 * What one request says, for comparing a retry with the first: method, route, parameters and
 * body. A multipart body's boundary is random per send, so it is replaced before hashing; the parts
 * themselves (the photo's bytes, the words) must be the same.
 */
export function requestFingerprint(req: FastifyRequest, route: string): string {
	const hash = createHash("sha256");
	hash.update(`${route}\n${JSON.stringify(req.params ?? {})}\n`);
	const body = req.body;
	if (Buffer.isBuffer(body)) {
		const boundary = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(
			req.headers["content-type"] ?? "",
		);
		const mark = boundary?.[1] ?? boundary?.[2];
		hash.update("multipart\n");
		if (mark === undefined) hash.update(body);
		else
			for (const [i, piece] of splitBuffer(body, Buffer.from(mark)).entries()) {
				if (i > 0) hash.update("\u0000boundary\u0000");
				hash.update(piece);
			}
	} else {
		hash.update(`json\n${JSON.stringify(body ?? null)}`);
	}
	return hash.digest("hex");
}

function splitBuffer(buffer: Buffer, mark: Buffer): Buffer[] {
	const pieces: Buffer[] = [];
	let from = 0;
	for (;;) {
		const at = buffer.indexOf(mark, from);
		if (at === -1) break;
		pieces.push(buffer.subarray(from, at));
		from = at + mark.length;
	}
	pieces.push(buffer.subarray(from));
	return pieces;
}

const routeName = (req: FastifyRequest) =>
	`${req.method} ${req.routeOptions.url ?? ""}`;

/** Registers the replay hooks first (so they cover every route of the scope) and the field routes. */
export function registerField(app: FastifyInstance, ctx: PhoneContext): void {
	const { services } = ctx;
	// Built here, not at load: app.ts (which names PREFIX) imports this module.
	const replayable = new Set(
		REPLAYABLE_ROUTES.map((r) => r.replace(" /", ` ${PREFIX}/`)),
	);

	app.addHook("preHandler", async (req, reply) => {
		const raw = req.headers["idempotency-key"];
		if (raw === undefined) return;
		const route = routeName(req);
		if (typeof raw !== "string" || !IDEMPOTENCY_KEY.test(raw))
			return send(
				reply,
				400,
				"bad_request",
				"The Idempotency-Key must be 16 to 64 letters, digits, - or _.",
			);
		if (!replayable.has(route))
			return send(
				reply,
				400,
				"not_replayable",
				"This action is never sent again from a queue. Do it while connected.",
			);
		const device = req.device;
		if (device === undefined)
			return send(
				reply,
				401,
				"unpaired",
				"This phone is not paired. Pair it again from the computer.",
			);
		const claim = await claimKey(services, {
			device_id: device.id,
			key: raw,
			route,
			request_sha256: requestFingerprint(req, route),
		});
		switch (claim.kind) {
			case "claimed":
				req.idempotency = { device_id: device.id, key: raw };
				return;
			case "replay":
				reply.header("idempotent-replay", "true");
				return reply
					.code(claim.status)
					.type("application/json; charset=utf-8")
					.send(claim.body);
			case "reused":
				return send(
					reply,
					422,
					"key_reused",
					"This key was already used for something else. Nothing was done.",
				);
			case "in_progress":
				reply.header("retry-after", "5");
				return send(
					reply,
					409,
					"in_progress",
					"This is still being saved. Try again in a moment.",
				);
			case "unsure":
				return send(
					reply,
					409,
					"unsure",
					"The computer stopped while saving this, so it can't tell whether it was saved. Look, and do it again if it's missing.",
				);
		}
	});

	app.addHook("onSend", async (req, reply, payload) => {
		const claimed = req.idempotency;
		if (claimed === undefined) return payload;
		req.idempotency = undefined;
		try {
			await finishKey(services, {
				device_id: claimed.device_id,
				key: claimed.key,
				...(claimed.written === undefined ? {} : { written: claimed.written }),
				status: reply.statusCode,
				body: replayRecord(payload),
			});
		} catch (error) {
			// The claim stays "running": a retry is told the computer is unsure, never done twice.
			ctx.logger?.error(
				{
					event: "phone_api_idempotency_failed",
					route: routeName(req),
					error_class:
						error instanceof Error ? error.constructor.name : typeof error,
					request_id: req.id,
				},
				"phone API could not record a replay key",
			);
		}
		return payload;
	});

	app.get<{ Params: { id: string } }>("/jobs/:id/notes", async (req) => ({
		notes: (await jobNotes(services, req.params.id)).map(noteShape),
	}));

	app.post<{ Params: { id: string } }>(
		"/jobs/:id/notes",
		async (req, reply: FastifyReply) => {
			const body = noteBody.safeParse(req.body);
			if (!body.success)
				return send(
					reply,
					400,
					"bad_request",
					`Send the note's words (1 to ${JOB_NOTE_MAX} characters), and typed or voice.`,
				);
			const done = await addJobNote(services, {
				job_id: req.params.id,
				body: body.data.text,
				source: body.data.source,
				device_id: req.device?.id ?? null,
			});
			// Ids and the time only: this answer may be kept for a replay, and the words are personal.
			if (done.ok)
				return reply.code(201).send({
					note_id: done.value.id,
					job_id: done.value.job_id,
					at: iso(done.value.created_at),
				});
			switch (done.code) {
				case "not_found":
					return send(reply, 404, "not_found", "There is no such job.");
				case "bad_words":
					return send(
						reply,
						422,
						"bad_words",
						"A card number or a control character is never kept. Change the words.",
					);
				default:
					return send(
						reply,
						422,
						"bad_words",
						`A note is 1 to ${JOB_NOTE_MAX} characters.`,
					);
			}
		},
	);
}

/**
 * Answer fields that carry words the owner or a customer wrote (a draft's text, a caption, a note).
 * The replay record keeps none of them, so it holds no personal words for its seven days; a replayed
 * answer is the first one without these fields.
 */
export const WORD_FIELDS = [
	"body",
	"text",
	"caption",
	"words",
	"owner_words",
] as const;

/** What the replay record keeps of an answer: the JSON with the word fields left out. */
export function replayRecord(payload: unknown): string {
	if (typeof payload !== "string") return JSON.stringify({ done: true });
	let parsed: unknown;
	try {
		parsed = JSON.parse(payload);
	} catch {
		return JSON.stringify({ done: true });
	}
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
		return JSON.stringify({ done: true });
	const kept: Record<string, unknown> = { ...parsed };
	for (const field of WORD_FIELDS) delete kept[field];
	return JSON.stringify(kept);
}

const noteShape = (n: {
	id: string;
	job_id: string;
	body: string;
	source: string;
	created_at: Date;
}) => ({
	id: n.id,
	job_id: n.job_id,
	text: n.body,
	source: n.source,
	at: iso(n.created_at),
});
