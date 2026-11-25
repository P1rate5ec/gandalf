import { desc, eq, type SQL } from "drizzle-orm";
import { z } from "zod";
import { jobs, purchaseRequests, suppliers } from "../../db/schema.js";
import {
	canMove,
	PURCHASE_REQUEST_EDGES,
} from "../../domain/office/machines.js";
import { textProblem } from "../../domain/office/price_book_csv.js";
import type { PurchaseRequestState } from "../../domain/office/vocabulary.js";
import { purchaseRequestMessage } from "../../domain/office/wording.js";
import { inTransaction, isUuid, type ServiceDeps, type Tx } from "../deps.js";
import {
	auditOwner,
	done,
	type OwnerResult,
	refuse,
} from "../follow_ups/owner_common.js";
import { wordsOf } from "./days.js";
import {
	type Channel,
	isWritten,
	messageToSupplier,
	withdrawMessage,
} from "./messages.js";
import { undoable } from "./undo.js";

/*
 * What the owner asks a supplier for: a draft, then a message in the outbox. It asks for a
 * quote and a date; it orders nothing and names no price.
 */

const NONE = () => refuse("not_found", "There is no such purchase request.");
type Row = typeof purchaseRequests.$inferSelect;

export interface PurchaseRequestView {
	readonly id: string;
	readonly number: number;
	readonly supplier_id: string;
	readonly supplier_name: string;
	readonly job_id: string | null;
	readonly state: PurchaseRequestState;
	readonly items: string;
	readonly needed_by: string | null;
	readonly sent_at: Date | null;
	readonly is_seeded: boolean;
}

export async function listPurchaseRequests(
	deps: ServiceDeps,
	where?: SQL,
): Promise<PurchaseRequestView[]> {
	const rows = await deps.db
		.select({ row: purchaseRequests, name: suppliers.name })
		.from(purchaseRequests)
		.innerJoin(suppliers, eq(suppliers.id, purchaseRequests.supplierId))
		.where(where)
		.orderBy(desc(purchaseRequests.number))
		.limit(200);
	return rows.map(({ row, name }) => ({
		id: row.id,
		number: row.number,
		supplier_id: row.supplierId,
		supplier_name: name,
		job_id: row.jobId,
		state: row.state as PurchaseRequestState,
		items: row.items,
		needed_by: row.neededBy,
		sent_at: row.sentAt,
		is_seeded: row.isSeeded,
	}));
}

export const requestsOfJob = (deps: ServiceDeps, job_id: string) =>
	listPurchaseRequests(deps, eq(purchaseRequests.jobId, job_id));
export const requestsOfSupplier = (deps: ServiceDeps, supplier_id: string) =>
	listPurchaseRequests(deps, eq(purchaseRequests.supplierId, supplier_id));

/** The supplier in use and the job, or the refusal. Shared by the supplier desk. */
export async function supplierAndJob(
	tx: Tx,
	input: { supplier_id: string; job_id: string },
): Promise<OwnerResult<typeof suppliers.$inferSelect>> {
	const [supplier] = isUuid(input.supplier_id)
		? await tx
				.select()
				.from(suppliers)
				.where(eq(suppliers.id, input.supplier_id))
				.for("share")
		: [];
	if (supplier === undefined)
		return refuse("not_found", "There is no such supplier.");
	if (input.job_id !== "") {
		const [job] = isUuid(input.job_id)
			? await tx
					.select({ id: jobs.id })
					.from(jobs)
					.where(eq(jobs.id, input.job_id))
			: [];
		if (job === undefined) return refuse("not_found", "There is no such job.");
	}
	return done(supplier);
}

export async function draftPurchaseRequest(
	deps: ServiceDeps,
	input: {
		supplier_id: string;
		/** "" for stock. */
		job_id: string;
		items: string;
		/** A day, or "". */
		needed_by: string;
	},
): Promise<OwnerResult<{ purchase_request_id: string; number: number }>> {
	const items = input.items.replace(/\r\n?/g, "\n").trim();
	const problem = textProblem("items", items.replaceAll("\n", " "), 1500);
	if (problem !== undefined) return refuse("invalid_input", `${problem}.`);
	if (
		input.needed_by !== "" &&
		!z.iso.date().safeParse(input.needed_by).success
	)
		return refuse(
			"invalid_input",
			"The day needed is a date such as 2030-01-31.",
		);
	return inTransaction(deps, async (tx, txDeps) => {
		const supplier = await supplierAndJob(tx, input);
		if (!supplier.ok) return supplier;
		if (!supplier.value.isActive)
			return refuse("not_allowed", "That supplier is out of use.");
		const at = deps.clock.now();
		const [row] = await tx
			.insert(purchaseRequests)
			.values({
				id: txDeps.ids.uuid(),
				supplierId: supplier.value.id,
				jobId: input.job_id === "" ? null : input.job_id,
				items,
				neededBy: input.needed_by === "" ? null : input.needed_by,
				createdAt: at,
				updatedAt: at,
			})
			.returning({ id: purchaseRequests.id, number: purchaseRequests.number });
		if (row === undefined) return NONE();
		await auditOwner(
			tx,
			deps,
			"purchase_request_drafted",
			"purchase_request",
			row.id,
			{ number: row.number },
		);
		return done({ purchase_request_id: row.id, number: row.number });
	});
}

export interface SeenRequest {
	readonly purchase_request_id: string;
	/** What the owner was shown. */
	readonly number: number;
}

async function lock(tx: Tx, seen: SeenRequest) {
	const [row] = isUuid(seen.purchase_request_id)
		? await tx
				.select()
				.from(purchaseRequests)
				.where(eq(purchaseRequests.id, seen.purchase_request_id))
				.for("update")
		: [];
	return row === undefined || row.number !== seen.number ? undefined : row;
}

/** It has really gone: released by the owner, or the owner sent it. */
export async function purchaseRequestSent(
	tx: Tx,
	deps: ServiceDeps,
	row: Row,
	how: { channel: Channel; message_id: string | null; by_owner: boolean },
): Promise<OwnerResult<{ purchase_request_id: string }>> {
	if (!canMove(PURCHASE_REQUEST_EDGES, row.state, "sent"))
		return refuse(
			"invalid_transition",
			`A purchase request that is ${row.state.replace("_", " ")} cannot be sent.`,
		);
	const at = deps.clock.now();
	await tx
		.update(purchaseRequests)
		.set({
			state: "sent",
			sentAt: at,
			messageId: how.message_id,
			updatedAt: at,
		})
		.where(eq(purchaseRequests.id, row.id));
	await auditOwner(
		tx,
		deps,
		"purchase_request_sent",
		"purchase_request",
		row.id,
		{ channel: how.channel, by_owner: how.by_owner },
	);
	return done({ purchase_request_id: row.id });
}

/** The waiting message was dropped: a draft again, nothing sent. */
export const purchaseRequestTakenBack = (tx: Tx, deps: ServiceDeps, row: Row) =>
	tx
		.update(purchaseRequests)
		.set({ state: "draft", messageId: null, updatedAt: deps.clock.now() })
		.where(eq(purchaseRequests.id, row.id));

interface RequestSent {
	readonly purchase_request_id: string;
	readonly state: string;
	readonly message_id: string | null;
}

/** Into the outbox, where it waits for the owner's release; or the owner's record that they sent it. */
export async function sendPurchaseRequest(
	deps: ServiceDeps,
	input: SeenRequest & { channel: Channel; by_owner?: boolean },
): Promise<OwnerResult<RequestSent>> {
	const { channel } = input;
	const by_owner = input.by_owner === true || !isWritten(channel);
	return undoable<RequestSent>(deps, async (tx, txDeps, must) => {
		const row = await lock(tx, input);
		if (row === undefined) return NONE();
		if (by_owner) {
			await withdrawMessage(tx, row.messageId);
			must(
				await purchaseRequestSent(tx, txDeps, row, {
					channel,
					message_id: null,
					by_owner,
				}),
			);
			return done({
				purchase_request_id: row.id,
				state: "sent",
				message_id: null,
			});
		}
		if (!canMove(PURCHASE_REQUEST_EDGES, row.state, "awaiting_release"))
			return refuse(
				"invalid_transition",
				row.state === "awaiting_release"
					? "The purchase request already waits for the owner's release."
					: `A purchase request that is ${row.state} cannot be sent.`,
			);
		const [supplier] = await tx
			.select()
			.from(suppliers)
			.where(eq(suppliers.id, row.supplierId));
		if (supplier === undefined) return NONE();
		const message_id = must(
			await messageToSupplier(tx, txDeps, {
				supplier,
				channel,
				template: "purchase_request",
				body: purchaseRequestMessage({
					business: deps.config.business.name,
					number: row.number,
					items: row.items,
					needed_by: row.neededBy === null ? null : wordsOf(row.neededBy),
				}),
				key: `purchase_request:${row.id}`,
			}),
		);
		await tx
			.update(purchaseRequests)
			.set({
				state: "awaiting_release",
				messageId: message_id,
				updatedAt: deps.clock.now(),
			})
			.where(eq(purchaseRequests.id, row.id));
		await auditOwner(
			tx,
			deps,
			"purchase_request_queued",
			"purchase_request",
			row.id,
			{ channel },
		);
		return done({
			purchase_request_id: row.id,
			state: "awaiting_release",
			message_id,
		});
	});
}

export async function stepPurchaseRequest(
	deps: ServiceDeps,
	input: SeenRequest & { to: "closed" | "cancelled" },
): Promise<OwnerResult<{ purchase_request_id: string; state: string }>> {
	return inTransaction(deps, async (tx) => {
		const row = await lock(tx, input);
		if (row === undefined) return NONE();
		if (!canMove(PURCHASE_REQUEST_EDGES, row.state, input.to))
			return refuse(
				"invalid_transition",
				`A purchase request that is ${row.state.replace("_", " ")} cannot be ${input.to}.`,
			);
		if (input.to === "cancelled") await withdrawMessage(tx, row.messageId);
		await tx
			.update(purchaseRequests)
			.set({ state: input.to, updatedAt: deps.clock.now() })
			.where(eq(purchaseRequests.id, row.id));
		await auditOwner(
			tx,
			deps,
			`purchase_request_${input.to}`,
			"purchase_request",
			row.id,
			{},
		);
		return done({ purchase_request_id: row.id, state: input.to });
	});
}
