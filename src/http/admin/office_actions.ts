import { z } from "zod";
import {
	draftEstimate,
	openJobFromEstimate,
	reviseEstimate,
	sendEstimate,
	stepEstimate,
} from "../../services/office/estimates.js";
import { CHANNELS } from "../../services/office/messages.js";
import { OWNER_PAGE } from "../../services/office/owner_words.js";
import {
	importPriceBookCsv,
	savePriceBookItem,
	setPriceBookItemActive,
} from "../../services/office/price_book.js";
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
import { JOB_ACTIONS } from "./office_job_actions.js";
import { SUPPLY_ACTIONS } from "./office_supply_actions.js";

/* The price book's and the estimates' actions, and the one map of every office action. */

const PRICE_BOOK: readonly (readonly [string, OfficeAction])[] = [
	[
		"price-book-save",
		officeAction(
			z.strictObject({
				code: text,
				description: text,
				unit: text,
				cost: open,
				price: text,
				tax_class: text,
			}),
			(services, input) => savePriceBookItem(services, input),
			"/price-book",
		),
	],
	[
		"price-book-use",
		officeAction(
			z.strictObject({ code: text, in_use: z.enum(["yes", "no"]) }),
			(services, { code, in_use }) =>
				setPriceBookItemActive(services, { code, active: in_use === "yes" }),
			"/price-book",
		),
	],
	[
		"price-book-import",
		officeAction(
			z.strictObject({ csv: z.string().min(1).max(1_000_000) }),
			(services, input) => importPriceBookCsv(services, input),
			"/price-book",
		),
	],
];

const seenEstimate = z.strictObject({
	estimate_id: text,
	version: shown,
	total_minor: shown,
});
const estimateText = {
	title: text,
	notes: z.string().trim().max(2000),
	/** D-166: the terms the customer agrees to; a form without the field keeps them. */
	terms: z.string().trim().max(4000).optional(),
	valid_until: open,
	lines: linesText,
};
const ESTIMATES: readonly (readonly [string, OfficeAction])[] = [
	[
		"estimate-draft",
		officeAction(
			z.strictObject({
				contact_id: text,
				lead_id: open,
				product_request_id: open,
				...estimateText,
			}),
			(services, input) => draftEstimate(services, input, OWNER_PAGE),
			newRecord("estimates", "estimate_id"),
		),
	],
	[
		"estimate-revise",
		officeAction(
			z.strictObject({ estimate_id: text, ...estimateText }),
			(services, input) =>
				reviseEstimate(services, { ...input, reopen: true }, OWNER_PAGE),
			recordPage("estimates", "estimate_id"),
		),
	],
	[
		"estimate-step",
		officeAction(
			seenEstimate.extend({
				to: z.enum(["approved", "accepted", "declined", "expired"]),
			}),
			stepEstimate,
			recordPage("estimates", "estimate_id"),
		),
	],
	[
		"estimate-send",
		officeAction(
			seenEstimate.extend({ channel: z.enum(CHANNELS) }),
			sendEstimate,
			recordPage("estimates", "estimate_id"),
		),
	],
	[
		"estimate-sent-myself",
		officeAction(
			seenEstimate.extend({ channel: z.enum(CHANNELS) }),
			(services, input) => sendEstimate(services, { ...input, by_owner: true }),
			recordPage("estimates", "estimate_id"),
		),
	],
	[
		"estimate-job",
		officeAction(
			z.strictObject({ estimate_id: text }),
			openJobFromEstimate,
			recordPage("estimates", "estimate_id"),
		),
	],
];

export const OFFICE_ACTIONS: ReadonlyMap<string, OfficeAction> = new Map([
	...PRICE_BOOK,
	...ESTIMATES,
	...JOB_ACTIONS,
	...SUPPLY_ACTIONS,
]);
