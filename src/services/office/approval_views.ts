import { and, eq, isNull } from "drizzle-orm";
import {
	contacts,
	deliveries,
	invoices,
	jobPhotos,
	jobs,
	payments,
	purchaseRequests,
	supplierRecords,
	suppliers,
} from "../../db/schema.js";
import { isUuid, type ServiceDeps } from "../deps.js";
import { listDeliveries } from "./deliveries.js";
import { listPurchaseRequests } from "./purchases.js";
import { listSupplierRecords } from "./supplier_words.js";

/* One row by its id, for what the owner is asked to approve. */

const one = async <T>(
	id: string,
	read: () => Promise<readonly T[]>,
): Promise<T | undefined> => (isUuid(id) ? (await read())[0] : undefined);

export const deliveryById = (deps: ServiceDeps, id: string) =>
	one(id, () => listDeliveries(deps, eq(deliveries.id, id)));
export const purchaseRequestById = (deps: ServiceDeps, id: string) =>
	one(id, () => listPurchaseRequests(deps, eq(purchaseRequests.id, id)));
export const supplierRecordById = (deps: ServiceDeps, id: string) =>
	one(id, () => listSupplierRecords(deps, eq(supplierRecords.id, id)));

export const paymentById = (deps: ServiceDeps, id: string) =>
	one(id, () =>
		deps.db
			.select({
				invoice_id: payments.invoiceId,
				number: invoices.number,
				contact_id: invoices.contactId,
				recipient_name: contacts.fullName,
				amount_minor: payments.amountMinor,
				currency: payments.currency,
				method: payments.method,
				received_at: payments.receivedAt,
			})
			.from(payments)
			.innerJoin(invoices, eq(invoices.id, payments.invoiceId))
			.innerJoin(contacts, eq(contacts.id, invoices.contactId))
			.where(eq(payments.id, id)),
	);

export const photoById = (deps: ServiceDeps, id: string) =>
	one(id, () =>
		deps.db
			.select({
				job_id: jobPhotos.jobId,
				stage: jobPhotos.stage,
				caption: jobPhotos.caption,
				created_at: jobPhotos.createdAt,
				contact_id: jobs.contactId,
				recipient_name: contacts.fullName,
			})
			.from(jobPhotos)
			.innerJoin(jobs, eq(jobs.id, jobPhotos.jobId))
			.innerJoin(contacts, eq(contacts.id, jobs.contactId))
			.where(and(eq(jobPhotos.id, id), isNull(jobPhotos.removedAt))),
	);

/** Where a message to this contact, or this supplier, would go today. */
export const contactAddress = (
	deps: ServiceDeps,
	id: string,
	channel: "sms" | "email",
) =>
	one(id, () =>
		deps.db
			.select({
				address: channel === "sms" ? contacts.phoneE164 : contacts.email,
			})
			.from(contacts)
			.where(eq(contacts.id, id)),
	);
export const supplierAddress = (
	deps: ServiceDeps,
	id: string,
	channel: "sms" | "email",
) =>
	one(id, () =>
		deps.db
			.select({
				address: channel === "sms" ? suppliers.phoneE164 : suppliers.email,
			})
			.from(suppliers)
			.where(eq(suppliers.id, id)),
	);
