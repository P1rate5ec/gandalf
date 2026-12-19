import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { leadSourceWords } from "../../domain/lead/source.js";
import { simulateFunction } from "../../services/follow_ups/board.js";
import { runFollowUps } from "../../services/follow_ups/run.js";
import {
	getCallView,
	listAppointmentRows,
	listLeadRows,
	listTaskRows,
} from "../../services/inspection.js";
import {
	completeOwnerTask,
	draftMessage,
} from "../../services/owner/crm_acts.js";
import {
	acknowledgeOwnerAlert,
	listOwnerAlerts,
} from "../../services/owner/owner_alerts.js";
import { editContact } from "../../services/owner/phone_acts.js";
import {
	callList,
	contactList,
	contactThread,
	jobReads,
} from "../../services/owner/phone_reads.js";
import { callLines } from "../../services/owner_day/briefing.js";
import { listUnanswered } from "../../services/owner_day/unanswered.js";
import { type PhoneContext, send } from "./app.js";
import { messageNow } from "./approvals.js";
import { registerRecurring } from "./routes_recurring.js";
import { callSpam, registerSpam } from "./routes_spam.js";
import { jobSummary } from "./routes_v1.js";
import { registerV2Office } from "./routes_v2_office.js";
import { registerV2Stock } from "./routes_v2_stock.js";
import { numberParam, sha } from "./schemas.js";
import { clean, cleanOrNull, iso, isoOrNull } from "./shapes.js";

/*
 * The v2 routes (docs/mobile/api-contract.md, section "v2"): the records the owner looks at most
 * (calls, contacts, leads, visits, tasks, questions callers asked, alerts), the messages he
 * writes, and trying the automations. The office and the stock desk are in their own files.
 */

const beforeQuery = z.strictObject({ before: z.iso.datetime().optional() });
const searchQuery = z.strictObject({ q: z.string().max(100).optional() });
const contactEdit = z
	.strictObject({
		name: z.string().max(200).optional(),
		notes: z.string().max(4000).optional(),
	})
	.refine((b) => b.name !== undefined || b.notes !== undefined);
const draftBody = z.strictObject({
	channel: z.enum(["sms", "email"]),
	body: z.string().trim().min(1).max(4000),
	// false: the words exactly as typed; otherwise his writing style when it is on (D-155).
	style: z.boolean().optional(),
});
const answerBody = z.strictObject({
	answer: z.string().trim().min(1).max(4000),
});
const closeBody = z.strictObject({
	seen: z.strictObject({ updated_at: z.iso.datetime() }),
});
const changeBody = z.strictObject({
	shown_sha256: sha,
	body: z.string().min(1).max(4000),
});

export function registerV2(app: FastifyInstance, ctx: PhoneContext): void {
	const { services } = ctx;

	// --- calls -----------------------------------------------------------------------------
	app.get("/calls", async (req, reply) => {
		const query = beforeQuery.safeParse(req.query);
		if (!query.success)
			return send(reply, 400, "bad_request", "before must be an ISO time.");
		const rows = await callList(services, {
			limit: 50,
			...(query.data.before === undefined
				? {}
				: { before: new Date(query.data.before) }),
		});
		return {
			calls: rows.map((c) => ({
				id: c.id,
				started_at: iso(c.started_at),
				ended_at: isoOrNull(c.ended_at),
				direction: c.direction === "outbound" ? "out" : "in",
				from: c.from,
				contact_id: c.contact_id,
				contact: cleanOrNull(c.contact),
				urgent: c.urgent,
				simulated: c.simulated,
				end_reason: c.end_reason,
				spam: c.spam_reason,
			})),
			next_before:
				rows.length === 50 ? isoOrNull(rows.at(-1)?.started_at) : null,
		};
	});

	app.get<{ Params: { id: string } }>("/calls/:id", async (req, reply) => {
		const view = await getCallView(services, req.params.id);
		if (!view.ok)
			return send(reply, 404, "not_found", "There is no such call.");
		const { call, turns } = view.value;
		const line = (await callLines(services, 50)).find(
			(l) => l.call_id === call.id,
		);
		return {
			id: call.id,
			started_at: iso(call.startedAt),
			ended_at: isoOrNull(call.endedAt),
			direction: call.direction === "outbound" ? "out" : "in",
			from: call.fromE164,
			contact_id: call.contactId,
			contact: cleanOrNull(view.value.contact_name),
			urgent: call.urgent,
			simulated: call.isSimulated,
			end_reason: call.endReason,
			// D-188: why code screened it as spam (null when not), and whether its number is blocked.
			spam: (await callSpam(ctx, call.id)) ?? null,
			// The call note: what the call left behind, in code's words, and its stored summary.
			note: {
				left: line === undefined ? null : clean(line.line),
				summary: cleanOrNull(call.summary),
				ended: call.endedAt !== null,
			},
			turns: turns
				.filter(
					(t) =>
						t.kind === "speech" &&
						(t.role === "caller" || t.role === "assistant"),
				)
				.map((t) => ({
					role: t.role,
					text: clean(t.text),
					at: iso(t.createdAt),
				})),
		};
	});

	// --- contacts --------------------------------------------------------------------------
	app.get("/contacts", async (req, reply) => {
		const query = searchQuery.safeParse(req.query);
		if (!query.success)
			return send(reply, 400, "bad_request", "The search is too long.");
		return {
			contacts: (await contactList(services, query.data.q)).map((c) => ({
				id: c.id,
				name: cleanOrNull(c.name),
				phone: c.phone,
				email: c.email,
				created_at: iso(c.created_at),
			})),
		};
	});

	const contactView = async (id: string) => {
		const thread = await contactThread(services, id);
		if (thread === undefined) return undefined;
		const [jobs, calls] = await Promise.all([
			jobReads(services, { contact_id: id }),
			callList(services, { contact_id: id, limit: 20 }),
		]);
		const { contact } = thread;
		return {
			id: contact.id,
			name: cleanOrNull(contact.name),
			phone: contact.phone,
			email: contact.email,
			address: cleanOrNull(contact.address),
			notes: cleanOrNull(contact.notes),
			jobs: jobs.map(jobSummary),
			calls: calls.map((c) => ({
				id: c.id,
				started_at: iso(c.started_at),
				urgent: c.urgent,
			})),
		};
	};
	app.get<{ Params: { id: string } }>("/contacts/:id", async (req, reply) => {
		const view = await contactView(req.params.id);
		return view ?? send(reply, 404, "not_found", "There is no such contact.");
	});
	app.post<{ Params: { id: string } }>("/contacts/:id", async (req, reply) => {
		const body = contactEdit.safeParse(req.body);
		if (!body.success)
			return send(reply, 400, "bad_request", "Send a name or notes.");
		const done = await editContact(services, {
			contact_id: req.params.id,
			...(body.data.name === undefined ? {} : { name: body.data.name }),
			...(body.data.notes === undefined ? {} : { notes: body.data.notes }),
		});
		if (!done.ok)
			return done.error.code === "not_found"
				? send(reply, 404, "not_found", "There is no such contact.")
				: send(
						reply,
						422,
						"bad_words",
						"These words cannot be kept: too long, control characters, or a card number.",
					);
		return contactView(req.params.id);
	});

	// --- leads, visits, tasks, questions, alerts ------------------------------------------
	app.get("/leads", async () => ({
		leads: (await listLeadRows(services)).map((l) => ({
			id: l.id,
			created_at: iso(l.created_at),
			kind: l.kind,
			status: l.status,
			contact: cleanOrNull(l.contact_name),
			job_type: cleanOrNull(l.job_type),
			where: cleanOrNull(l.location_text),
			when: cleanOrNull(l.timing_text),
			budget: cleanOrNull(l.budget_text),
			details: cleanOrNull(l.details),
			verified: l.is_verified,
			call_id: l.call_id,
			// D-187: where it came from, and fixed words for it ("Unknown" when not recorded).
			source: l.source,
			source_words: leadSourceWords(l.source),
		})),
	}));

	app.get("/appointments", async () => ({
		appointments: (await listAppointmentRows(services)).map((a) => ({
			id: a.id,
			starts_at: iso(a.starts_at),
			ends_at: iso(a.ends_at),
			status: a.status,
			what: cleanOrNull(a.purpose),
			contact: cleanOrNull(a.contact_name),
		})),
	}));

	app.get("/tasks", async () => ({
		tasks: (await listTaskRows(services)).map((t) => ({
			id: t.id,
			kind: t.kind,
			status: t.status,
			priority: t.priority,
			title: clean(t.title),
			body: cleanOrNull(t.body),
			created_at: iso(t.created_at),
			updated_at: iso(t.updated_at),
			call_id: t.call_id,
		})),
	}));
	app.post<{ Params: { id: string } }>(
		"/tasks/:id/close",
		async (req, reply) => {
			const body = closeBody.safeParse(req.body);
			if (!body.success)
				return send(
					reply,
					400,
					"bad_request",
					"Send the task's updated_at as it was shown.",
				);
			// The owner himself closes it, after the phone's own check (needs_face_id for urgent
			// ones), and only the version he was shown.
			const done = await completeOwnerTask(services, req.params.id, true, {
				updated_at: new Date(body.data.seen.updated_at),
			});
			if (done.ok) return { closed: true };
			switch (done.error.code) {
				case "not_found":
					return send(reply, 404, "not_found", "There is no such task.");
				case "changed":
					return send(
						reply,
						409,
						"changed",
						"This task changed since it was shown. Look again.",
					);
				default:
					return send(reply, 409, "not_open", "This task is not open.");
			}
		},
	);

	app.get("/unanswered", async () => ({
		questions: (await listUnanswered(services)).map((q) => ({
			id: q.id,
			kind: q.kind,
			label: clean(q.label),
			count: q.count,
			first_at: iso(q.first_at),
			last_at: iso(q.last_at),
			example_call_id: q.example_call_id,
		})),
	}));

	app.get("/alerts", async () => ({
		alerts: (await listOwnerAlerts(services, { unacknowledged: false })).map(
			(a) => ({
				id: a.id,
				kind: a.kind,
				// Queued here; this system sends none of them itself.
				status: a.status,
				call_id: a.callId,
				task_id: a.taskId,
				at: iso(a.createdAt),
				acknowledged_at: isoOrNull(a.acknowledgedAt),
			}),
		),
	}));
	app.post<{ Params: { id: string } }>(
		"/alerts/:id/ack",
		async (req, reply) => {
			const done = await acknowledgeOwnerAlert(services, {
				alert_id: req.params.id,
				by: "owner",
			});
			return done.ok
				? { acknowledged: true, first: done.value.first }
				: send(reply, 404, "not_found", "There is no such alert.");
		},
	);

	// --- messages the owner writes ---------------------------------------------------------
	app.post<{ Params: { contact_id: string } }>(
		"/inbox/:contact_id/draft",
		async (req, reply) => {
			const body = draftBody.safeParse(req.body);
			if (!body.success)
				return send(
					reply,
					400,
					"bad_request",
					"Say sms or email, and 1 to 4000 characters.",
				);
			if (clean(body.data.body) !== body.data.body)
				return send(
					reply,
					422,
					"bad_words",
					"A card number is never written in a message.",
				);
			const made = await draftMessage(services, {
				contact_id: req.params.contact_id,
				channel: body.data.channel,
				body: body.data.body,
				idempotency_key: `phone:${services.ids.uuid()}`,
				...(body.data.style === undefined ? {} : { style: body.data.style }),
			});
			if (!made.ok)
				return made.error.code === "not_found"
					? send(reply, 404, "not_found", "There is no such contact.")
					: send(
							reply,
							422,
							"no_address",
							`This contact has no ${body.data.channel === "sms" ? "number" : "email"}.`,
						);
			// It waits for the owner's yes like any other: GET /approvals, kind "message".
			return {
				approval_id: `message:${made.value.message_id}`,
				state: "awaiting_approval",
				// The words that wait (the style section): what he approves is exactly these.
				body: clean(made.value.body),
				styled: made.value.body !== body.data.body,
			};
		},
	);

	app.post<{ Params: { id: string } }>(
		"/messages/:id/change",
		async (req, reply) => {
			const body = changeBody.safeParse(req.body);
			if (!body.success)
				return send(
					reply,
					400,
					"bad_request",
					"Send the new words and the hash of what you saw.",
				);
			if (ctx.messages === undefined)
				return send(
					reply,
					503,
					"unavailable",
					"Messages cannot be changed now.",
				);
			const now = await messageNow(ctx, req.params.id);
			if (now === undefined)
				return send(reply, 404, "not_found", "No such message waits.");
			if (now.payload_sha256 !== body.data.shown_sha256)
				return { outcome: "changed" };
			const done = await ctx.messages.change({
				message_id: req.params.id,
				content_sha256: now.content_sha256,
				body: body.data.body,
			});
			if (done.ok)
				return {
					outcome: "changed_words",
					approval_id: `message:${req.params.id}`,
				};
			switch (done.error.code) {
				case "bad_words":
					return send(
						reply,
						422,
						"bad_words",
						"These words cannot be used: 1 to 4000 characters, no card number.",
					);
				case "has_document":
					return send(
						reply,
						409,
						"has_document",
						"This message carries a document: make a new version of it.",
					);
				case "holds_card":
					// FL-340: new words cannot mend an address or a name that may hold a card number.
					return send(
						reply,
						409,
						"holds_card",
						"Its address or the person's name may hold a card number. Decline it.",
					);
				case "not_found":
				case "not_waiting":
					return send(reply, 404, "not_found", "No such message waits.");
				default:
					return { outcome: "changed" };
			}
		},
	);

	// --- the assistant's questions to the owner ---------------------------------------------
	app.get("/ask/questions", async () => ({
		questions: (await ctx.surface.questions()).map((q) => ({
			id: q.id,
			from: clean(q.run),
			question: clean(q.question),
		})),
	}));
	app.post<{ Params: { id: string } }>(
		"/ask/questions/:id",
		async (req, reply) => {
			const body = answerBody.safeParse(req.body);
			if (!body.success)
				return send(
					reply,
					400,
					"bad_request",
					"Type an answer, up to 4000 characters.",
				);
			if (clean(body.data.answer) !== body.data.answer)
				return send(
					reply,
					422,
					"bad_words",
					"A card number is never given to the assistant.",
				);
			const done = await ctx.surface.answer({
				question_id: req.params.id,
				answer: body.data.answer,
				via: "owner_phone",
			});
			return done.ok
				? { answered: true }
				: send(
						reply,
						done.code === "not_found" ? 404 : 409,
						done.code,
						"This question is not waiting.",
					);
		},
	);

	// --- automations: try one, or run them all, into the SIMULATED outbox ------------------
	app.post<{ Params: { number: string } }>(
		"/automations/:number/try",
		async (req, reply) => {
			const params = numberParam.safeParse(req.params);
			if (!params.success)
				return send(reply, 404, "not_found", "There is no such automation.");
			const done = await simulateFunction(services, {
				function_number: params.data.number,
			});
			if (!done.ok)
				return done.error.code === "not_found"
					? send(reply, 404, "not_found", done.error.message)
					: send(reply, 409, "refused", done.error.message);
			return {
				simulated: done.value.sent,
				awaiting_approval: done.value.awaiting,
				owner_tasks: done.value.tasks,
				note: "Into the simulated outbox: nothing was sent.",
			};
		},
	);
	app.post("/automations/run", async () => {
		const report = await runFollowUps(services, { now: services.clock.now() });
		return {
			simulated: report.totals.sent,
			awaiting_approval: report.totals.awaiting_approval,
			skipped: report.totals.skipped,
			failed: report.totals.failed,
			note: "Into the simulated outbox: nothing was sent.",
		};
	});

	registerV2Office(app, ctx);
	registerV2Stock(app, ctx);
	registerRecurring(app, ctx);
	registerSpam(app, ctx);
}
