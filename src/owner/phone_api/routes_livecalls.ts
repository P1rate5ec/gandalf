import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { LIVE_LINE_MAX_CHARS } from "../../db/schema.js";
import {
	askCallback,
	askHold,
	askSay,
	LIVE_WORDS,
	type LiveCallSummary,
	type LiveCallView,
	type LiveRefusal,
	listLiveCalls,
	liveCallView,
} from "../../services/office/live_feed.js";
import {
	replyByText,
	saveTextBackWords,
	setTextBack,
	textBackView,
} from "../../services/owner/text_back.js";
import { type PhoneContext, send } from "./app.js";
import { clean, iso, isoOrNull } from "./shapes.js";

/*
 * Section "livecalls" of docs/mobile/api-contract.md (D-165): the live call feed and the owner's
 * word into a call or chat, missed-call text-back, and a reply by text from a thread. Everything
 * is the owner's world; a request reaches a live call only as a row the brain reads at its next
 * turn (src/services/office/live_feed.ts), never by calling it.
 */

const afterQuery = z.strictObject({
	after: z.coerce.number().int().min(0).max(1_000_000).optional(),
});
const sayBody = z.strictObject({
	text: z
		.string()
		.min(1)
		.max(LIVE_LINE_MAX_CHARS * 2),
});
const textBackBody = z
	.strictObject({
		on: z.boolean().optional(),
		sending: z.enum(["owner_approves_each", "automatic"]).optional(),
	})
	.refine((b) => b.on !== undefined || b.sending !== undefined);
const wordsBody = z.strictObject({ body: z.string().min(1).max(1000) });
const replyBody = z.strictObject({
	body: z.string().trim().min(1).max(1000),
});

function summaryShape(c: LiveCallSummary) {
	return {
		id: c.id,
		channel: c.channel,
		started_at: iso(c.started_at),
		last_at: iso(c.last_at),
		from: c.from,
		contact_id: c.contact_id,
		contact: c.contact === null ? null : clean(c.contact),
		urgent: c.urgent,
		simulated: c.simulated,
		intent: clean(c.intent),
		taken_over: c.taken_over,
	};
}

function viewShape(v: LiveCallView) {
	return {
		...summaryShape(v),
		live: v.live,
		ended_at: isoOrNull(v.ended_at),
		intent_lines: v.intent_lines.map(clean),
		turns: v.turns.map((t) => ({
			seq: t.seq,
			role: t.role,
			text: clean(t.text),
			at: iso(t.at),
		})),
		last_seq: v.last_seq,
		requests: v.requests.map((r) => ({
			id: r.id,
			kind: r.kind,
			text: r.text === null ? null : clean(r.text),
			at: iso(r.at),
			state: r.state,
			reason: r.reason,
			reason_words: r.reason === null ? null : (LIVE_WORDS[r.reason] ?? null),
		})),
		can: v.can,
	};
}

const REFUSAL_STATUS: Readonly<Record<LiveRefusal["code"], number>> = {
	not_found: 404,
	not_live: 409,
	not_chat: 409,
	no_number: 409,
	already_asked: 409,
	not_held: 409,
	bad_words: 422,
};

export function registerLiveCalls(
	app: FastifyInstance,
	ctx: PhoneContext,
): void {
	const { services } = ctx;
	const refused = (reply: Parameters<typeof send>[0], refusal: LiveRefusal) => {
		const code = refusal.code === "bad_words" ? refusal.reason : refusal.code;
		return reply.code(REFUSAL_STATUS[refusal.code]).send({
			error: refusal.code,
			...(refusal.code === "bad_words" ? { reason: refusal.reason } : {}),
			message: LIVE_WORDS[code] ?? "That can't be done now.",
		});
	};

	// --- the live feed -----------------------------------------------------------------------
	app.get("/live", async () => ({
		calls: (await listLiveCalls(services)).map(summaryShape),
	}));

	app.get<{ Params: { id: string } }>("/live/:id", async (req, reply) => {
		const query = afterQuery.safeParse(req.query);
		if (!query.success)
			return send(reply, 400, "bad_request", "after must be a turn number.");
		const view = await liveCallView(services, req.params.id, query.data.after);
		return view === undefined
			? send(reply, 404, "not_found", "There is no such call.")
			: viewShape(view);
	});

	app.post<{ Params: { id: string } }>(
		"/live/:id/callback",
		async (req, reply) => {
			const done = await askCallback(services, req.params.id, "owner_phone");
			return done.ok
				? {
						request_id: done.value.request_id,
						task_id: done.value.task_id,
						state: "waiting",
					}
				: refused(reply, done.error);
		},
	);

	app.post<{ Params: { id: string } }>("/live/:id/say", async (req, reply) => {
		const body = sayBody.safeParse(req.body);
		if (!body.success)
			return send(
				reply,
				400,
				"bad_request",
				`Send a line of 1 to ${LIVE_LINE_MAX_CHARS} characters.`,
			);
		const done = await askSay(
			services,
			req.params.id,
			body.data.text,
			"owner_phone",
		);
		return done.ok
			? { request_id: done.value.request_id, state: "waiting" }
			: refused(reply, done.error);
	});

	for (const [path, kind] of [
		["take-over", "take_over"],
		["hand-back", "hand_back"],
	] as const)
		app.post<{ Params: { id: string } }>(
			`/live/:id/${path}`,
			async (req, reply) => {
				const done = await askHold(
					services,
					req.params.id,
					kind,
					"owner_phone",
				);
				return done.ok
					? { request_id: done.value.request_id, state: "waiting" }
					: refused(reply, done.error);
			},
		);

	// --- missed-call text-back ---------------------------------------------------------------
	app.get("/text-back", async () => textBackView(services));

	app.post("/text-back", async (req, reply) => {
		const body = textBackBody.safeParse(req.body);
		if (!body.success)
			return send(
				reply,
				400,
				"bad_request",
				"Say on or off, or how it sends: owner_approves_each or automatic.",
			);
		return setTextBack(services, {
			...(body.data.on === undefined ? {} : { on: body.data.on }),
			...(body.data.sending === undefined
				? {}
				: { sending: body.data.sending }),
		});
	});

	app.post("/text-back/words", async (req, reply) => {
		const body = wordsBody.safeParse(req.body);
		if (!body.success)
			return send(
				reply,
				400,
				"bad_request",
				"Send the words, 1 to 1000 characters.",
			);
		if (clean(body.data.body) !== body.data.body)
			return send(
				reply,
				422,
				"bad_words",
				"A card number is never written in a message.",
			);
		const saved = await saveTextBackWords(services, body.data.body);
		if (saved.ok) return saved.value;
		return saved.error.code === "bad_words"
			? reply.code(422).send({
					error: "bad_words",
					problems: saved.error.problems,
					message: saved.error.words,
				})
			: send(reply, 409, "not_saved", saved.error.words);
	});

	// --- reply by text from a thread -------------------------------------------------------
	app.post<{ Params: { contact_id: string } }>(
		"/inbox/:contact_id/reply",
		async (req, reply) => {
			const body = replyBody.safeParse(req.body);
			if (!body.success)
				return send(reply, 400, "bad_request", "Write 1 to 1000 characters.");
			if (clean(body.data.body) !== body.data.body)
				return send(
					reply,
					422,
					"bad_words",
					"A card number is never written in a message.",
				);
			const made = await replyByText(services, {
				contact_id: req.params.contact_id,
				body: body.data.body,
				idempotency_key: `phone_reply:${services.ids.uuid()}`,
			});
			if (made.ok)
				return {
					approval_id: `message:${made.value.message_id}`,
					state: "awaiting_approval",
					body: clean(made.value.body),
					in_reply_to: made.value.in_reply_to,
				};
			switch (made.error.code) {
				case "not_found":
					return send(reply, 404, "not_found", "There is no such contact.");
				case "no_number":
					return send(reply, 422, "no_address", "This contact has no number.");
				case "nothing_to_reply_to":
					return send(
						reply,
						409,
						"nothing_to_reply_to",
						"They haven't texted. Use Write a message instead.",
					);
				case "opted_out":
					return send(
						reply,
						409,
						"opted_out",
						"They replied STOP, so no text goes to them. Call them instead.",
					);
				case "opt_out_unknown":
					return send(
						reply,
						503,
						"opt_out_unknown",
						"The computer can't tell right now whether they said STOP, so nothing was drafted. Try again.",
					);
			}
		},
	);
}
