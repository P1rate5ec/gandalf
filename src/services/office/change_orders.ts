import { desc, eq, inArray, type SQL } from "drizzle-orm";
import { changeOrders, contacts, jobs } from "../../db/schema.js";
import { CHANGE_ORDER_EDGES, canMove } from "../../domain/office/machines.js";
import { textProblem } from "../../domain/office/price_book_csv.js";
import type {
	ChangeOrderState,
	TaxStatus,
} from "../../domain/office/vocabulary.js";
import { changeOrderMessage, lineWords } from "../../domain/office/wording.js";
import { inTransaction, isUuid, type ServiceDeps, type Tx } from "../deps.js";
import {
	auditOwner,
	done,
	OWNER,
	type OwnerResult,
	refuse,
} from "../follow_ups/owner_common.js";
import {
	type LineInput,
	type PricedLine,
	priceLines,
	readLines,
	storeLines,
	totalColumns,
} from "./lines.js";
import {
	type Channel,
	isWritten,
	messageToContact,
	withdrawMessage,
} from "./messages.js";
import type { Origin } from "./owner_words.js";
import { undoable } from "./undo.js";

/*
 * Change orders on a job: priced by the same rules as an estimate, and accepted only by the
 * owner's recorded act. What a customer says on a call, or a supplier in a message, never
 * accepts one.
 */

const NONE = () => refuse("not_found", "There is no such change order.");
type Row = typeof changeOrders.$inferSelect;

export interface ChangeOrderView {
	readonly id: string;
	readonly number: number;
	readonly job_id: string;
	readonly contact_id: string;
	readonly contact_name: string | null;
	readonly state: ChangeOrderState;
	readonly title: string;
	readonly currency: string;
	readonly subtotal_minor: number;
	readonly tax_status: TaxStatus;
	readonly tax_rate_bps: number | null;
	readonly tax_minor: number | null;
	readonly total_minor: number;
	readonly accepted_at: Date | null;
	readonly invoice_id: string | null;
	readonly is_seeded: boolean;
}

export async function listChangeOrders(
	deps: ServiceDeps,
	where?: SQL,
): Promise<ChangeOrderView[]> {
	const rows = await deps.db
		.select({
			row: changeOrders,
			contactId: jobs.contactId,
			name: contacts.fullName,
		})
		.from(changeOrders)
		.innerJoin(jobs, eq(jobs.id, changeOrders.jobId))
		.innerJoin(contacts, eq(contacts.id, jobs.contactId))
		.where(where)
		.orderBy(desc(changeOrders.number))
		.limit(200);
	return rows.map(({ row, contactId, name }) => ({
		id: row.id,
		number: row.number,
		job_id: row.jobId,
		contact_id: contactId,
		contact_name: name,
		state: row.state as ChangeOrderState,
		title: row.title,
		currency: row.currency,
		subtotal_minor: row.subtotalMinor,
		tax_status: row.taxStatus as TaxStatus,
		tax_rate_bps: row.taxRateBps,
		tax_minor: row.taxMinor,
		total_minor: row.totalMinor,
		accepted_at: row.acceptedAt,
		invoice_id: row.invoiceId,
		is_seeded: row.isSeeded,
	}));
}

export const changeOrdersOf = (deps: ServiceDeps, job_id: string) =>
	listChangeOrders(deps, eq(changeOrders.jobId, job_id));

export async function getChangeOrder(
	deps: ServiceDeps,
	id: string,
): Promise<(ChangeOrderView & { lines: readonly PricedLine[] }) | undefined> {
	if (!isUuid(id)) return undefined;
	const [view] = await listChangeOrders(deps, eq(changeOrders.id, id));
	return view === undefined
		? undefined
		: { ...view, lines: await readLines(deps.db, { change_order_id: id }) };
}

/** A draft on a job that is still going: nothing is agreed, nothing leaves. */
export async function draftChangeOrder(
	deps: ServiceDeps,
	input: { job_id: string; title: string; lines: readonly LineInput[] },
	origin: Origin,
): Promise<
	OwnerResult<{
		change_order_id: string;
		number: number;
		total_minor: number;
		currency: string;
		tax_status: TaxStatus;
	}>
> {
	const title = textProblem("title", input.title, 200);
	if (title !== undefined) return refuse("invalid_input", `${title}.`);
	const priced = await priceLines(deps, origin, input.lines);
	if (!priced.ok) return priced;
	if (!isUuid(input.job_id))
		return refuse("not_found", "There is no such job.");
	return inTransaction(deps, async (tx, txDeps) => {
		const [job] = await tx
			.select({ status: jobs.status })
			.from(jobs)
			.where(eq(jobs.id, input.job_id))
			.for("share");
		if (job === undefined) return refuse("not_found", "There is no such job.");
		if (job.status === "cancelled")
			return refuse("invalid_transition", "The job is cancelled.");
		const at = deps.clock.now();
		const [row] = await tx
			.insert(changeOrders)
			.values({
				id: deps.ids.uuid(),
				jobId: input.job_id,
				title: input.title.trim(),
				...totalColumns(priced.value),
				createdAt: at,
				updatedAt: at,
			})
			.returning();
		if (row === undefined) return NONE();
		await storeLines(
			tx,
			txDeps,
			{ change_order_id: row.id },
			priced.value.lines,
		);
		await auditOwner(tx, deps, "change_order_drafted", "change_order", row.id, {
			job_id: row.jobId,
			total_minor: row.totalMinor,
		});
		return done({
			change_order_id: row.id,
			number: row.number,
			total_minor: row.totalMinor,
			currency: row.currency,
			tax_status: row.taxStatus as TaxStatus,
		});
	});
}

/** What the owner saw when they said yes. */
export interface SeenChangeOrder {
	readonly change_order_id: string;
	readonly number?: number;
	readonly total_minor: number;
}

async function lock(tx: Tx, seen: SeenChangeOrder): Promise<OwnerResult<Row>> {
	const [row] = isUuid(seen.change_order_id)
		? await tx
				.select()
				.from(changeOrders)
				.where(eq(changeOrders.id, seen.change_order_id))
				.for("update")
		: [];
	if (row === undefined) return NONE();
	return row.totalMinor !== seen.total_minor ||
		(seen.number !== undefined && seen.number !== row.number)
		? refuse("not_allowed", "That is not this change order's total.")
		: done(row);
}

export async function stepChangeOrder(
	deps: ServiceDeps,
	input: SeenChangeOrder & {
		to: "approved" | "accepted" | "declined" | "cancelled";
	},
): Promise<OwnerResult<{ change_order_id: string; state: string }>> {
	return inTransaction(deps, async (tx) => {
		const locked = await lock(tx, input);
		if (!locked.ok) return locked;
		const row = locked.value;
		const { to } = input;
		if (!canMove(CHANGE_ORDER_EDGES, row.state, to))
			return refuse(
				"invalid_transition",
				`A change order that is ${row.state.replace("_", " ")} cannot be ${to}.`,
			);
		/* Agreed or closed before its message left: it must not go now. */
		if (to !== "accepted" || row.state === "awaiting_release")
			await withdrawMessage(tx, row.messageId);
		const at = deps.clock.now();
		await tx
			.update(changeOrders)
			.set({
				state: to,
				updatedAt: at,
				...(row.state === "awaiting_release" ? { messageId: null } : {}),
				...(to === "approved" ? { approvedAt: at } : { closedAt: at }),
				...(to === "accepted" ? { acceptedAt: at, acceptedBy: OWNER } : {}),
			})
			.where(eq(changeOrders.id, row.id));
		await auditOwner(tx, deps, `change_order_${to}`, "change_order", row.id, {
			job_id: row.jobId,
			total_minor: row.totalMinor,
		});
		return done({ change_order_id: row.id, state: to });
	});
}

/** It has really gone: released by the owner, or the owner sent it. */
export async function changeOrderSent(
	tx: Tx,
	deps: ServiceDeps,
	row: Row,
	how: { channel: Channel; message_id: string | null; by_owner: boolean },
): Promise<OwnerResult<{ change_order_id: string }>> {
	if (!canMove(CHANGE_ORDER_EDGES, row.state, "sent"))
		return refuse(
			"invalid_transition",
			`A change order that is ${row.state.replace("_", " ")} cannot be sent; the owner approves it first.`,
		);
	const at = deps.clock.now();
	await tx
		.update(changeOrders)
		.set({
			state: "sent",
			sentAt: at,
			messageId: how.message_id,
			updatedAt: at,
		})
		.where(eq(changeOrders.id, row.id));
	await auditOwner(tx, deps, "change_order_sent", "change_order", row.id, {
		channel: how.channel,
		message_id: how.message_id,
		by_owner: how.by_owner,
	});
	return done({ change_order_id: row.id });
}

/** The waiting message was dropped: approved again, nothing sent. */
export const changeOrderTakenBack = (tx: Tx, deps: ServiceDeps, row: Row) =>
	tx
		.update(changeOrders)
		.set({ state: "approved", messageId: null, updatedAt: deps.clock.now() })
		.where(eq(changeOrders.id, row.id));

interface ChangeOrderSent {
	readonly change_order_id: string;
	readonly state: string;
	readonly message_id: string | null;
}

/** Into the outbox, where it waits for the owner's release; or the owner's record that they sent it. */
export async function sendChangeOrder(
	deps: ServiceDeps,
	input: SeenChangeOrder & { channel: Channel; by_owner?: boolean },
): Promise<OwnerResult<ChangeOrderSent>> {
	const { channel } = input;
	const by_owner = input.by_owner === true || !isWritten(channel);
	return undoable<ChangeOrderSent>(deps, async (tx, txDeps, must) => {
		const locked = await lock(tx, input);
		if (!locked.ok) return locked;
		const row = locked.value;
		if (by_owner) {
			await withdrawMessage(tx, row.messageId);
			must(
				await changeOrderSent(tx, txDeps, row, {
					channel,
					message_id: null,
					by_owner,
				}),
			);
			return done({
				change_order_id: row.id,
				state: "sent",
				message_id: null,
			});
		}
		if (!canMove(CHANGE_ORDER_EDGES, row.state, "awaiting_release"))
			return refuse(
				"invalid_transition",
				row.state === "awaiting_release"
					? "The change order already waits for the owner's release."
					: `A change order that is ${row.state} cannot be sent; the owner approves it first.`,
			);
		const [job] = await tx
			.select({ contactId: jobs.contactId })
			.from(jobs)
			.where(eq(jobs.id, row.jobId));
		if (job === undefined) return NONE();
		const lines = await readLines(tx, { change_order_id: row.id });
		const message_id = must(
			await messageToContact(tx, txDeps, {
				contact_id: job.contactId,
				channel,
				template: "change_order",
				key: `office:change_order:${row.id}`,
				body: changeOrderMessage({
					business: deps.config.business.name,
					number: row.number,
					title: row.title,
					amounts: {
						currency: row.currency,
						total_minor: row.totalMinor,
						tax_status: row.taxStatus as TaxStatus,
					},
					lines:
						channel === "email"
							? lines.map((l) => lineWords({ ...l, currency: row.currency }))
							: [],
				}),
			}),
		);
		await tx
			.update(changeOrders)
			.set({
				state: "awaiting_release",
				messageId: message_id,
				updatedAt: deps.clock.now(),
			})
			.where(eq(changeOrders.id, row.id));
		await auditOwner(tx, deps, "change_order_queued", "change_order", row.id, {
			channel,
			message_id,
		});
		return done({
			change_order_id: row.id,
			state: "awaiting_release",
			message_id,
		});
	});
}

/** Accepted and on no invoice yet, locked for billing. */
export async function lockUnbilled(
	tx: Tx,
	ids: readonly string[],
): Promise<Row[]> {
	if (ids.length === 0 || !ids.every(isUuid)) return [];
	const rows = await tx
		.select()
		.from(changeOrders)
		.where(inArray(changeOrders.id, [...ids]))
		.for("update");
	return rows.filter((r) => r.state === "accepted" && r.invoiceId === null);
}
