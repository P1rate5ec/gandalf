import { and, desc, eq, type SQL } from "drizzle-orm";
import {
	calls,
	purchaseRequests,
	supplierRecords,
	suppliers,
	tasks,
} from "../../db/schema.js";
import {
	canMove,
	PURCHASE_REQUEST_EDGES,
} from "../../domain/office/machines.js";
import { quotedFrom, statesAmount } from "../../domain/office/owner_words.js";
import {
	FLAGGED_SUPPLIER_KINDS,
	type SupplierRecordKind,
	type SupplierRecordState,
} from "../../domain/office/vocabulary.js";
import { parseDecimalMoney } from "../../domain/pricing/index.js";
import { REQUEST_TITLES } from "../caller_requests.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";
import {
	auditOwner,
	done,
	OWNER,
	type OwnerResult,
	refuse,
} from "../follow_ups/owner_common.js";
import { PRIORITY_HIGH } from "../tasks.js";
import { type Origin, ownerMessages } from "./owner_words.js";
import { businessCurrency } from "./price_book.js";
import { supplierAndJob } from "./purchases.js";

/*
 * What a supplier said: a quote, a backorder, a substitution, a price change. It is kept as
 * their words, from a call the receptionist captured or from what the owner passed on. A
 * backorder, a substitution or a price change is raised to the owner with its job. Nothing a
 * supplier says is agreed until the owner says so, and even then no price of ours changes.
 */

export interface SupplierRecordView {
	readonly id: string;
	readonly supplier_id: string;
	readonly supplier_name: string;
	readonly job_id: string | null;
	readonly purchase_request_id: string | null;
	readonly call_id: string | null;
	readonly kind: SupplierRecordKind;
	readonly state: SupplierRecordState;
	readonly said: string;
	readonly amount_minor: number | null;
	readonly currency: string | null;
	readonly created_at: Date;
	readonly is_seeded: boolean;
}

export async function listSupplierRecords(
	deps: ServiceDeps,
	where?: SQL,
): Promise<SupplierRecordView[]> {
	const rows = await deps.db
		.select({
			row: supplierRecords,
			name: suppliers.name,
			callId: tasks.callId,
		})
		.from(supplierRecords)
		.innerJoin(suppliers, eq(suppliers.id, supplierRecords.supplierId))
		.leftJoin(tasks, eq(tasks.id, supplierRecords.callTaskId))
		.where(where)
		.orderBy(desc(supplierRecords.createdAt), desc(supplierRecords.id))
		.limit(200);
	return rows.map(({ row, name, callId }) => ({
		id: row.id,
		supplier_id: row.supplierId,
		supplier_name: name,
		job_id: row.jobId,
		purchase_request_id: row.purchaseRequestId,
		call_id: callId,
		kind: row.kind as SupplierRecordKind,
		state: row.state as SupplierRecordState,
		said: row.said,
		amount_minor: row.amountMinor,
		currency: row.currency,
		created_at: row.createdAt,
		is_seeded: row.isSeeded,
	}));
}

export const recordsOfJob = (deps: ServiceDeps, job_id: string) =>
	listSupplierRecords(deps, eq(supplierRecords.jobId, job_id));
export const recordsOfSupplier = (deps: ServiceDeps, supplier_id: string) =>
	listSupplierRecords(deps, eq(supplierRecords.supplierId, supplier_id));

const FLAG_TITLES: Readonly<Partial<Record<SupplierRecordKind, string>>> = {
	backorder: "Supplier backorder",
	substitution: "Supplier wants to substitute",
	price_change: "Supplier price change",
};

/** A task the receptionist opened for a call about supplies. */
const CALL_TITLES: readonly string[] = [
	REQUEST_TITLES.supplier,
	REQUEST_TITLES.delivery_change,
];

export interface SupplierWordsInput {
	supplier_id: string;
	/** "" for none, each of the three. */
	job_id: string;
	purchase_request_id: string;
	/** The call's task, when the words come from a call the receptionist took. */
	call_task_id: string;
	kind: SupplierRecordKind;
	said: string;
	/** What they stated, or "". Their words have to hold it. */
	amount: string;
}

export async function recordSupplierWords(
	deps: ServiceDeps,
	input: SupplierWordsInput,
	origin: Origin,
): Promise<
	OwnerResult<{ supplier_record_id: string; flag_task_id: string | null }>
> {
	const said = input.said.replace(/\r\n?/g, "\n").trim();
	if (said === "" || said.length > 2000)
		return refuse("invalid_input", "Give the supplier's words.");
	const money =
		input.amount.trim() === "" ? null : parseDecimalMoney(input.amount.trim());
	if (money !== null && !money.ok)
		return refuse("invalid_input", "That is not a plain amount.");
	const currency = businessCurrency(deps);
	if (money !== null && !currency.ok) return currency;
	if (
		money !== null &&
		currency.ok &&
		!statesAmount(said, money.value, currency.value)
	)
		return refuse("not_allowed", "Their words do not state that amount.");
	const heard = await ownerWordsOf(deps, origin);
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
						.for("update")
				: [];
			if (request === undefined || request.supplierId !== supplier.value.id)
				return refuse(
					"not_found",
					"There is no such purchase request to that supplier.",
				);
		}
		let callBody: string | null = null;
		if (input.call_task_id !== "") {
			const [task] = isUuid(input.call_task_id)
				? await tx.select().from(tasks).where(eq(tasks.id, input.call_task_id))
				: [];
			if (
				task === undefined ||
				task.callId === null ||
				!CALL_TITLES.includes(task.title)
			)
				return refuse("not_found", "There is no such supplier call.");
			callBody = task.body;
		}
		/* An agent may only quote: the captured call, or what the owner passed on. */
		if (
			heard !== null &&
			!quotedFrom(said, callBody === null ? heard : [callBody])
		)
			return refuse(
				"not_allowed",
				input.call_task_id === ""
					? "Those words are not in what the owner said."
					: "Those words are not in what the call recorded.",
			);
		const at = deps.clock.now();
		const job_id =
			input.job_id !== "" ? input.job_id : (request?.jobId ?? null);
		let flag: string | null = null;
		if (FLAGGED_SUPPLIER_KINDS.includes(input.kind)) {
			flag = txDeps.ids.uuid();
			await tx.insert(tasks).values({
				id: flag,
				kind: "follow_up",
				title: FLAG_TITLES[input.kind] ?? "Supplier",
				/* No words and no name here: they stay on the record, which an erase reaches. */
				body: `On the supplier desk: /suppliers/${supplier.value.id}${job_id === null ? "" : ` for job /jobs/${job_id}`}. Nothing is agreed until you agree it there.`,
				priority: PRIORITY_HIGH,
				isSeeded: supplier.value.isSeeded,
				createdAt: at,
				updatedAt: at,
			});
		}
		const id = txDeps.ids.uuid();
		await tx.insert(supplierRecords).values({
			id,
			supplierId: supplier.value.id,
			jobId: job_id,
			purchaseRequestId: request?.id ?? null,
			callTaskId: input.call_task_id === "" ? null : input.call_task_id,
			flagTaskId: flag,
			kind: input.kind,
			said,
			amountMinor: money?.ok ? money.value : null,
			currency: money !== null && currency.ok ? currency.value : null,
			createdAt: at,
		});
		if (
			request !== undefined &&
			input.kind === "quote" &&
			canMove(PURCHASE_REQUEST_EDGES, request.state, "answered")
		)
			await tx
				.update(purchaseRequests)
				.set({ state: "answered", updatedAt: at })
				.where(eq(purchaseRequests.id, request.id));
		await auditOwner(
			tx,
			deps,
			"supplier_words_recorded",
			"supplier_record",
			id,
			{ kind: input.kind, flagged: flag !== null },
		);
		return done({ supplier_record_id: id, flag_task_id: flag });
	});
}

/** What an agent may quote; null on the owner's own page. */
async function ownerWordsOf(
	deps: ServiceDeps,
	origin: Origin,
): Promise<string[] | null> {
	return origin.kind === "owner_page"
		? null
		: ownerMessages(deps, origin.task_id);
}

/** The owner's answer. It changes the record and closes its flag; no price of ours moves. */
export async function decideSupplierRecord(
	deps: ServiceDeps,
	input: { supplier_record_id: string; agree: boolean },
): Promise<OwnerResult<{ supplier_record_id: string; state: string }>> {
	if (!isUuid(input.supplier_record_id))
		return refuse("not_found", "There is no such record.");
	return inTransaction(deps, async (tx) => {
		const [row] = await tx
			.select()
			.from(supplierRecords)
			.where(eq(supplierRecords.id, input.supplier_record_id))
			.for("update");
		if (row === undefined)
			return refuse("not_found", "There is no such record.");
		if (row.state !== "recorded")
			return refuse("invalid_transition", "It is already decided.");
		const at = deps.clock.now();
		const state = input.agree ? "agreed" : "refused";
		await tx
			.update(supplierRecords)
			.set({ state, decidedAt: at, decidedBy: OWNER })
			.where(eq(supplierRecords.id, row.id));
		if (row.flagTaskId !== null)
			await tx
				.update(tasks)
				.set({ status: "done", updatedAt: at })
				.where(and(eq(tasks.id, row.flagTaskId), eq(tasks.status, "open")));
		await auditOwner(
			tx,
			deps,
			`supplier_record_${state}`,
			"supplier_record",
			row.id,
			{ kind: row.kind },
		);
		return done({ supplier_record_id: row.id, state });
	});
}

export interface SupplierCall {
	readonly task_id: string;
	readonly call_id: string;
	readonly title: string;
	/** The caller's words as the receptionist wrote them, header included. */
	readonly body: string;
	readonly created_at: Date;
	/** The supplier whose number called, when exactly one has it. A hint, not an identity. */
	readonly supplier_id: string | null;
}

/** Calls the receptionist captured for the supplier desk that no record is linked to yet. */
export async function openSupplierCalls(
	deps: ServiceDeps,
): Promise<SupplierCall[]> {
	const rows = await deps.db
		.select({ task: tasks, from: calls.fromE164 })
		.from(tasks)
		.innerJoin(calls, eq(calls.id, tasks.callId))
		.where(and(eq(tasks.kind, "follow_up"), eq(tasks.status, "open")))
		.orderBy(desc(tasks.createdAt))
		.limit(500);
	const linked = new Set(
		(
			await deps.db
				.select({ id: supplierRecords.callTaskId })
				.from(supplierRecords)
		).map((r) => r.id),
	);
	const known = await deps.db
		.select({ id: suppliers.id, phone: suppliers.phoneE164 })
		.from(suppliers);
	return rows
		.filter(
			({ task }) => CALL_TITLES.includes(task.title) && !linked.has(task.id),
		)
		.slice(0, 50)
		.map(({ task, from }) => {
			const matches = known.filter((s) => s.phone !== null && s.phone === from);
			return {
				task_id: task.id,
				call_id: task.callId ?? "",
				title: task.title,
				body: task.body ?? "",
				created_at: task.createdAt,
				supplier_id: matches.length === 1 ? (matches[0]?.id ?? null) : null,
			};
		});
}
