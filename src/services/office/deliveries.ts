import { asc, eq, type SQL } from "drizzle-orm";
import { z } from "zod";
import { deliveries, purchaseRequests, suppliers } from "../../db/schema.js";
import { textProblem } from "../../domain/office/price_book_csv.js";
import type { DeliveryState } from "../../domain/office/vocabulary.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";
import {
	auditOwner,
	done,
	type OwnerResult,
	refuse,
} from "../follow_ups/owner_common.js";
import { instantAt } from "./days.js";
import { supplierAndJob } from "./purchases.js";

/** What is expected, from whom, for which job, and in which window of the business day. */

export interface DeliveryView {
	readonly id: string;
	readonly supplier_id: string;
	readonly supplier_name: string;
	readonly job_id: string | null;
	readonly purchase_request_id: string | null;
	readonly items: string;
	readonly expected_from: Date;
	readonly expected_to: Date;
	readonly state: DeliveryState;
	/** Still expected and its window is over. */
	readonly late: boolean;
	readonly is_seeded: boolean;
}

export async function listDeliveries(
	deps: ServiceDeps,
	where?: SQL,
): Promise<DeliveryView[]> {
	const now = deps.clock.now();
	const rows = await deps.db
		.select({ row: deliveries, name: suppliers.name })
		.from(deliveries)
		.innerJoin(suppliers, eq(suppliers.id, deliveries.supplierId))
		.where(where)
		.orderBy(asc(deliveries.expectedFrom), asc(deliveries.id))
		.limit(200);
	return rows.map(({ row, name }) => ({
		id: row.id,
		supplier_id: row.supplierId,
		supplier_name: name,
		job_id: row.jobId,
		purchase_request_id: row.purchaseRequestId,
		items: row.items,
		expected_from: row.expectedFrom,
		expected_to: row.expectedTo,
		state: row.state as DeliveryState,
		late: row.state === "expected" && row.expectedTo <= now,
		is_seeded: row.isSeeded,
	}));
}

export const deliveriesOfJob = (deps: ServiceDeps, job_id: string) =>
	listDeliveries(deps, eq(deliveries.jobId, job_id));
export const deliveriesOfSupplier = (deps: ServiceDeps, supplier_id: string) =>
	listDeliveries(deps, eq(deliveries.supplierId, supplier_id));
export const expectedDeliveries = (deps: ServiceDeps) =>
	listDeliveries(deps, eq(deliveries.state, "expected"));

/** "2030-01-31" with "08:00" and "12:00", in the business's own time. */
export interface Window {
	day: string;
	from: string;
	to: string;
}

function windowOf(
	deps: ServiceDeps,
	input: Window,
): OwnerResult<{ from: Date; to: Date }> {
	if (deps.config.locale.timezone === undefined)
		return refuse("not_allowed", "No business timezone is configured.");
	const day = z.iso.date().safeParse(input.day).success ? input.day : undefined;
	const from = day === undefined ? undefined : instantAt(deps, day, input.from);
	const to = day === undefined ? undefined : instantAt(deps, day, input.to);
	return from === undefined || to === undefined || to <= from
		? refuse(
				"invalid_input",
				"A window is a day such as 2030-01-31, with two times such as 08:00 and 12:00.",
			)
		: done({ from, to });
}

export async function planDelivery(
	deps: ServiceDeps,
	input: Window & {
		supplier_id: string;
		/** "" for none, both. */
		job_id: string;
		purchase_request_id: string;
		items: string;
	},
): Promise<OwnerResult<{ delivery_id: string }>> {
	const items = input.items.replace(/\r\n?/g, "\n").trim();
	const problem = textProblem("items", items.replaceAll("\n", " "), 1500);
	if (problem !== undefined) return refuse("invalid_input", `${problem}.`);
	const window = windowOf(deps, input);
	if (!window.ok) return window;
	return inTransaction(deps, async (tx, txDeps) => {
		const supplier = await supplierAndJob(tx, input);
		if (!supplier.ok) return supplier;
		let request: typeof purchaseRequests.$inferSelect | undefined;
		if (input.purchase_request_id !== "") {
			[request] = isUuid(input.purchase_request_id)
				? await tx
						.select()
						.from(purchaseRequests)
						.where(eq(purchaseRequests.id, input.purchase_request_id))
				: [];
			if (request === undefined || request.supplierId !== supplier.value.id)
				return refuse(
					"not_found",
					"There is no such purchase request to that supplier.",
				);
		}
		const id = txDeps.ids.uuid();
		const at = deps.clock.now();
		await tx.insert(deliveries).values({
			id,
			supplierId: supplier.value.id,
			jobId: input.job_id !== "" ? input.job_id : (request?.jobId ?? null),
			purchaseRequestId: request?.id ?? null,
			items,
			expectedFrom: window.value.from,
			expectedTo: window.value.to,
			createdAt: at,
			updatedAt: at,
		});
		await auditOwner(tx, deps, "delivery_expected", "delivery", id, {});
		return done({ delivery_id: id });
	});
}

/** A new window, its arrival, or its end: the owner's record. */
export async function changeDelivery(
	deps: ServiceDeps,
	input: { delivery_id: string } & (
		| ({ to_state: "expected" } & Window)
		| { to_state: "arrived" | "cancelled" }
	),
): Promise<OwnerResult<{ delivery_id: string; state: string }>> {
	if (!isUuid(input.delivery_id))
		return refuse("not_found", "There is no such delivery.");
	const window =
		input.to_state === "expected" ? windowOf(deps, input) : undefined;
	if (window !== undefined && !window.ok) return window;
	return inTransaction(deps, async (tx) => {
		const [row] = await tx
			.select()
			.from(deliveries)
			.where(eq(deliveries.id, input.delivery_id))
			.for("update");
		if (row === undefined)
			return refuse("not_found", "There is no such delivery.");
		if (row.state !== "expected")
			return refuse(
				"invalid_transition",
				`That delivery is already ${row.state}.`,
			);
		const at = deps.clock.now();
		await tx
			.update(deliveries)
			.set(
				window === undefined
					? { state: input.to_state, closedAt: at, updatedAt: at }
					: {
							expectedFrom: window.value.from,
							expectedTo: window.value.to,
							updatedAt: at,
						},
			)
			.where(eq(deliveries.id, row.id));
		await auditOwner(
			tx,
			deps,
			window === undefined ? `delivery_${input.to_state}` : "delivery_moved",
			"delivery",
			row.id,
			{},
		);
		return done({ delivery_id: row.id, state: input.to_state });
	});
}
