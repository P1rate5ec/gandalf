import { z } from "zod";
import { SUPPLIER_RECORD_KINDS } from "../../domain/office/vocabulary.js";
import {
	changeDelivery,
	planDelivery,
} from "../../services/office/deliveries.js";
import { CHANNELS } from "../../services/office/messages.js";
import { OWNER_PAGE } from "../../services/office/owner_words.js";
import {
	draftPurchaseRequest,
	sendPurchaseRequest,
	stepPurchaseRequest,
} from "../../services/office/purchases.js";
import {
	decideSupplierRecord,
	recordSupplierWords,
} from "../../services/office/supplier_words.js";
import { saveSupplier } from "../../services/office/suppliers.js";
import {
	newRecord,
	type OfficeAction,
	officeAction,
	open,
	recordPage,
	shown,
	text,
} from "./office_action_common.js";

/* The supplier desk: the owner's acts on its pages. */

const supplierPage = recordPage("suppliers", "supplier_id");
const yesNo = z.enum(["yes", "no"]).transform((v) => v === "yes");
const box = z.string().trim().min(1).max(2000);
const seenRequest = z.strictObject({
	purchase_request_id: text,
	number: shown,
	supplier_id: text,
});

export const SUPPLY_ACTIONS: readonly (readonly [string, OfficeAction])[] = [
	[
		"supplier-save",
		officeAction(
			z.strictObject({
				supplier_id: open,
				name: text,
				contact_id: open,
				phone: open,
				email: open,
				notes: open,
				active: yesNo,
			}),
			saveSupplier,
			newRecord("suppliers", "supplier_id"),
		),
	],
	[
		"purchase-draft",
		officeAction(
			z.strictObject({
				supplier_id: text,
				job_id: open,
				items: box,
				needed_by: open,
			}),
			draftPurchaseRequest,
			supplierPage,
		),
	],
	[
		"purchase-send",
		officeAction(
			seenRequest.extend({ channel: z.enum(CHANNELS) }),
			sendPurchaseRequest,
			supplierPage,
		),
	],
	[
		"purchase-sent-myself",
		officeAction(
			seenRequest.extend({ channel: z.enum(CHANNELS) }),
			(services, input) =>
				sendPurchaseRequest(services, { ...input, by_owner: true }),
			supplierPage,
		),
	],
	[
		"purchase-close",
		officeAction(
			seenRequest.extend({ to: z.enum(["closed", "cancelled"]) }),
			stepPurchaseRequest,
			supplierPage,
		),
	],
	[
		"supplier-words",
		officeAction(
			z.strictObject({
				supplier_id: text,
				job_id: open,
				purchase_request_id: open,
				call_task_id: open,
				kind: z.enum(SUPPLIER_RECORD_KINDS),
				said: box,
				amount: open,
			}),
			(services, input) => recordSupplierWords(services, input, OWNER_PAGE),
			supplierPage,
		),
	],
	[
		"supplier-settle",
		officeAction(
			z.strictObject({
				supplier_record_id: text,
				supplier_id: text,
				agree: yesNo,
			}),
			decideSupplierRecord,
			supplierPage,
		),
	],
	[
		"delivery-plan",
		officeAction(
			z.strictObject({
				supplier_id: text,
				job_id: open,
				purchase_request_id: open,
				items: text,
				day: text,
				from: text,
				to: text,
			}),
			planDelivery,
			supplierPage,
		),
	],
	[
		"delivery-close",
		officeAction(
			z.strictObject({
				delivery_id: text,
				supplier_id: text,
				to: z.enum(["arrived", "cancelled"]),
			}),
			(services, { delivery_id, to }) =>
				changeDelivery(services, { delivery_id, to_state: to }),
			supplierPage,
		),
	],
];
