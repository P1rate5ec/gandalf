import { z } from "zod";
import { ESTIMATE_STATES } from "../../domain/office/vocabulary.js";
import { formatMoneyForSpeech } from "../../domain/pricing/index.js";
import {
	type EstimateRow,
	getEstimate,
	listEstimates,
} from "../../services/office/estimate_views.js";
import {
	draftEstimate,
	openJobFromEstimate,
	reviseEstimate,
	sendEstimate,
	stepEstimate,
} from "../../services/office/estimates.js";
import type { PricedLine } from "../../services/office/lines.js";
import { CHANNELS } from "../../services/office/messages.js";
import {
	found,
	originOf,
	outside,
	settle,
	uuid,
	uuidOrBlank,
} from "./office_common.js";
import { type AnyOwnerTool, defineOwnerTool } from "./types.js";

/**
 * Estimates, for the owner's agents. Drafting is free: nothing is priced except from the price
 * book or words the owner said. Every act that counts (approved, sent, accepted, declined, a
 * job opened) waits for the owner's yes to exactly the number, version and total read out.
 */

export const line = z.strictObject({
	item_code: z.string().max(40).describe('a price book code, or ""'),
	description: z
		.string()
		.max(200)
		.describe('"" takes the price book\'s own words'),
	quantity: z.string().max(20).describe("a plain decimal such as 2.5"),
	unit: z.string().max(20).describe('"" with an item_code'),
	amount: z
		.string()
		.max(20)
		.describe('the price of one unit the owner stated; "" with an item_code'),
	tax_class: z.enum(["standard", "exempt"]),
	markup_percent: z
		.string()
		.max(10)
		.describe('only a markup the owner stated, or ""'),
	owner_words: z
		.string()
		.max(600)
		.describe(
			'the owner\'s own words that state the amount and the markup, copied exactly, one quote per line; "" for a plain price book line',
		),
});
export const lines = z.array(line).min(1).max(60);

const title = z.string().min(1).max(200);
const notes = z.string().max(2000).describe('shown to the customer, or ""');
const validUntil = z
	.string()
	.max(10)
	.describe('the last day it holds, such as 2030-01-31, or ""');
const seen = {
	estimate_id: uuid,
	number: z.number().int().positive(),
	version: z.number().int().positive(),
	total_minor: z.number().int().min(0),
};
/** The number behind `total_minor` is checked against the stored document when it runs. */
export const spoken = (total_minor: number): string =>
	formatMoneyForSpeech(total_minor, "CAD").replace("$", "");

export const lineData = (l: PricedLine) => ({
	quantity: l.quantity,
	unit: l.unit,
	unit_minor: l.unit_minor,
	markup_bps: l.markup_bps,
	amount_minor: l.amount_minor,
	tax_class: l.tax_class,
	price_source: l.price_source,
});

const rowData = (r: EstimateRow) => ({
	estimate_id: r.id,
	number: r.number,
	version: r.version,
	state: r.state,
	contact_id: r.contact_id,
	lead_id: r.lead_id,
	product_request_id: r.product_request_id,
	job_id: r.job_id,
	currency: r.currency,
	subtotal_minor: r.subtotal_minor,
	tax_status: r.tax_status,
	tax_minor: r.tax_minor,
	total_minor: r.total_minor,
	valid_until: r.valid_until,
	past_date: r.past_date,
	sent_at: r.sent_at,
});

const draft = defineOwnerTool({
	name: "estimate_draft",
	scope: "owner",
	description:
		"Draft an estimate from price book items or prices the owner stated. Never a price of your own: without one, ask the owner. Nothing is sent.",
	args: z.strictObject({
		contact_id: uuid,
		lead_id: uuidOrBlank,
		product_request_id: uuidOrBlank,
		title,
		notes,
		valid_until: validUntil,
		lines,
	}),
	effects: () => ["draft"],
	summary: () => "draft an estimate",
	execute: (ctx, args) => settle(draftEstimate(ctx.deps, args, originOf(ctx))),
});

const revise = defineOwnerTool({
	name: "estimate_revise",
	scope: "owner",
	description:
		"Replace an estimate with a new version. reopen false changes a draft; reopen true takes back an approval or a sending, and the owner is asked.",
	args: z.strictObject({
		estimate_id: uuid,
		reopen: z.boolean(),
		title,
		notes,
		valid_until: validUntil,
		lines,
	}),
	effects: (a) => (a.reopen ? ["crm_record"] : ["draft"]),
	summary: (a) =>
		a.reopen
			? "take an estimate back and make a new version"
			: "change a draft estimate",
	execute: (ctx, args) => settle(reviseEstimate(ctx.deps, args, originOf(ctx))),
});

const list = defineOwnerTool({
	name: "estimates_list",
	scope: "owner",
	description: "Estimates, newest first; any state or one.",
	args: z.strictObject({ state: z.enum(["any", ...ESTIMATE_STATES]) }),
	effects: () => ["read"],
	summary: () => "list estimates",
	async execute(ctx, args) {
		const rows = (
			await listEstimates(
				ctx.deps,
				args.state === "any" ? undefined : [args.state],
			)
		).slice(0, 50);
		return found(
			{ estimates: rows.map(rowData) },
			rows.map((r) =>
				outside("estimates.record", r.id, {
					title: r.title,
					customer: r.contact_name,
				}),
			),
		);
	},
});

const get = defineOwnerTool({
	name: "estimate_get",
	scope: "owner",
	description: "One estimate with its lines.",
	args: z.strictObject({ estimate_id: uuid }),
	effects: () => ["read"],
	summary: () => "read an estimate",
	async execute(ctx, args) {
		const view = await getEstimate(ctx.deps, args.estimate_id);
		if (view === undefined) return { status: "refused", code: "not_found" };
		return found({ ...rowData(view), lines: view.lines.map(lineData) }, [
			outside("estimates.record", view.id, {
				title: view.title,
				customer: view.contact_name,
				notes: view.notes,
			}),
			...view.lines.map((l, i) =>
				outside("estimates.line", `${i + 1}`, { description: l.description }),
			),
		]);
	},
});

const step = defineOwnerTool({
	name: "estimate_step",
	scope: "owner",
	description:
		"Record what the owner or the customer decided: approved (by the owner, before sending), accepted, declined or expired. The owner is asked to approve it.",
	args: z.strictObject({
		...seen,
		to: z.enum(["approved", "accepted", "declined", "expired"]),
	}),
	effects: () => ["crm_record"],
	summary: (a) =>
		`mark estimate ${a.number}, version ${a.version}, total ${spoken(a.total_minor)}, as ${a.to}`,
	execute: (ctx, a) => settle(stepEstimate(ctx.deps, a)),
});

const send = defineOwnerTool({
	name: "estimate_send",
	scope: "owner",
	description:
		"Send an approved estimate: sms or email puts it in the outbox; paper or in_person records that the owner handed it over. The owner is asked to approve it.",
	args: z.strictObject({ ...seen, channel: z.enum(CHANNELS) }),
	effects: () => ["send", "crm_record"],
	summary: (a) =>
		`send estimate ${a.number}, version ${a.version}, total ${spoken(a.total_minor)}, by ${a.channel.replace("_", " ")}`,
	execute: (ctx, a) => settle(sendEstimate(ctx.deps, a)),
});

const openJob = defineOwnerTool({
	name: "estimate_open_job",
	scope: "owner",
	description:
		"Open the job of an accepted estimate. The owner is asked to approve it.",
	args: z.strictObject({ estimate_id: uuid }),
	effects: () => ["crm_record"],
	summary: () => "open the job of an accepted estimate",
	execute: (ctx, a) => settle(openJobFromEstimate(ctx.deps, a)),
});

export const ESTIMATE_TOOLS: readonly AnyOwnerTool[] = [
	draft,
	revise,
	list,
	get,
	step,
	send,
	openJob,
];
