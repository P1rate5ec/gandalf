import { createHash } from "node:crypto";
import { z } from "zod";
import { checkRelativePath } from "../../domain/owner_agent/paths.js";
import {
	checkPriceBookCsv,
	importPriceBookCsv,
	priceBookChanges,
	savePriceBookItem,
	searchPriceBook,
	setPriceBookItemActive,
} from "../../services/office/price_book.js";
import { SHA256_ARG } from "../../services/owner/sha256_fields.js";
import {
	amount,
	found,
	originOf,
	outside,
	ownerWords,
	settle,
} from "./office_common.js";
import { ESTIMATE_TOOLS } from "./office_estimate_tools.js";
import { JOB_TOOLS } from "./office_job_tools.js";
import { MONEY_TOOLS } from "./office_money_tools.js";
import { PHOTO_TOOLS } from "./office_photo_tools.js";
import { SUPPLY_TOOLS } from "./office_supply_tools.js";
import {
	type AnyOwnerTool,
	defineOwnerTool,
	type OwnerToolContext,
} from "./types.js";

/**
 * The price book, for the owner's agents. A price is the owner's: it comes from their file or
 * from words they said, and every change waits for their yes.
 */

const path = z.string().min(1).max(1024).describe("relative to the workspace");
const refusePath = (args: { path: string }): string | undefined => {
	const checked = checkRelativePath(args.path, "read");
	return checked.ok ? undefined : checked.code;
};
const sha256 = (text: string) =>
	createHash("sha256").update(text, "utf8").digest("hex");
const FILE_CHANGED = { status: "refused", code: "file_changed" } as const;
const NO_WORKSPACE = { status: "refused", code: "not_available" } as const;
const readCsv = async (ctx: OwnerToolContext, file: string) =>
	ctx.workspace === undefined ? undefined : ctx.workspace.read(file);

const search = defineOwnerTool({
	name: "price_book_search",
	scope: "owner",
	description:
		"Find price book items by code or description; an empty query lists the first ones. An item that is not here has no price.",
	args: z.strictObject({ query: z.string().max(100) }),
	effects: () => ["read"],
	summary: () => "search the price book",
	async execute(ctx, args) {
		const rows = await searchPriceBook(ctx.deps, args.query, 40);
		return found(
			{
				items: rows.map((r) => ({
					code: r.code,
					unit: r.unit,
					price_minor: r.price_minor,
					cost_minor: r.cost_minor,
					currency: r.currency,
					tax_class: r.tax_class,
				})),
			},
			rows.map((r) =>
				outside("price_book.record", r.code, { description: r.description }),
			),
		);
	},
});

const setItem = defineOwnerTool({
	name: "price_book_set_item",
	scope: "owner",
	description:
		"Add or change one price book item, from a price the owner stated. The owner is asked to approve it.",
	args: z.strictObject({
		code: z.string().min(1).max(40),
		description: z.string().min(1).max(200),
		unit: z.string().min(1).max(20),
		price: amount,
		cost: z.string().max(20).describe('what it costs the business, or ""'),
		tax_class: z.enum(["standard", "exempt"]),
		owner_words: ownerWords,
	}),
	effects: () => ["crm_record"],
	summary: (a) =>
		`set the price of ${a.code} to ${a.price} per ${a.unit}${a.cost === "" ? "" : `, cost ${a.cost}`}`,
	execute: (ctx, { owner_words, ...item }) =>
		settle(
			savePriceBookItem(ctx.deps, item, {
				origin: originOf(ctx),
				words: owner_words,
			}),
		),
});

const useItem = defineOwnerTool({
	name: "price_book_use_item",
	scope: "owner",
	description:
		"Take a price book item out of use, or back into use. The owner is asked to approve it.",
	args: z.strictObject({
		code: z.string().min(1).max(40),
		in_use: z.boolean(),
	}),
	effects: () => ["crm_record"],
	summary: (a) =>
		`${a.in_use ? "put" : "take"} ${a.code} ${a.in_use ? "back into" : "out of"} use in the price book`,
	execute: (ctx, a) =>
		settle(
			setPriceBookItemActive(ctx.deps, { code: a.code, active: a.in_use }),
		),
});

const checkFile = defineOwnerTool({
	name: "price_book_check_file",
	scope: "owner",
	description:
		"Read a price book CSV of the workspace and say what importing it would do, or name every bad row. Stores nothing.",
	args: z.strictObject({ path }),
	effects: () => ["read"],
	summary: () => "check a price book file",
	refuse: (a) => refusePath(a),
	async execute(ctx, args) {
		const csv = await readCsv(ctx, args.path);
		if (csv === undefined) return NO_WORKSPACE;
		const checked = await checkPriceBookCsv(ctx.deps, { csv });
		return checked.ok
			? found({ sha256: sha256(csv), ...checked.value })
			: {
					status: "refused",
					code: checked.error.code,
					data: { message: checked.error.message },
				};
	},
});

const importFile = defineOwnerTool({
	name: "price_book_import_file",
	scope: "owner",
	description:
		"Import the price book CSV that price_book_check_file just read, with the sha256 and counts it gave. Every new or changed price has to be in the owner's own words in this conversation; a file of the owner's own goes in on the price book page. The owner is asked to approve each price.",
	args: z.strictObject({
		path,
		sha256: SHA256_ARG,
		added: z.number().int().min(0),
		changed: z.number().int().min(0),
	}),
	effects: () => ["crm_record"],
	summary: (a) =>
		`import the price book file: ${a.added} items added, ${a.changed} changed`,
	refuse: (a) => refusePath(a),
	sha256: {
		server: async (ctx, args) => {
			const csv = await readCsv(ctx, args.path);
			return { sha256: csv === undefined ? undefined : sha256(csv) };
		},
		changed: FILE_CHANGED,
	},
	async record(ctx, args) {
		const csv = await readCsv(ctx, args.path);
		if (csv === undefined) return { ok: false, result: NO_WORKSPACE };
		if (sha256(csv) !== args.sha256) return { ok: false, result: FILE_CHANGED };
		const seen = await priceBookChanges(ctx.deps, {
			csv,
			origin: originOf(ctx),
		});
		if (!seen.ok)
			return { ok: false, result: await settle(Promise.resolve(seen)) };
		const { added, changed, changes } = seen.value;
		return { ok: true, record: { added, changed, changes } };
	},
	async execute(ctx, args, record) {
		const csv = await readCsv(ctx, args.path);
		if (csv === undefined) return NO_WORKSPACE;
		if (sha256(csv) !== args.sha256) return FILE_CHANGED;
		return settle(
			importPriceBookCsv(ctx.deps, {
				csv,
				origin: originOf(ctx),
				expect: {
					added: args.added,
					changed: args.changed,
					...(record === undefined
						? {}
						: { changes: record.changes as readonly string[] }),
				},
			}),
		);
	},
});

export const PRICE_BOOK_TOOLS: readonly AnyOwnerTool[] = [
	search,
	setItem,
	useItem,
	checkFile,
	importFile,
];

export const OFFICE_TOOLS: readonly AnyOwnerTool[] = [
	...PRICE_BOOK_TOOLS,
	...ESTIMATE_TOOLS,
	...JOB_TOOLS,
	...SUPPLY_TOOLS,
	...PHOTO_TOOLS,
	...MONEY_TOOLS,
];
