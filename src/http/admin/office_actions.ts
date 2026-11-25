import { z } from "zod";
import type { ServiceDeps } from "../../services/deps.js";
import type { OwnerResult } from "../../services/follow_ups/owner_common.js";
import {
	draftEstimate,
	openJobFromEstimate,
	reviseEstimate,
	sendEstimate,
	stepEstimate,
} from "../../services/office/estimates.js";
import type { LineInput } from "../../services/office/lines.js";
import { CHANNELS } from "../../services/office/messages.js";
import { OWNER_PAGE } from "../../services/office/owner_words.js";
import {
	importPriceBookCsv,
	savePriceBookItem,
	setPriceBookItemActive,
} from "../../services/office/price_book.js";

/** "CODE | quantity | markup" or "what | quantity | unit | price | tax | markup", one a line. */
export const linesText = z
	.string()
	.max(20_000)
	.transform((value, ctx): LineInput[] => {
		const rows = value
			.split(/\r?\n/)
			.map((row) => row.trim())
			.filter((row) => row !== "");
		if (rows.length === 0 || rows.length > 60) {
			ctx.addIssue({ code: "custom", message: "no lines" });
			return z.NEVER;
		}
		return rows.map((row) => {
			const f = row.split("|").map((part) => part.trim());
			const own = f.length > 3;
			return {
				item_code: own ? "" : (f[0] ?? ""),
				description: own ? (f[0] ?? "") : "",
				quantity: f[1] ?? "",
				unit: own ? (f[2] ?? "") : "",
				amount: own ? (f[3] ?? "") : "",
				tax_class: own && f[4] === "exempt" ? "exempt" : "standard",
				markup_percent: (own ? f[5] : f[2]) ?? "",
				owner_words: "",
			};
		});
	});

/*
 * The owner's office actions, by name: which fields a form sends, which service answers and
 * which page comes next. A form on these pages is the owner's own word (they signed in). The
 * services validate again and decide; nothing is decided here.
 */

export interface OfficeAction {
	run(
		services: ServiceDeps,
		fields: unknown,
	): Promise<OwnerResult<unknown>> | undefined;
	/** Where to go next: fixed, or made from an id the service gave or the form sent. */
	back(fields: Readonly<Record<string, unknown>>, value: unknown): string;
}

/** undefined: the form's fields are not the action's fields. */
export function officeAction<S extends z.ZodType>(
	schema: S,
	run: (
		services: ServiceDeps,
		input: z.output<S>,
	) => Promise<OwnerResult<unknown>>,
	back: string | OfficeAction["back"],
): OfficeAction {
	return {
		run(services, fields) {
			const parsed = schema.safeParse(fields ?? {});
			return parsed.success ? run(services, parsed.data) : undefined;
		},
		back: typeof back === "string" ? () => back : back,
	};
}

export const text = z.string().trim().min(1).max(600);
export const open = z.string().trim().max(600);
/** A record's page, when the form sent its id. */
export const recordPage =
	(folder: string, field: string): OfficeAction["back"] =>
	(fields) => {
		const id = fields[field];
		return typeof id === "string" && /^[0-9a-f-]{36}$/.test(id)
			? `/${folder}/${id}`
			: `/${folder}`;
	};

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

/** The whole number a form sends back: what the owner was shown. */
export const shown = z
	.string()
	.regex(/^\d{1,10}$/)
	.transform(Number);

const seenEstimate = z.strictObject({
	estimate_id: text,
	version: shown,
	total_minor: shown,
});
const estimateText = {
	title: text,
	notes: z.string().trim().max(2000),
	valid_until: open,
	lines: linesText,
};
const newRecord =
	(folder: string, field: string): OfficeAction["back"] =>
	(_fields, value) =>
		recordPage(folder, field)(value as Record<string, unknown>, value);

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
]);
