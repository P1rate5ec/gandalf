import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { PAYMENT_METHODS } from "../../domain/office/vocabulary.js";
import { officeLedgerDecimal } from "../../domain/pricing/index.js";
import type { OwnerResult } from "../../services/follow_ups/owner_common.js";
import {
	getEstimate,
	listEstimates,
} from "../../services/office/estimate_views.js";
import { sendEstimate, stepEstimate } from "../../services/office/estimates.js";
import {
	getInvoice,
	issueInvoice,
	listInvoices,
	recordPayment,
	setInvoiceDisputed,
	voidInvoice,
} from "../../services/office/invoices.js";
import {
	leadWonSuggestion,
	markLeadWon,
} from "../../services/office/lead_won.js";
import type { PricedLine } from "../../services/office/lines.js";
import { CHANNELS } from "../../services/office/messages.js";
import {
	addPhoto as addJobPhoto,
	photosOfJob,
	readPhoto as readJobPhoto,
} from "../../services/office/photos.js";
import { settleAnswers } from "../../services/office/quote_answers.js";
import { closeCancelledPages } from "../../services/payments/close_pages.js";
import {
	createPayLink,
	markOnlinePaymentsSeen,
	type PayLinkView,
	payLinkOf,
} from "../../services/payments/pay_links.js";
import { settlePaymentEvents } from "../../services/payments/settle.js";
import { type PhoneContext, send } from "./app.js";
import { noteWritten } from "./routes_field.js";
import { formOf, sendPhoto } from "./routes_v2_stock.js";
import {
	clean,
	cleanOrNull,
	iso,
	isoOrNull,
	money,
	moneyOrNull,
} from "./shapes.js";

/*
 * v2, the office: estimates and invoices, and the office actions that already exist for them.
 * Every action that moves money or sends a document is `needs_face_id` in the contract; the
 * server decides by what the phone saw (number, version, total in minor units): a document that
 * says something else by now is refused with `changed`, and nothing is done.
 */

const minor = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const seenEstimate = {
	version: z.number().int().min(1),
	total_minor: minor,
	number: z.number().int(),
};
const seenInvoice = { total_minor: minor, number: z.number().int() };
const estimateSend = z.strictObject({
	...seenEstimate,
	channel: z.enum(CHANNELS),
	by_owner: z.boolean().default(false),
});
const estimateStep = z.strictObject({
	...seenEstimate,
	to: z.enum(["approved", "accepted", "declined", "expired"]),
});
const invoiceIssue = z.strictObject({
	...seenInvoice,
	due_on: z.iso.date(),
	channel: z.enum(CHANNELS),
	by_owner: z.boolean().default(false),
});
const invoicePayment = z.strictObject({
	...seenInvoice,
	amount: z.strictObject({
		minor: z.number().int().min(1).max(99_999_999_99),
		currency: z.string().regex(/^[A-Z]{3}$/),
	}),
	method: z.enum(PAYMENT_METHODS),
	received_on: z.iso.date(),
});
const invoiceVoid = z.strictObject(seenInvoice);
/** D-181: what the owner saw (number, total, what was still owed); the link is for exactly that. */
const invoicePayLink = z.strictObject({
	...seenInvoice,
	balance_minor: minor,
	channel: z.enum(["sms", "email"]),
});
const invoiceDispute = z.strictObject({ disputed: z.boolean() });

const line = (l: PricedLine, currency: string) => ({
	description: clean(l.description),
	unit: l.unit,
	quantity: l.quantity,
	unit_price: money(l.unit_minor, currency),
	amount: money(l.amount_minor, currency),
});

/** An office result as the contract answers it. */
function answer(
	reply: FastifyReply,
	result: OwnerResult<unknown>,
	ok: Record<string, unknown>,
) {
	if (result.ok) return ok;
	const { code, message } = result.error;
	if (code === "not_found") return send(reply, 404, "not_found", message);
	if (code === "not_allowed" && /changed|not this|since/i.test(message))
		return send(reply, 409, "changed", message);
	return send(reply, code === "invalid_input" ? 422 : 409, code, message);
}

/** The invoice's pay link as the contract shows it (D-181); `available`: a provider is set up. */
function payLinkShape(view: PayLinkView, available: boolean) {
	return {
		state: view.state,
		available,
		amount:
			view.amount_minor === null || view.currency === null
				? null
				: money(view.amount_minor, view.currency),
		created_at: isoOrNull(view.created_at),
		expires_at: isoOrNull(view.expires_at),
		settled_at: isoOrNull(view.settled_at),
		seen: view.seen,
	};
}

export function registerV2Office(
	app: FastifyInstance,
	ctx: PhoneContext,
): void {
	const { services } = ctx;
	/** Settles customers' answers first, then reads (D-166). */
	const settled = async <T>(read: () => Promise<T>) => {
		await settleAnswers(services);
		return read();
	};

	// --- job photos: upload from the phone (cleaned first), bytes of one photo ------------------
	app.post<{ Params: { id: string } }>(
		"/jobs/:id/photos",
		async (req, reply) => {
			const form = await formOf(req, ["stage", "caption"]);
			if (form === undefined)
				return send(
					reply,
					400,
					"bad_request",
					"Send one photo, and if you like a stage and a caption.",
				);
			if (ctx.job_photos === undefined) {
				noteWritten(req, "nothing"); // FL-332: Retry works once the folder is set up
				return send(
					reply,
					503,
					"photos_off",
					"There is no job photo folder on the computer.",
				);
			}
			if (form.photo === undefined)
				return send(
					reply,
					422,
					"not_a_photo",
					"The file is not a JPEG, PNG or WebP photo that can be read.",
				);
			const caption = form.fields.caption ?? "";
			if (clean(caption) !== caption)
				return send(reply, 422, "bad_words", "A card number is never kept.");
			const done = await addJobPhoto(services, ctx.job_photos, {
				job_id: req.params.id,
				stage: form.fields.stage ?? "during",
				caption,
				bytes: form.photo.bytes,
			});
			return answer(reply, done, done.ok ? { ...done.value } : {});
		},
	);
	app.get<{ Params: { id: string; photo_id: string } }>(
		"/jobs/:id/photos/:photo_id",
		async (req, reply) => {
			if (ctx.job_photos === undefined)
				return send(
					reply,
					503,
					"photos_off",
					"There is no job photo folder on the computer.",
				);
			// Only a photo of this job, still shown.
			const shown = await photosOfJob(services, req.params.id);
			if (!shown.some((p) => p.id === req.params.photo_id))
				return send(reply, 404, "not_found", "There is no such photo.");
			return sendPhoto(
				reply,
				await readJobPhoto(services, ctx.job_photos, req.params.photo_id),
			);
		},
	);

	app.get("/estimates", async () => ({
		// D-166: customers' answers on estimate links are applied before the list is read.
		estimates: (await settled(() => listEstimates(services))).map((e) => ({
			id: e.id,
			number: e.number,
			version: e.version,
			state: e.state,
			title: clean(e.title),
			contact: cleanOrNull(e.contact_name),
			job_id: e.job_id,
			total: money(e.total_minor, e.currency),
			valid_until: isoOrNull(e.valid_until),
			sent_at: isoOrNull(e.sent_at),
		})),
	}));
	app.get<{ Params: { id: string } }>("/estimates/:id", async (req, reply) => {
		const e = await settled(() => getEstimate(services, req.params.id));
		if (e === undefined)
			return send(reply, 404, "not_found", "There is no such estimate.");
		// FL-273 (D-183): an accepted estimate whose lead is still open offers one tap; nothing is automatic.
		const offer = await leadWonSuggestion(services, e.id);
		return {
			id: e.id,
			number: e.number,
			version: e.version,
			state: e.state,
			title: clean(e.title),
			notes: cleanOrNull(e.notes),
			terms: cleanOrNull(e.terms),
			contact_id: e.contact_id,
			contact: cleanOrNull(e.contact_name),
			job_id: e.job_id,
			subtotal: money(e.subtotal_minor, e.currency),
			tax_status: e.tax_status,
			tax: moneyOrNull(e.tax_minor, e.currency),
			total: money(e.total_minor, e.currency),
			valid_until: isoOrNull(e.valid_until),
			lines: e.lines.map((l) => line(l, e.currency)),
			suggestion:
				offer === null
					? null
					: {
							kind: "mark_lead_won" as const,
							lead_id: offer.lead_id,
							title: "Mark lead won",
							detail:
								"The customer accepted this estimate. The lead is still open.",
						},
		};
	});
	// The owner's one tap (FL-273): the lead of this accepted estimate is won, as the owner.
	app.post<{ Params: { id: string } }>(
		"/estimates/:id/lead-won",
		async (req, reply) => {
			const done = await markLeadWon(services, req.params.id);
			return answer(reply, done, done.ok ? { ...done.value } : {});
		},
	);
	app.post<{ Params: { id: string } }>(
		"/estimates/:id/send",
		async (req, reply) => {
			const body = estimateSend.safeParse(req.body);
			if (!body.success)
				return send(
					reply,
					400,
					"bad_request",
					"Send the channel and the version and total you saw.",
				);
			const done = await sendEstimate(services, {
				estimate_id: req.params.id,
				...body.data,
			});
			return answer(reply, done, done.ok ? { ...done.value } : {});
		},
	);
	app.post<{ Params: { id: string } }>(
		"/estimates/:id/step",
		async (req, reply) => {
			const body = estimateStep.safeParse(req.body);
			if (!body.success)
				return send(
					reply,
					400,
					"bad_request",
					"Send where it goes and the version and total you saw.",
				);
			const done = await stepEstimate(services, {
				estimate_id: req.params.id,
				...body.data,
			});
			return answer(reply, done, done.ok ? { ...done.value } : {});
		},
	);

	app.get("/invoices", async () => ({
		invoices: (await listInvoices(services)).map((i) => ({
			id: i.id,
			number: i.number,
			state: i.state,
			kind: i.kind,
			title: clean(i.title),
			contact: cleanOrNull(i.contact_name),
			job_id: i.job_id,
			total: money(i.total_minor, i.currency),
			balance: money(i.due_minor, i.currency),
			due_at: isoOrNull(i.due_at),
			overdue: i.overdue,
			disputed: i.disputed_at !== null,
		})),
	}));
	app.get<{ Params: { id: string } }>("/invoices/:id", async (req, reply) => {
		// D-182: a provider's events are applied before the invoice is read (never a failure here).
		await settlePaymentEvents(services).catch(() => undefined);
		const i = await getInvoice(services, req.params.id);
		if (i === undefined)
			return send(reply, 404, "not_found", "There is no such invoice.");
		const link = await payLinkOf(services, i.id);
		return {
			id: i.id,
			number: i.number,
			state: i.state,
			kind: i.kind,
			title: clean(i.title),
			contact_id: i.contact_id,
			contact: cleanOrNull(i.contact_name),
			job_id: i.job_id,
			subtotal: money(i.subtotal_minor, i.currency),
			tax_status: i.tax_status,
			tax: moneyOrNull(i.tax_minor, i.currency),
			credited: money(i.credited_minor, i.currency),
			total: money(i.total_minor, i.currency),
			paid: money(i.paid_minor, i.currency),
			balance: money(i.due_minor, i.currency),
			due_at: isoOrNull(i.due_at),
			issued_at: isoOrNull(i.issued_at),
			overdue: i.overdue,
			disputed: i.disputed_at !== null,
			lines: i.lines.map((l) => line(l, i.currency)),
			payments: i.payments.map((p) => ({
				id: p.id,
				amount: money(p.amount_minor, p.currency),
				method: p.method,
				received_at: iso(p.received_at),
				reversed: p.reversed,
				reverses_id: p.reverses_id,
			})),
			pay_link: payLinkShape(link, ctx.payments !== undefined),
		};
	});
	// D-181: a hosted checkout page for what is still owed; its message waits for the owner's yes.
	app.post<{ Params: { id: string } }>(
		"/invoices/:id/pay-link",
		async (req, reply) => {
			const body = invoicePayLink.safeParse(req.body);
			if (!body.success)
				return send(
					reply,
					400,
					"bad_request",
					"Send the number, the total and the balance you saw, and text or email.",
				);
			if (ctx.payments === undefined)
				return send(
					reply,
					409,
					"payments_off",
					"Online payment is not switched on: there is no payment provider set up on the computer.",
				);
			const done = await createPayLink(services, ctx.payments, {
				invoice_id: req.params.id,
				...body.data,
			});
			if (!done.ok && /payment provider/i.test(done.error.message))
				return send(reply, 502, "provider_failed", done.error.message);
			return answer(
				reply,
				done,
				done.ok
					? {
							invoice_id: done.value.invoice_id,
							link_id: done.value.link_id,
							message_id: done.value.message_id,
							amount: money(done.value.amount_minor, done.value.currency),
							expires_at: iso(done.value.expires_at),
						}
					: {},
			);
		},
	);
	app.post<{ Params: { id: string } }>(
		"/invoices/:id/pay-link/seen",
		async (req, reply) => {
			const done = await markOnlinePaymentsSeen(services, req.params.id);
			return answer(reply, done, done.ok ? { ...done.value } : {});
		},
	);
	app.post<{ Params: { id: string } }>(
		"/invoices/:id/issue",
		async (req, reply) => {
			const body = invoiceIssue.safeParse(req.body);
			if (!body.success)
				return send(
					reply,
					400,
					"bad_request",
					"Send the due day, the channel and the total you saw.",
				);
			const done = await issueInvoice(services, {
				invoice_id: req.params.id,
				...body.data,
			});
			return answer(reply, done, done.ok ? { ...done.value } : {});
		},
	);
	app.post<{ Params: { id: string } }>(
		"/invoices/:id/payment",
		async (req, reply) => {
			const body = invoicePayment.safeParse(req.body);
			if (!body.success)
				return send(
					reply,
					400,
					"bad_request",
					"Send the amount in minor units, the way it came, the day, and the total you saw. A card is never recorded.",
				);
			const invoice = await getInvoice(services, req.params.id);
			if (invoice === undefined)
				return send(reply, 404, "not_found", "There is no such invoice.");
			if (
				invoice.total_minor !== body.data.total_minor ||
				body.data.number !== invoice.number
			)
				return send(reply, 409, "changed", "That is not this invoice's total.");
			if (body.data.amount.currency !== invoice.currency)
				return send(
					reply,
					422,
					"invalid_input",
					"The payment is not in the invoice's currency.",
				);
			// Hundredths only, decided in pricing (FL-165); other minor units are refused.
			const amount = officeLedgerDecimal(
				body.data.amount.minor,
				invoice.currency,
			);
			if (amount === undefined)
				return send(
					reply,
					422,
					"unsupported_currency",
					`Payments in ${invoice.currency} are recorded on the computer: the office keeps amounts in hundredths.`,
				);
			const done = await recordPayment(services, {
				invoice_id: req.params.id,
				number: invoice.number,
				amount,
				method: body.data.method,
				received_on: body.data.received_on,
			});
			// FL-411: a pay link the payment cancelled has its page closed at the provider now.
			if (done.ok)
				await closeCancelledPages(services, ctx.payments).catch(
					() => undefined,
				);
			return answer(
				reply,
				done,
				done.ok
					? {
							...done.value,
							due: money(done.value.due_minor, invoice.currency),
						}
					: {},
			);
		},
	);
	app.post<{ Params: { id: string } }>(
		"/invoices/:id/void",
		async (req, reply) => {
			const body = invoiceVoid.safeParse(req.body);
			if (!body.success)
				return send(reply, 400, "bad_request", "Send the total you saw.");
			const done = await voidInvoice(services, {
				invoice_id: req.params.id,
				...body.data,
			});
			if (done.ok)
				await closeCancelledPages(services, ctx.payments).catch(
					() => undefined,
				);
			return answer(reply, done, done.ok ? { ...done.value } : {});
		},
	);
	app.post<{ Params: { id: string } }>(
		"/invoices/:id/dispute",
		async (req, reply) => {
			const body = invoiceDispute.safeParse(req.body);
			if (!body.success)
				return send(reply, 400, "bad_request", "Say true or false.");
			const done = await setInvoiceDisputed(services, {
				invoice_id: req.params.id,
				disputed: body.data.disputed,
			});
			return answer(reply, done, done.ok ? { ...done.value } : {});
		},
	);
}
