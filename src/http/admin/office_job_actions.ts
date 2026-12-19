import { z } from "zod";
import { parseLocalMinute } from "../../domain/jobs/work.js";
import { PAYMENT_METHODS } from "../../domain/office/vocabulary.js";
import { refuse } from "../../services/follow_ups/owner_common.js";
import { setExtraSwitch } from "../../services/follow_ups/owner_switches.js";
import {
	draftChangeOrder,
	sendChangeOrder,
	stepChangeOrder,
} from "../../services/office/change_orders.js";
import {
	draftDeposit,
	draftInvoiceFromLines,
	draftJobInvoice,
} from "../../services/office/invoice_drafts.js";
import {
	issueInvoice,
	recordPayment,
	reversePayment,
	setInvoiceDisputed,
	voidInvoice,
} from "../../services/office/invoices.js";
import {
	addChecklistItem,
	applyChecklistTemplate,
	moveChecklistItem,
	removeChecklistItem,
	saveChecklistTemplate,
	setChecklistItemDone,
} from "../../services/office/job_checklists.js";
import {
	clockIn,
	clockOut,
	editTimeEntry,
	removeTimeEntry,
} from "../../services/office/job_time.js";
import { CHANNELS } from "../../services/office/messages.js";
import { OWNER_PAGE } from "../../services/office/owner_words.js";
import {
	linesText,
	newRecord,
	type OfficeAction,
	officeAction,
	open,
	recordPage,
	shown,
	text,
} from "./office_action_common.js";

/* Change orders, invoices and payments: the owner's acts on the office pages. */

const seenOrder = z.strictObject({ change_order_id: text, total_minor: shown });
const seenInvoice = z.strictObject({ invoice_id: text, total_minor: shown });
const orderPage = recordPage("change-orders", "change_order_id");
const invoicePage = recordPage("invoices", "invoice_id");
const newInvoice = newRecord("invoices", "invoice_id");
const jobPageOf = recordPage("jobs", "job_id");
const ofJob = z.strictObject({ job_id: text });
const ofLine = z.strictObject({ job_id: text, item_id: text });
const ofEntry = z.strictObject({ job_id: text, entry_id: text });
const NOT_A_TIME = refuse(
	"invalid_input",
	"Type the day and the time like 2030-01-31 08:30, as your clock showed it.",
);

/*
 * The job's checklist and time (lane jobsched, D-185, D-186). The times the owner types are wall
 * times in the business's zone (UTC when none is set, as the pages say); they are kept in UTC.
 */
const WORK_ACTIONS: readonly (readonly [string, OfficeAction])[] = [
	[
		"job-checklist-add",
		officeAction(
			// Its length is the service's to judge, in its own words.
			z.strictObject({ job_id: text, label: z.string().max(2000) }),
			addChecklistItem,
			jobPageOf,
		),
	],
	[
		"job-checklist-tick",
		officeAction(
			ofLine.extend({ done: z.enum(["yes", "no"]) }),
			(services, { job_id, item_id, done }) =>
				setChecklistItemDone(services, {
					job_id,
					item_id,
					done: done === "yes",
				}),
			jobPageOf,
		),
	],
	[
		"job-checklist-move",
		officeAction(
			ofLine.extend({ direction: z.enum(["up", "down"]) }),
			moveChecklistItem,
			jobPageOf,
		),
	],
	[
		"job-checklist-remove",
		officeAction(ofLine, removeChecklistItem, jobPageOf),
	],
	[
		"job-checklist-template-save",
		officeAction(ofJob, saveChecklistTemplate, jobPageOf),
	],
	[
		"job-checklist-template-apply",
		officeAction(ofJob, applyChecklistTemplate, jobPageOf),
	],
	["job-clock-in", officeAction(ofJob, clockIn, jobPageOf)],
	["job-clock-out", officeAction(ofJob, clockOut, jobPageOf)],
	[
		"job-time-edit",
		officeAction(
			ofEntry.extend({ started: open, ended: open.optional() }),
			async (services, { job_id, entry_id, started, ended }) => {
				const zone = services.config.locale.timezone ?? "UTC";
				const started_at = parseLocalMinute(started, zone);
				const ended_at =
					ended === undefined ? null : parseLocalMinute(ended, zone);
				if (started_at === null || (ended !== undefined && ended_at === null))
					return NOT_A_TIME;
				return editTimeEntry(services, {
					job_id,
					entry_id,
					started_at,
					ended_at,
				});
			},
			jobPageOf,
		),
	],
	["job-time-remove", officeAction(ofEntry, removeTimeEntry, jobPageOf)],
];

export const JOB_ACTIONS: readonly (readonly [string, OfficeAction])[] = [
	[
		"change-order-draft",
		officeAction(
			z.strictObject({ job_id: text, title: text, lines: linesText }),
			(services, input) => draftChangeOrder(services, input, OWNER_PAGE),
			newRecord("change-orders", "change_order_id"),
		),
	],
	[
		"change-order-step",
		officeAction(
			seenOrder.extend({
				to: z.enum(["approved", "accepted", "declined", "cancelled"]),
			}),
			stepChangeOrder,
			orderPage,
		),
	],
	[
		"change-order-send",
		officeAction(
			seenOrder.extend({ channel: z.enum(CHANNELS) }),
			sendChangeOrder,
			orderPage,
		),
	],
	[
		"change-order-sent-myself",
		officeAction(
			seenOrder.extend({ channel: z.enum(CHANNELS) }),
			(services, input) =>
				sendChangeOrder(services, { ...input, by_owner: true }),
			orderPage,
		),
	],
	[
		"invoice-draft",
		officeAction(
			z.strictObject({
				contact_id: text,
				job_id: open,
				title: text,
				lines: linesText,
			}),
			(services, input) =>
				draftInvoiceFromLines(
					services,
					{ ...input, kind: input.job_id === "" ? "other" : "progress" },
					OWNER_PAGE,
				),
			newInvoice,
		),
	],
	[
		"invoice-job",
		officeAction(
			z.strictObject({
				job_id: text,
				what: z.enum(["estimate", "everything"]),
				change_order_ids: z
					.string()
					.max(4000)
					.transform((ids) => ids.split(",").filter((id) => id !== "")),
			}),
			(services, { job_id, what, change_order_ids }) =>
				draftJobInvoice(services, {
					job_id,
					include_estimate: true,
					change_order_ids: what === "everything" ? change_order_ids : [],
				}),
			newInvoice,
		),
	],
	[
		"invoice-change-order",
		officeAction(
			z.strictObject({ job_id: text, change_order_id: text }),
			(services, { job_id, change_order_id }) =>
				draftJobInvoice(services, {
					job_id,
					include_estimate: false,
					change_order_ids: [change_order_id],
				}),
			newInvoice,
		),
	],
	[
		"invoice-deposit",
		officeAction(
			z.strictObject({ estimate_id: text, amount: open, percent: open }),
			(services, input) =>
				draftDeposit(services, { ...input, owner_words: "" }, OWNER_PAGE),
			newInvoice,
		),
	],
	[
		"invoice-issue",
		officeAction(
			seenInvoice.extend({ due_on: text, channel: z.enum(CHANNELS) }),
			issueInvoice,
			invoicePage,
		),
	],
	[
		"invoice-sent-myself",
		officeAction(
			seenInvoice.extend({ due_on: text, channel: z.enum(CHANNELS) }),
			(services, input) => issueInvoice(services, { ...input, by_owner: true }),
			invoicePage,
		),
	],
	["invoice-void", officeAction(seenInvoice, voidInvoice, invoicePage)],
	[
		"invoice-dispute",
		officeAction(
			z.strictObject({ invoice_id: text, disputed: z.enum(["yes", "no"]) }),
			(services, { invoice_id, disputed }) =>
				setInvoiceDisputed(services, {
					invoice_id,
					disputed: disputed === "yes",
				}),
			invoicePage,
		),
	],
	[
		"payment-record",
		officeAction(
			z.strictObject({
				invoice_id: text,
				amount: text,
				method: z.enum(PAYMENT_METHODS),
				received_on: text,
			}),
			(services, input) => recordPayment(services, input),
			invoicePage,
		),
	],
	[
		"payment-take-back",
		officeAction(
			z.strictObject({ payment_id: text, invoice_id: text }),
			(services, { payment_id }) => reversePayment(services, { payment_id }),
			invoicePage,
		),
	],
	...WORK_ACTIONS,
	[
		"invoice-reminders",
		officeAction(
			z.strictObject({ on: z.enum(["yes", "no"]) }),
			(services, { on }) =>
				setExtraSwitch(services, {
					item_id: "invoice_reminders",
					enabled: on === "yes",
				}),
			"/invoices",
		),
	],
];
