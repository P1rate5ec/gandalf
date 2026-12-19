import { desc, eq, type SQL } from "drizzle-orm";
import { z } from "zod";
import {
	changeOrders,
	contacts,
	estimates,
	invoices,
	jobs,
	payments,
} from "../../db/schema.js";
import {
	canMove,
	INVOICE_EDGES,
	invoiceStateFor,
} from "../../domain/office/machines.js";
import { statesAmount } from "../../domain/office/owner_words.js";
import {
	type InvoiceKind,
	type InvoiceState,
	PAYMENT_METHODS,
	type PAYMENT_RECORDERS,
	type RECORDED_PAYMENT_METHODS,
	type TaxStatus,
} from "../../domain/office/vocabulary.js";
import { invoiceMessage, lineWords } from "../../domain/office/wording.js";
import { parseDecimalMoney } from "../../domain/pricing/index.js";
import { recordAudit } from "../audit.js";
import { inTransaction, isUuid, type ServiceDeps, type Tx } from "../deps.js";
import {
	auditOwner,
	done,
	OWNER,
	type OwnerResult,
	refuse,
} from "../follow_ups/owner_common.js";
import { cancelOpenPayLinks } from "../payments/link_rows.js";
import { endOfDay, wordsOf } from "./days.js";
import { LIVE_FINAL, standsBefore, takenOffBy } from "./invoice_credits.js";
import { type PricedLine, readLines } from "./lines.js";
import {
	type Channel,
	isWritten,
	messageToContact,
	withdrawMessage,
} from "./messages.js";
import {
	NOT_PLAIN,
	type Origin,
	OWNER_PAGE,
	ownerQuotes,
} from "./owner_words.js";
import { undoable } from "./undo.js";

/*
 * The life of an invoice: awaiting release, issued, part paid, paid, void. Overdue is not a state: it is an open
 * invoice whose due day is over. Payments are records the owner makes of money that came in
 * some other way; nothing here takes, moves or asks for money, and no card is ever recorded.
 */

const NONE = () => refuse("not_found", "There is no such invoice.");
type Row = typeof invoices.$inferSelect;

export interface InvoiceView {
	readonly id: string;
	readonly number: number;
	readonly contact_id: string;
	readonly contact_name: string | null;
	readonly job_id: string | null;
	readonly estimate_id: string | null;
	readonly kind: InvoiceKind;
	readonly state: InvoiceState;
	readonly title: string;
	readonly currency: string;
	readonly subtotal_minor: number;
	readonly tax_status: TaxStatus;
	readonly tax_rate_bps: number | null;
	readonly tax_minor: number | null;
	readonly credited_minor: number;
	readonly total_minor: number;
	readonly paid_minor: number;
	/** What is still owed; 0 unless issued and unpaid. */
	readonly due_minor: number;
	readonly due_on: string | null;
	readonly due_at: Date | null;
	readonly issued_at: Date | null;
	readonly overdue: boolean;
	readonly disputed_at: Date | null;
	readonly is_seeded: boolean;
}

export const OWED: readonly InvoiceState[] = ["issued", "part_paid"];

export async function listInvoices(
	deps: ServiceDeps,
	where?: SQL,
	limit = 200,
): Promise<InvoiceView[]> {
	const now = deps.clock.now();
	const rows = await deps.db
		.select({ row: invoices, name: contacts.fullName })
		.from(invoices)
		.innerJoin(contacts, eq(contacts.id, invoices.contactId))
		.where(where)
		.orderBy(desc(invoices.number))
		.limit(limit);
	return rows.map(({ row, name }) => {
		const state = row.state as InvoiceState;
		const owed = OWED.includes(state);
		return {
			id: row.id,
			number: row.number,
			contact_id: row.contactId,
			contact_name: name,
			job_id: row.jobId,
			estimate_id: row.estimateId,
			kind: row.kind as InvoiceKind,
			state,
			title: row.title,
			currency: row.currency,
			subtotal_minor: row.subtotalMinor,
			tax_status: row.taxStatus as TaxStatus,
			tax_rate_bps: row.taxRateBps,
			tax_minor: row.taxMinor,
			credited_minor: row.creditedMinor,
			total_minor: row.totalMinor,
			paid_minor: row.paidMinor,
			due_minor: owed ? row.totalMinor - row.paidMinor : 0,
			due_on: row.dueOn,
			due_at: row.dueAt,
			issued_at: row.issuedAt,
			overdue: owed && row.dueAt !== null && row.dueAt <= now,
			disputed_at: row.disputedAt,
			is_seeded: row.isSeeded,
		};
	});
}

export const invoicesOfJob = (deps: ServiceDeps, job_id: string) =>
	listInvoices(deps, eq(invoices.jobId, job_id));

export interface PaymentRow {
	readonly id: string;
	readonly amount_minor: number;
	readonly currency: string;
	readonly method: string;
	readonly received_at: Date;
	readonly reverses_id: string | null;
	readonly reversed: boolean;
}

export interface InvoiceDetail extends InvoiceView {
	readonly lines: readonly PricedLine[];
	readonly payments: readonly PaymentRow[];
}

export async function getInvoice(
	deps: ServiceDeps,
	id: string,
): Promise<InvoiceDetail | undefined> {
	if (!isUuid(id)) return undefined;
	const [view] = await listInvoices(deps, eq(invoices.id, id), 1);
	if (view === undefined) return undefined;
	const paid = await deps.db
		.select()
		.from(payments)
		.where(eq(payments.invoiceId, id))
		.orderBy(payments.createdAt, payments.id);
	const reversed = new Set(paid.map((p) => p.reversesId));
	return {
		...view,
		lines: await readLines(deps.db, { invoice_id: id }),
		payments: paid.map((p) => ({
			id: p.id,
			amount_minor: p.amountMinor,
			currency: p.currency,
			method: p.method,
			received_at: p.receivedAt,
			reverses_id: p.reversesId,
			reversed: reversed.has(p.id),
		})),
	};
}

export async function lockInvoice(
	tx: Tx,
	id: string,
): Promise<Row | undefined> {
	if (!isUuid(id)) return undefined;
	const [row] = await tx
		.select()
		.from(invoices)
		.where(eq(invoices.id, id))
		.for("update");
	return row;
}

/** What the owner saw when they said yes. */
export interface SeenInvoice {
	readonly invoice_id: string;
	readonly number?: number;
	readonly total_minor: number;
}
const changed = (row: Row, seen: SeenInvoice) =>
	row.totalMinor !== seen.total_minor ||
	(seen.number !== undefined && seen.number !== row.number)
		? refuse("not_allowed", "That is not this invoice's total.")
		: undefined;

/** The job and the estimate a final invoice is drafted under, so the two never pass each other. */
async function lockBasis(tx: Tx, row: Row): Promise<void> {
	if (row.jobId !== null)
		await tx
			.select({ id: jobs.id })
			.from(jobs)
			.where(eq(jobs.id, row.jobId))
			.for("update");
	if (row.estimateId !== null)
		await tx
			.select({ id: estimates.id })
			.from(estimates)
			.where(eq(estimates.id, row.estimateId))
			.for("update");
}

const dueOver = (deps: ServiceDeps, due: Date) =>
	due <= deps.clock.now()
		? refuse("invalid_input", "That due day is already over.")
		: undefined;

/** No deposit or progress invoice after the final one; the basis is locked. */
async function tooLate(tx: Tx, row: Row) {
	await lockBasis(tx, row);
	const final = await standsBefore(tx, row);
	return final === undefined ? undefined : LIVE_FINAL(final);
}

/**
 * It has really gone to the customer: released by the owner, or the owner handed it over.
 * Only from here is it owed, counted and reminded of.
 */
export async function invoiceIssued(
	tx: Tx,
	deps: ServiceDeps,
	row: Row,
	how: {
		channel: Channel;
		message_id: string | null;
		by_owner: boolean;
		due: { on: string; at: Date } | undefined;
	},
): Promise<OwnerResult<{ invoice_id: string }>> {
	if (!canMove(INVOICE_EDGES, row.state, "issued") || row.paidMinor !== 0)
		return refuse(
			"invalid_transition",
			`An invoice that is ${row.state.replace("_", " ")} cannot be issued.`,
		);
	const dueOn = how.due?.on ?? row.dueOn;
	const dueAt = how.due?.at ?? row.dueAt;
	if (dueOn === null || dueAt === null)
		return refuse("invalid_input", "The invoice has no due day.");
	const problem = dueOver(deps, dueAt) ?? (await tooLate(tx, row));
	if (problem !== undefined) return problem;
	const at = deps.clock.now();
	await tx
		.update(invoices)
		.set({
			state: "issued",
			issuedAt: at,
			dueOn,
			dueAt,
			messageId: how.message_id,
			updatedAt: at,
		})
		.where(eq(invoices.id, row.id));
	await auditOwner(tx, deps, "invoice_issued", "invoice", row.id, {
		total_minor: row.totalMinor,
		channel: how.channel,
		message_id: how.message_id,
		by_owner: how.by_owner,
	});
	return done({ invoice_id: row.id });
}

/** The waiting message was dropped: a draft again, nothing asked for. */
export const invoiceTakenBack = (tx: Tx, deps: ServiceDeps, row: Row) =>
	tx
		.update(invoices)
		.set({
			state: "draft",
			messageId: null,
			dueOn: null,
			dueAt: null,
			updatedAt: deps.clock.now(),
		})
		.where(eq(invoices.id, row.id));

interface InvoiceSent {
	readonly invoice_id: string;
	readonly state: string;
	readonly message_id: string | null;
}

/**
 * Due at the end of a day. By sms or email the message goes into the outbox and the invoice
 * waits for the owner's release; on paper, in person, or `by_owner`, the owner records that they
 * handed it over and it is issued.
 */
export async function issueInvoice(
	deps: ServiceDeps,
	input: SeenInvoice & {
		due_on: string;
		channel: Channel;
		by_owner?: boolean;
	},
): Promise<OwnerResult<InvoiceSent>> {
	if (!z.iso.date().safeParse(input.due_on).success)
		return refuse("invalid_input", "The due day is a date such as 2030-01-31.");
	const dueAt = endOfDay(deps, input.due_on);
	if (dueAt === undefined)
		return refuse("not_allowed", "No business timezone is configured.");
	const over = dueOver(deps, dueAt);
	if (over !== undefined) return over;
	const { channel } = input;
	const by_owner = input.by_owner === true || !isWritten(channel);
	return undoable<InvoiceSent>(deps, async (tx, txDeps, must) => {
		const row = await lockInvoice(tx, input.invoice_id);
		if (row === undefined) return NONE();
		const stale = changed(row, input);
		if (stale !== undefined) return stale;
		if (by_owner) {
			await withdrawMessage(tx, row.messageId);
			must(
				await invoiceIssued(tx, txDeps, row, {
					channel,
					message_id: null,
					by_owner,
					due: { on: input.due_on, at: dueAt },
				}),
			);
			return done({ invoice_id: row.id, state: "issued", message_id: null });
		}
		if (!canMove(INVOICE_EDGES, row.state, "awaiting_release"))
			return refuse(
				"invalid_transition",
				row.state === "awaiting_release"
					? "The invoice already waits for the owner's release."
					: `An invoice that is ${row.state.replace("_", " ")} cannot be issued.`,
			);
		const late = await tooLate(tx, row);
		if (late !== undefined) return late;
		const lines = await readLines(tx, { invoice_id: row.id });
		const message_id = must(
			await messageToContact(tx, txDeps, {
				contact_id: row.contactId,
				channel,
				template: "invoice",
				key: `office:invoice:${row.id}`,
				body: invoiceMessage({
					business: deps.config.business.name,
					number: row.number,
					title: row.title,
					amounts: {
						currency: row.currency,
						total_minor: row.totalMinor,
						tax_status: row.taxStatus as TaxStatus,
					},
					due_on: wordsOf(input.due_on),
					lines:
						channel === "email"
							? lines.map((l) => lineWords({ ...l, currency: row.currency }))
							: [],
				}),
			}),
		);
		await tx
			.update(invoices)
			.set({
				state: "awaiting_release",
				dueOn: input.due_on,
				dueAt,
				messageId: message_id,
				updatedAt: deps.clock.now(),
			})
			.where(eq(invoices.id, row.id));
		await auditOwner(tx, deps, "invoice_queued", "invoice", row.id, {
			total_minor: row.totalMinor,
			channel,
			message_id,
		});
		return done({
			invoice_id: row.id,
			state: "awaiting_release",
			message_id,
		});
	});
}

/** Takes back a draft, or an issued one nothing was paid on; its change orders are free again. */
export async function voidInvoice(
	deps: ServiceDeps,
	input: SeenInvoice,
): Promise<OwnerResult<{ invoice_id: string }>> {
	return inTransaction(deps, async (tx) => {
		const row = await lockInvoice(tx, input.invoice_id);
		if (row === undefined) return NONE();
		const stale = changed(row, input);
		if (stale !== undefined) return stale;
		if (!canMove(INVOICE_EDGES, row.state, "void"))
			return refuse(
				"invalid_transition",
				"An invoice with a payment on it cannot be void: take the payment back first.",
			);
		await lockBasis(tx, row);
		const credited = await takenOffBy(tx, row);
		if (credited !== undefined)
			return refuse(
				"not_allowed",
				`Invoice ${credited} already takes this one off: void that one first.`,
			);
		/* Not yet gone: it must not go now. */
		await withdrawMessage(tx, row.messageId);
		await cancelOpenPayLinks(tx, deps, row.id);
		const at = deps.clock.now();
		await tx
			.update(invoices)
			.set({ state: "void", closedAt: at, updatedAt: at })
			.where(eq(invoices.id, row.id));
		await tx
			.update(changeOrders)
			.set({ invoiceId: null, updatedAt: at })
			.where(eq(changeOrders.invoiceId, row.id));
		await auditOwner(tx, deps, "invoice_voided", "invoice", row.id, {
			total_minor: row.totalMinor,
		});
		return done({ invoice_id: row.id });
	});
}

const paymentInput = z.strictObject({
	invoice_id: z.string(),
	number: z.number().int().optional(),
	amount: z.string().max(20),
	method: z.enum(PAYMENT_METHODS),
	received_on: z.iso.date(),
});

/** The owner's record of money that came in. */
export async function recordPayment(
	deps: ServiceDeps,
	input: z.input<typeof paymentInput>,
	stated: { origin: Origin; words: string } = { origin: OWNER_PAGE, words: "" },
): Promise<
	OwnerResult<{ payment_id: string; state: string; due_minor: number }>
> {
	const parsed = paymentInput.safeParse(input);
	if (!parsed.success)
		return refuse(
			"invalid_input",
			"A payment needs an amount, a way (cash, cheque, e_transfer, bank_transfer or other) and a day such as 2030-01-31. A card is never recorded.",
		);
	const { data } = parsed;
	const amount = parseDecimalMoney(data.amount.trim());
	if (!amount.ok || amount.value === 0)
		return refuse("invalid_input", "That is not an amount.");
	/* Midday of that day: inside the local day whatever the clocks do. */
	const end = endOfDay(deps, data.received_on);
	if (end === undefined)
		return refuse("not_allowed", "No business timezone is configured.");
	const at = deps.clock.now();
	const received = new Date(
		Math.min(end.getTime() - 12 * 3_600_000, at.getTime()),
	);
	if (end.getTime() - 24 * 3_600_000 > at.getTime())
		return refuse("invalid_input", "That day has not come yet.");
	return inTransaction(deps, async (tx, txDeps) => {
		const row = await lockInvoice(tx, data.invoice_id);
		if (row === undefined || (data.number ?? row.number) !== row.number)
			return NONE();
		if (
			stated.origin.kind !== "owner_page" &&
			!statesAmount(
				await ownerQuotes(txDeps, stated.origin, stated.words),
				amount.value,
				row.currency,
			)
		)
			return refuse(
				"not_allowed",
				`The payment is not in the owner's own words${NOT_PLAIN} Ask the owner for it.`,
			);
		if (!OWED.includes(row.state as InvoiceState))
			return refuse(
				"invalid_transition",
				"Only an issued invoice that is not fully paid takes a payment.",
			);
		if (row.paidMinor + amount.value > row.totalMinor)
			return refuse("invalid_input", "That is more than is still owed.");
		const put = await putPayment(tx, txDeps, row, {
			amount_minor: amount.value,
			method: data.method,
			received_at: received,
			recorded_by: OWNER,
		});
		// D-181: the balance changed, so a pay link for the old balance asks for too much.
		await cancelOpenPayLinks(tx, txDeps, row.id);
		return done(put);
	});
}

/**
 * One payment row on a locked, owed invoice, and the invoice's paid amount and state with it. The
 * one place a payment is put on an invoice: the owner's record, and (D-181) a provider's signed
 * event for a hosted page, which is recorded exactly as the owner's is. The caller has checked
 * that it is owed and not more than is owed.
 */
export async function putPayment(
	tx: Tx,
	deps: ServiceDeps,
	row: Row,
	input: {
		amount_minor: number;
		method: (typeof RECORDED_PAYMENT_METHODS)[number];
		received_at: Date;
		recorded_by: (typeof PAYMENT_RECORDERS)[number];
	},
): Promise<{ payment_id: string; state: string; due_minor: number }> {
	const at = deps.clock.now();
	const paid = row.paidMinor + input.amount_minor;
	const payment_id = deps.ids.uuid();
	await tx.insert(payments).values({
		id: payment_id,
		invoiceId: row.id,
		amountMinor: input.amount_minor,
		currency: row.currency,
		method: input.method,
		receivedAt: input.received_at,
		recordedBy: input.recorded_by,
		createdAt: at,
	});
	const state = invoiceStateFor(row.totalMinor, paid);
	await tx
		.update(invoices)
		.set({
			paidMinor: paid,
			state,
			closedAt: state === "paid" ? at : null,
			updatedAt: at,
		})
		.where(eq(invoices.id, row.id));
	await recordAudit(tx, {
		actor_type: input.recorded_by === OWNER ? "owner" : "system",
		action: "payment_recorded",
		entity_type: "invoice",
		entity_id: row.id,
		data: {
			payment_id,
			amount_minor: input.amount_minor,
			method: input.method,
		},
		at,
	});
	return { payment_id, state, due_minor: row.totalMinor - paid };
}

/** Takes one recorded payment back, whole, with a row of its own. */
export async function reversePayment(
	deps: ServiceDeps,
	input: { payment_id: string },
): Promise<OwnerResult<{ payment_id: string; state: string }>> {
	if (!isUuid(input.payment_id))
		return refuse("not_found", "There is no such payment.");
	return inTransaction(deps, async (tx, txDeps) => {
		const [wrong] = await tx
			.select()
			.from(payments)
			.where(eq(payments.id, input.payment_id));
		if (wrong === undefined || wrong.reversesId !== null)
			return refuse("not_found", "There is no such payment.");
		const row = await lockInvoice(tx, wrong.invoiceId);
		if (row === undefined) return NONE();
		const [already] = await tx
			.select({ id: payments.id })
			.from(payments)
			.where(eq(payments.reversesId, wrong.id));
		if (already !== undefined)
			return refuse("invalid_transition", "It was already taken back.");
		const at = deps.clock.now();
		const payment_id = txDeps.ids.uuid();
		await tx.insert(payments).values({
			id: payment_id,
			invoiceId: row.id,
			amountMinor: wrong.amountMinor,
			currency: wrong.currency,
			method: wrong.method,
			receivedAt: wrong.receivedAt,
			reversesId: wrong.id,
			recordedBy: OWNER,
			createdAt: at,
		});
		const paid = row.paidMinor - wrong.amountMinor;
		const state = invoiceStateFor(row.totalMinor, paid);
		await tx
			.update(invoices)
			.set({ paidMinor: paid, state, closedAt: null, updatedAt: at })
			.where(eq(invoices.id, row.id));
		await auditOwner(tx, deps, "payment_reversed", "invoice", row.id, {
			payment_id: wrong.id,
		});
		return done({ payment_id, state });
	});
}

/** While the customer disputes it, nothing reminds them. */
export async function setInvoiceDisputed(
	deps: ServiceDeps,
	input: { invoice_id: string; disputed: boolean },
): Promise<OwnerResult<{ invoice_id: string }>> {
	return inTransaction(deps, async (tx) => {
		const row = await lockInvoice(tx, input.invoice_id);
		if (row === undefined) return NONE();
		const at = deps.clock.now();
		await tx
			.update(invoices)
			.set({ disputedAt: input.disputed ? at : null, updatedAt: at })
			.where(eq(invoices.id, row.id));
		await auditOwner(
			tx,
			deps,
			input.disputed ? "invoice_disputed" : "invoice_dispute_settled",
			"invoice",
			row.id,
		);
		return done({ invoice_id: row.id });
	});
}
