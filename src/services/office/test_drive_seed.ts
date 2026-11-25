import { count, eq, inArray } from "drizzle-orm";
import {
	changeOrders,
	contacts,
	deliveries,
	estimates,
	invoices,
	leads,
	priceBookItems,
	purchaseRequests,
	supplierRecords,
	suppliers,
	tasks,
} from "../../db/schema.js";
import { inTransaction, type ServiceDeps } from "../deps.js";
import type { OwnerResult } from "../follow_ups/owner_common.js";
import {
	draftChangeOrder,
	sendChangeOrder,
	stepChangeOrder,
} from "./change_orders.js";
import { planDelivery } from "./deliveries.js";
import {
	draftEstimate,
	openJobFromEstimate,
	sendEstimate,
	stepEstimate,
} from "./estimates.js";
import { draftDeposit, draftInvoiceFromLines } from "./invoice_drafts.js";
import { issueInvoice, recordPayment } from "./invoices.js";
import type { LineInput } from "./lines.js";
import { OWNER_PAGE } from "./owner_words.js";
import { savePriceBookItem } from "./price_book.js";
import { draftPurchaseRequest } from "./purchases.js";
import { recordSupplierWords } from "./supplier_words.js";
import { saveSupplier } from "./suppliers.js";

/*
 * FICTIONAL office data for the test drive's own database (only testdrive_follow_ups.ts calls
 * this). Every person and supplier is invented, with a number of the fictional 555-01xx block,
 * and every row is flagged is_seeded. Done once, whole or not at all.
 */

const DAY_MS = 86_400_000;

async function must<T>(work: Promise<OwnerResult<T>>): Promise<T> {
	const done = await work;
	if (!done.ok) throw new Error(`office seed: ${done.error.message}`);
	return done.value;
}

const line = (over: Partial<LineInput>): LineInput => ({
	item_code: "",
	description: "",
	quantity: "1",
	unit: "each",
	amount: "",
	tax_class: "standard",
	markup_percent: "",
	owner_words: "",
	...over,
});

const ITEMS = [
	["DEMO-LAB", "FICTIONAL labour", "hour", "", "85.00"],
	["DEMO-DECK", "FICTIONAL cedar deck, built", "sq ft", "22.00", "48.50"],
	["DEMO-RAIL", "FICTIONAL railing", "ft", "31.00", "64.00"],
] as const;

/** True: added. False: there already, or this business has no currency or timezone to use. */
export async function seedTestDriveOffice(deps: ServiceDeps): Promise<boolean> {
	const { currency, timezone } = deps.config.locale;
	if (currency === undefined || timezone === undefined) return false;
	const [had] = await deps.db
		.select({ n: count() })
		.from(suppliers)
		.where(eq(suppliers.isSeeded, true));
	if ((had?.n ?? 0) > 0) return false;
	await inTransaction(deps, async (tx, t) => {
		const day = (days: number) =>
			new Date(t.clock.now().getTime() + days * DAY_MS)
				.toISOString()
				.slice(0, 10);
		for (const [code, description, unit, cost, price] of ITEMS)
			await must(
				savePriceBookItem(t, {
					code,
					description,
					unit,
					cost,
					price,
					tax_class: "standard",
				}),
			);
		await tx
			.update(priceBookItems)
			.set({ isSeeded: true })
			.where(
				inArray(
					priceBookItems.code,
					ITEMS.map((i) => i[0]),
				),
			);
		const person = async (name: string, phone: string, what: string) => {
			const contact_id = t.ids.uuid();
			await tx.insert(contacts).values({
				id: contact_id,
				fullName: name,
				phoneE164: phone,
				phoneOwnership: "caller_id",
				isSeeded: true,
			});
			const lead_id = t.ids.uuid();
			await tx.insert(leads).values({
				id: lead_id,
				contactId: contact_id,
				kind: "construction",
				jobType: what,
				locationText: "1 Fictional Street",
				timingText: "this spring",
				isSeeded: true,
			});
			return { contact_id, lead_id };
		};
		const estimate = async (
			who: { contact_id: string; lead_id: string },
			title: string,
			lines: LineInput[],
		) => {
			const made = await must(
				draftEstimate(
					t,
					{
						...who,
						product_request_id: "",
						title,
						notes: "",
						valid_until: "",
						lines,
					},
					OWNER_PAGE,
				),
			);
			const seen = {
				estimate_id: made.estimate_id,
				version: 1,
				total_minor: made.total_minor,
			};
			await must(stepEstimate(t, { ...seen, to: "approved" }));
			await must(sendEstimate(t, { ...seen, channel: "paper" }));
			return seen;
		};
		const out = await person("Demo Avery", "+14165550161", "Deck");
		await estimate(out, "FICTIONAL cedar deck", [
			line({ item_code: "DEMO-DECK", quantity: "180" }),
		]);

		const on = await person("Demo Blake", "+14165550162", "Porch");
		const agreed = await estimate(on, "FICTIONAL porch", [
			line({ item_code: "DEMO-DECK", quantity: "96" }),
			line({ item_code: "DEMO-RAIL", quantity: "30" }),
		]);
		await must(stepEstimate(t, { ...agreed, to: "accepted" }));
		const { job_id } = await must(
			openJobFromEstimate(t, { estimate_id: agreed.estimate_id }),
		);
		const order = await must(
			draftChangeOrder(
				t,
				{
					job_id,
					title: "FICTIONAL extra step",
					lines: [line({ item_code: "DEMO-LAB", quantity: "6" })],
				},
				OWNER_PAGE,
			),
		);
		const seenOrder = {
			change_order_id: order.change_order_id,
			total_minor: order.total_minor,
		};
		await must(stepChangeOrder(t, { ...seenOrder, to: "approved" }));
		await must(sendChangeOrder(t, { ...seenOrder, channel: "in_person" }));
		await must(stepChangeOrder(t, { ...seenOrder, to: "accepted" }));
		const deposit = await must(
			draftDeposit(
				t,
				{
					estimate_id: agreed.estimate_id,
					amount: "",
					percent: "30",
					owner_words: "",
				},
				OWNER_PAGE,
			),
		);
		await must(
			issueInvoice(t, {
				invoice_id: deposit.invoice_id,
				total_minor: deposit.total_minor,
				due_on: day(7),
				channel: "paper",
			}),
		);
		await must(
			recordPayment(t, {
				invoice_id: deposit.invoice_id,
				amount: "500",
				method: "e_transfer",
				received_on: day(-1),
			}),
		);
		const late = await must(
			draftInvoiceFromLines(
				t,
				{
					contact_id: out.contact_id,
					job_id: "",
					kind: "other",
					title: "FICTIONAL repair last month",
					lines: [line({ item_code: "DEMO-LAB", quantity: "4" })],
				},
				OWNER_PAGE,
			),
		);
		await must(
			issueInvoice(t, {
				invoice_id: late.invoice_id,
				total_minor: late.total_minor,
				due_on: day(7),
				channel: "paper",
			}),
		);
		/* Fictional, so its due day may be put in the past to show an overdue one. */
		const past = new Date(t.clock.now().getTime() - 40 * DAY_MS);
		await tx
			.update(invoices)
			.set({
				issuedAt: new Date(past.getTime() - 14 * DAY_MS),
				dueAt: past,
				dueOn: past.toISOString().slice(0, 10),
			})
			.where(eq(invoices.id, late.invoice_id));

		const { supplier_id } = await must(
			saveSupplier(t, {
				supplier_id: "",
				name: "FICTIONAL Demo Lumber",
				contact_id: "",
				phone: "+14165550163",
				email: "",
				notes: "",
				active: true,
			}),
		);
		await tx
			.update(suppliers)
			.set({ isSeeded: true })
			.where(eq(suppliers.id, supplier_id));
		const { purchase_request_id } = await must(
			draftPurchaseRequest(t, {
				supplier_id,
				job_id,
				items: "40 cedar boards 5/4x6x12",
				needed_by: day(10),
			}),
		);
		const said = await must(
			recordSupplierWords(
				t,
				{
					supplier_id,
					job_id,
					purchase_request_id,
					call_task_id: "",
					kind: "backorder",
					said: "The cedar is two weeks out",
					amount: "",
				},
				OWNER_PAGE,
			),
		);
		const { delivery_id } = await must(
			planDelivery(t, {
				supplier_id,
				job_id,
				purchase_request_id,
				items: "Railing posts",
				day: day(3),
				from: "08:00",
				to: "12:00",
			}),
		);
		const people = [out.contact_id, on.contact_id];
		const seeded = { isSeeded: true };
		await tx
			.update(estimates)
			.set(seeded)
			.where(inArray(estimates.contactId, people));
		await tx
			.update(changeOrders)
			.set(seeded)
			.where(eq(changeOrders.jobId, job_id));
		await tx
			.update(invoices)
			.set(seeded)
			.where(inArray(invoices.contactId, people));
		await tx
			.update(purchaseRequests)
			.set(seeded)
			.where(eq(purchaseRequests.supplierId, supplier_id));
		await tx
			.update(supplierRecords)
			.set(seeded)
			.where(eq(supplierRecords.supplierId, supplier_id));
		await tx
			.update(deliveries)
			.set(seeded)
			.where(eq(deliveries.id, delivery_id));
		if (said.flag_task_id !== null)
			await tx.update(tasks).set(seeded).where(eq(tasks.id, said.flag_task_id));
	});
	return true;
}
