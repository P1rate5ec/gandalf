import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { EstimateDrafter } from "../../adapters/estimate_drafter/port.js";
import type { OwnerResult } from "../../services/follow_ups/owner_common.js";
import { getEstimate } from "../../services/office/estimate_views.js";
import {
	type AnswerView,
	listAnswers,
	markAnswersSeen,
	settleAnswers,
} from "../../services/office/quote_answers.js";
import {
	builderLines,
	createQuote,
	priceBookForPhone,
	priceBuilderLines,
	reviseQuote,
	subjectsOf,
} from "../../services/office/quote_builder.js";
import { draftFromWords } from "../../services/office/quote_draft.js";
import { estimateLinkFor } from "../../services/office/quote_links.js";
import {
	archiveTemplate,
	type DraftLine,
	getTemplate,
	linesOfEstimate,
	listTemplates,
	resolveLines,
	saveTemplateFromEstimate,
} from "../../services/office/quote_templates.js";
import { customerEstimate } from "../../services/quotes/customer_view.js";
import { type PhoneContext, send } from "./app.js";
import {
	clean,
	cleanOrNull,
	iso,
	isoOrNull,
	money,
	moneyOrNull,
} from "./shapes.js";

/*
 * Lane quotes (D-166): the "quotes" section of the contract (docs/mobile/api-contract.md). Build an
 * estimate on the phone from the price book, with templates and "Draft it for me", preview what the
 * customer will see, and read the customers' answers from the estimate link. Every total is the
 * computer's (src/services/office/lines.ts, src/domain/pricing); approving and sending stay the
 * existing `/estimates/:id/step` and `/estimates/:id/send`, behind Face ID on the phone.
 */

const subject = z.string().uuid().nullable().default(null);
const newQuote = z.strictObject({
	contact_id: z.string().uuid(),
	lead_id: subject,
	job_id: subject,
	product_request_id: subject,
	title: z.string().max(200),
	notes: z.string().max(2000).default(""),
	terms: z.string().max(4000).default(""),
	valid_until: z.union([z.literal(""), z.iso.date()]).default(""),
	lines: builderLines,
});
const revision = z.strictObject({
	version: z.number().int().min(1),
	title: z.string().max(200),
	notes: z.string().max(2000).default(""),
	terms: z.string().max(4000).default(""),
	valid_until: z.union([z.literal(""), z.iso.date()]).default(""),
	lines: builderLines,
	reopen: z.boolean().default(false),
});
const pricing = z.strictObject({ lines: builderLines });
const newTemplate = z.strictObject({
	estimate_id: z.string().uuid(),
	name: z.string().min(1).max(80),
});
const drafting = z.strictObject({ words: z.string().min(1).max(2000) });
const seenAnswers = z.strictObject({
	ids: z.array(z.string().uuid()).min(1).max(100),
});

/** An office result as the contract answers it. */
function answer(
	reply: FastifyReply,
	result: OwnerResult<unknown>,
	ok: () => Record<string, unknown>,
) {
	if (result.ok) return ok();
	const { code, message } = result.error;
	if (code === "not_found") return send(reply, 404, "not_found", message);
	if (code === "not_allowed" && /changed|since/i.test(message))
		return send(reply, 409, "changed", message);
	return send(reply, code === "invalid_input" ? 422 : 409, code, message);
}

const draftLine = (l: DraftLine, currency: string | undefined) => ({
	item_code: l.item_code,
	description: clean(l.description),
	quantity: l.quantity,
	unit: l.unit,
	unit_price_minor: l.unit_price_minor,
	book_price: moneyOrNull(l.book_price_minor, currency),
	markup_bps: l.markup_bps,
	tax_class: l.tax_class,
	status: l.status,
	note: l.note,
});

const answerShape = (a: AnswerView) => ({
	id: a.id,
	estimate_id: a.estimate_id,
	estimate_number: a.estimate_number,
	estimate_title: clean(a.estimate_title),
	version: a.version,
	kind: a.kind,
	signer_name: cleanOrNull(a.signer_name),
	question: cleanOrNull(a.question),
	answered_at: iso(a.answered_at),
	outcome: a.outcome,
	detail: a.detail,
	seen: a.seen,
});

const DRAFT_WORDS: Record<string, [number, string, string]> = {
	drafter_off: [
		503,
		"drafter_off",
		"Drafting help is off on the computer. Build the estimate from the price book.",
	],
	no_price_book: [
		409,
		"no_price_book",
		"The price book is empty. Add your prices on the computer first; nothing is ever priced by guess.",
	],
	bad_words: [422, "bad_words", "Describe the job in 3 to 2000 characters."],
	timeout: [
		504,
		"draft_failed",
		"The drafting help took too long. Try again, or build it by hand.",
	],
	aborted: [504, "draft_failed", "The drafting help was stopped. Try again."],
	provider_error: [
		502,
		"draft_failed",
		"The drafting help could not be reached. Try again, or build it by hand.",
	],
	bad_answer: [
		502,
		"draft_failed",
		"The drafting help gave an answer that could not be used. Try again, or build it by hand.",
	],
};

export function registerQuotes(
	app: FastifyInstance,
	ctx: PhoneContext & { drafter?: EstimateDrafter | undefined },
): void {
	const { services } = ctx;
	const currency = () => services.config.locale.currency;

	app.get<{ Querystring: { q?: string } }>(
		"/quotes/price-book",
		async (req) => {
			const q = typeof req.query.q === "string" ? req.query.q : "";
			const items = await priceBookForPhone(services, q);
			return {
				currency: currency(),
				items: items.map((i) => ({
					code: i.code,
					description: clean(i.description),
					unit: i.unit,
					price: money(i.price_minor, i.currency),
					tax_class: i.tax_class,
				})),
			};
		},
	);

	app.get<{ Params: { id: string } }>(
		"/quotes/subjects/:id",
		async (req, reply) => {
			const found = await subjectsOf(services, req.params.id);
			if (found === undefined)
				return send(reply, 404, "not_found", "There is no such contact.");
			return {
				leads: found.leads.map((l) => ({
					id: l.id,
					job_type: cleanOrNull(l.job_type),
					status: l.status,
				})),
				jobs: found.jobs.map((j) => ({
					id: j.id,
					lead_id: j.lead_id,
					job_type: cleanOrNull(j.job_type),
					status: j.status,
				})),
			};
		},
	);

	app.post("/quotes/price", async (req, reply) => {
		const body = pricing.safeParse(req.body);
		if (!body.success)
			return send(reply, 400, "bad_request", "Send 1 to 60 lines.");
		const priced = await priceBuilderLines(services, body.data.lines);
		return answer(reply, priced, () => {
			if (!priced.ok) return {};
			const p = priced.value;
			return {
				lines: p.lines.map((l) => ({
					description: clean(l.description),
					unit: l.unit,
					quantity: l.quantity,
					unit_price: money(l.unit_minor, p.currency),
					markup_bps: l.markup_bps,
					amount: money(l.amount_minor, p.currency),
				})),
				subtotal: money(p.subtotal_minor, p.currency),
				tax_status: p.tax_status,
				tax: moneyOrNull(p.tax_minor, p.currency),
				total: money(p.total_minor, p.currency),
			};
		});
	});

	app.post("/quotes", async (req, reply) => {
		const body = newQuote.safeParse(req.body);
		if (!body.success)
			return send(
				reply,
				400,
				"bad_request",
				"Send the contact, a title and 1 to 60 lines.",
			);
		const made = await createQuote(services, body.data);
		return answer(reply, made, () =>
			made.ok
				? {
						estimate_id: made.value.estimate_id,
						number: made.value.number,
						version: made.value.version,
						total: money(made.value.total_minor, made.value.currency),
						tax_status: made.value.tax_status,
					}
				: {},
		);
	});

	app.post<{ Params: { id: string } }>(
		"/quotes/:id/revise",
		async (req, reply) => {
			const body = revision.safeParse(req.body);
			if (!body.success)
				return send(
					reply,
					400,
					"bad_request",
					"Send the version you saw, a title and 1 to 60 lines.",
				);
			const made = await reviseQuote(services, {
				estimate_id: req.params.id,
				...body.data,
			});
			return answer(reply, made, () =>
				made.ok
					? {
							estimate_id: made.value.estimate_id,
							number: made.value.number,
							version: made.value.version,
							total: money(made.value.total_minor, made.value.currency),
							tax_status: made.value.tax_status,
						}
					: {},
			);
		},
	);

	// The estimate as builder lines, to change it: price book lines at today's price.
	app.get<{ Params: { id: string } }>(
		"/quotes/:id/edit",
		async (req, reply) => {
			const e = await getEstimate(services, req.params.id);
			if (e === undefined)
				return send(reply, 404, "not_found", "There is no such estimate.");
			const lines = await resolveLines(
				services,
				await linesOfEstimate(services, e),
			);
			return {
				estimate_id: e.id,
				number: e.number,
				version: e.version,
				state: e.state,
				contact_id: e.contact_id,
				currency: e.currency,
				title: clean(e.title),
				notes: e.notes === null ? "" : clean(e.notes),
				terms: e.terms === null ? "" : clean(e.terms),
				valid_until: e.valid_until === null ? null : iso(e.valid_until),
				lines: lines.map((l) => draftLine(l, e.currency)),
			};
		},
	);

	// What the customer will see, and the link, once it is out with them.
	app.get<{ Params: { id: string } }>(
		"/quotes/:id/preview",
		async (req, reply) => {
			const e = await getEstimate(services, req.params.id);
			if (e === undefined)
				return send(reply, 404, "not_found", "There is no such estimate.");
			const v = await customerEstimate(
				services.db,
				services.config.business.name,
				e.id,
				e.version,
			);
			if (v === undefined)
				return send(reply, 404, "not_found", "There is no such estimate.");
			const link =
				e.state === "sent"
					? estimateLinkFor(services, {
							id: e.id,
							version: e.version,
							validUntil: e.valid_until,
							versionMadeAt: v.version_made_at,
						})
					: undefined;
			return {
				business: services.config.business.name ?? null,
				number: v.number,
				version: v.version,
				title: clean(v.title),
				notes: cleanOrNull(v.notes),
				terms: cleanOrNull(v.terms),
				lines: v.lines.map((l) => ({
					description: clean(l.description),
					unit: l.unit,
					quantity: l.quantity,
					unit_price: moneyOrNull(l.unit_minor, v.currency),
					amount: money(l.amount_minor, v.currency),
				})),
				subtotal: money(v.subtotal_minor, v.currency),
				tax_status: v.tax_status,
				tax: moneyOrNull(v.tax_minor, v.currency),
				total: money(v.total_minor, v.currency),
				valid_until: isoOrNull(v.valid_until),
				version_hash: v.version_hash,
				link: link ?? null,
				link_state:
					services.estimate_links === undefined
						? "links_off"
						: e.state === "sent"
							? "ready"
							: "not_sent",
			};
		},
	);

	app.get("/quotes/templates", async () => ({
		templates: (await listTemplates(services)).map((t) => ({
			id: t.id,
			name: clean(t.name),
			title: clean(t.title),
			lines: t.lines,
			updated_at: iso(t.updated_at),
		})),
	}));
	app.post("/quotes/templates", async (req, reply) => {
		const body = newTemplate.safeParse(req.body);
		if (!body.success)
			return send(reply, 400, "bad_request", "Send the estimate and a name.");
		const saved = await saveTemplateFromEstimate(services, body.data);
		return answer(reply, saved, () => (saved.ok ? { ...saved.value } : {}));
	});
	app.get<{ Params: { id: string } }>(
		"/quotes/templates/:id",
		async (req, reply) => {
			const t = await getTemplate(services, req.params.id);
			if (t === undefined)
				return send(reply, 404, "not_found", "There is no such template.");
			return {
				id: t.id,
				name: clean(t.name),
				title: clean(t.title),
				terms: t.terms === null ? "" : clean(t.terms),
				lines: t.lines.map((l) => draftLine(l, t.currency)),
			};
		},
	);
	app.post<{ Params: { id: string } }>(
		"/quotes/templates/:id/archive",
		async (req, reply) => {
			const done = await archiveTemplate(services, req.params.id);
			return answer(reply, done, () => (done.ok ? { ...done.value } : {}));
		},
	);

	app.post("/quotes/draft", async (req, reply) => {
		const body = drafting.safeParse(req.body);
		if (!body.success)
			return send(
				reply,
				400,
				"bad_request",
				"Send the words that describe the job.",
			);
		const controller = new AbortController();
		req.raw.once("close", () => {
			if (!req.raw.complete) controller.abort();
		});
		const out = await draftFromWords(
			services,
			ctx.drafter,
			body.data.words,
			controller.signal,
		);
		if (!out.ok) {
			const [status, code, message] = DRAFT_WORDS[out.code] ?? [
				502,
				"draft_failed",
				"The drafting help failed. Build it by hand.",
			];
			return send(reply, status, code, message);
		}
		return {
			title: clean(out.draft.title),
			lines: out.draft.lines.map((l) => draftLine(l, currency())),
			questions: out.draft.questions.map(clean),
			source: out.draft.source,
			note: "A proposal from the price book. Check every line; nothing is saved until you create the estimate.",
		};
	});

	app.get<{ Querystring: { unseen?: string; estimate_id?: string } }>(
		"/quotes/answers",
		async (req) => {
			await settleAnswers(services);
			const { unseen, estimate_id } = req.query;
			const list = await listAnswers(
				services,
				typeof estimate_id === "string"
					? { estimate_id }
					: unseen === "1"
						? { unseen: true }
						: { all: true },
			);
			return { answers: list.map(answerShape) };
		},
	);
	app.post("/quotes/answers/seen", async (req, reply) => {
		const body = seenAnswers.safeParse(req.body);
		if (!body.success)
			return send(reply, 400, "bad_request", "Send the answers' ids.");
		await settleAnswers(services);
		const done = await markAnswersSeen(services, body.data.ids);
		return answer(reply, done, () => (done.ok ? { ...done.value } : {}));
	});
}
