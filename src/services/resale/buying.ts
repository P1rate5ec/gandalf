import { and, desc, eq, sql } from "drizzle-orm";
import {
	buyingLimits,
	buyJudgements,
	buyLeads,
	contacts,
	stockItems,
	stockPurchases,
	tasks,
} from "../../db/schema.js";
import {
	evaluatePurchase,
	formatMoneyForSpeech,
	MAX_AMOUNT_MINOR_UNITS,
	moneyWithCode,
	overBuyingLimit,
	type PurchaseJudgement,
	parseBuyingLimits,
} from "../../domain/pricing/index.js";
import { plainLine } from "../../domain/resale/proposal.js";
import { MAX_STOCK } from "../../domain/resale/stock.js";
import { type DbOrTx, inTransaction, isUuid, type Tx } from "../deps.js";
import {
	audit,
	cleanText,
	done,
	no,
	type ResaleDeps,
	type ResaleResult,
} from "./common.js";
import { move } from "./movement.js";
import { currencyFor } from "./stock.js";

/*
 * Buying. Goods somebody offers are a lead; the system judges an asking price only under
 * limits the owner activated, and what it drafts is a proposal for him. Only he records a
 * purchase.
 */

type Lead = typeof buyLeads.$inferSelect;
const NO_LEAD = no("not_found", "There is no such buy lead.");

const line = (text: string | null, max: number): string | null => {
	const clean = cleanText(text, max);
	return clean === null ? null : plainLine(clean) || null;
};
const amountOk = (n: number | null): boolean =>
	n === null ||
	(Number.isSafeInteger(n) && n >= 0 && n <= MAX_AMOUNT_MINOR_UNITS);
const countOk = (n: number | null): boolean =>
	n === null || (Number.isSafeInteger(n) && n >= 1 && n <= MAX_STOCK);

export interface LeadFacts {
	readonly description: string | null;
	readonly category: string | null;
	readonly quantity: number | null;
	/** For one unit. */
	readonly asking_unit_minor: number | null;
	readonly currency: string | null;
}

function checked(deps: ResaleDeps, facts: LeadFacts): ResaleResult<LeadFacts> {
	if (!amountOk(facts.asking_unit_minor))
		return no("bad_amount", "The amount is out of range.");
	if (!countOk(facts.quantity))
		return no("bad_quantity", "The count is a whole number, one or more.");
	const currency = currencyFor(deps, facts.currency);
	if (!currency.ok) return currency;
	if (facts.asking_unit_minor !== null && currency.value === null)
		return no("currency_unknown", "Say which currency the price is in.");
	return done({
		...facts,
		description: cleanText(facts.description, 2000),
		category: line(facts.category, 60),
		currency: facts.asking_unit_minor === null ? null : currency.value,
	});
}

/** Goods the owner was offered. */
export async function addBuyLead(
	deps: ResaleDeps,
	input: LeadFacts & { readonly contact_id: string | null },
): Promise<ResaleResult<{ buy_lead_id: string }>> {
	const facts = checked(deps, input);
	if (!facts.ok) return facts;
	if (facts.value.description === null)
		return no("no_text", "Say what was offered.");
	return inTransaction(deps, async (tx) => {
		if (input.contact_id !== null) {
			const [contact] = isUuid(input.contact_id)
				? await tx
						.select({ id: contacts.id })
						.from(contacts)
						.where(eq(contacts.id, input.contact_id))
				: [];
			if (contact === undefined)
				return no("not_found", "There is no such contact.");
		}
		const id = deps.ids.uuid();
		const now = deps.clock.now();
		await tx.insert(buyLeads).values({
			id,
			source: "owner",
			contactId: input.contact_id,
			description: facts.value.description,
			category: facts.value.category,
			quantity: facts.value.quantity,
			askingUnitMinor: facts.value.asking_unit_minor,
			currency: facts.value.currency,
			createdAt: now,
			updatedAt: now,
		});
		await audit(tx, deps, "buy_lead_added", "buy_lead", id);
		return done({ buy_lead_id: id });
	});
}

async function lockLead(tx: Tx, id: string): Promise<Lead | undefined> {
	if (!isUuid(id)) return undefined;
	const [row] = await tx
		.select()
		.from(buyLeads)
		.where(eq(buyLeads.id, id))
		.for("update");
	return row;
}

/** What the owner found out about an open lead; null leaves a fact as it is. */
export async function updateBuyLead(
	deps: ResaleDeps,
	input: LeadFacts & { readonly buy_lead_id: string },
): Promise<ResaleResult<{ buy_lead_id: string }>> {
	const facts = checked(deps, input);
	if (!facts.ok) return facts;
	return inTransaction(deps, async (tx) => {
		const lead = await lockLead(tx, input.buy_lead_id);
		if (lead === undefined) return NO_LEAD;
		if (lead.status !== "open")
			return no("closed", `The lead is ${lead.status}.`);
		const f = facts.value;
		await tx
			.update(buyLeads)
			.set({
				description: f.description ?? lead.description,
				category: f.category ?? lead.category,
				quantity: f.quantity ?? lead.quantity,
				...(f.asking_unit_minor === null
					? {}
					: { askingUnitMinor: f.asking_unit_minor, currency: f.currency }),
				updatedAt: deps.clock.now(),
			})
			.where(eq(buyLeads.id, lead.id));
		await audit(tx, deps, "buy_lead_changed", "buy_lead", lead.id);
		return done({ buy_lead_id: lead.id });
	});
}

/** The active version; null when there is none, or it does not read as limits (fail closed). */
export async function activeLimits(db: DbOrTx) {
	const [row] = await db
		.select()
		.from(buyingLimits)
		.where(eq(buyingLimits.status, "active"));
	if (row === undefined) return null;
	const rules = parseBuyingLimits(row.rules);
	return rules.ok ? { version: row.version, rules: rules.value } : null;
}

function counterText(judged: PurchaseJudgement, lead: Lead): string | null {
	if (judged.counter_unit_minor === null || lead.currency === null) return null;
	const money = formatMoneyForSpeech(judged.counter_unit_minor, lead.currency);
	const priced = money.endsWith(lead.currency)
		? money
		: `${money} ${lead.currency}`;
	return `Thank you for the offer. We could pay ${priced}${(lead.quantity ?? 1) > 1 ? " each" : ""}. It is not final until the owner confirms it.`;
}

/** Judges the asking price on record and drafts a counter; both are for the owner only. */
export function judgeBuyLead(
	deps: ResaleDeps,
	input: { buy_lead_id: string },
): Promise<
	ResaleResult<{ judgement: PurchaseJudgement; counter_draft: string | null }>
> {
	return inTransaction(deps, async (tx) => {
		const lead = await lockLead(tx, input.buy_lead_id);
		if (lead === undefined) return NO_LEAD;
		if (lead.status !== "open")
			return no("closed", `The lead is ${lead.status}.`);
		const judgement = evaluatePurchase({
			limits: await activeLimits(tx),
			category: lead.category,
			quantity: lead.quantity,
			asking_unit_minor: lead.askingUnitMinor,
			currency: lead.currency,
		});
		const counter_draft = counterText(judgement, lead);
		const now = deps.clock.now();
		await tx.insert(buyJudgements).values({
			id: deps.ids.uuid(),
			buyLeadId: lead.id,
			limitsVersion: judgement.version,
			decision: judgement.decision,
			reason: judgement.reason,
			askingUnitMinor: lead.askingUnitMinor,
			counterUnitMinor: judgement.counter_unit_minor,
			quantity: lead.quantity,
			currency: lead.currency,
			at: now,
		});
		await tx
			.update(buyLeads)
			.set({ counterDraft: counter_draft, updatedAt: now })
			.where(eq(buyLeads.id, lead.id));
		await audit(tx, deps, "buy_lead_judged", "buy_lead", lead.id, {
			decision: judgement.decision,
			version: judgement.version,
		});
		return done({ judgement, counter_draft });
	});
}

export function declineBuyLead(
	deps: ResaleDeps,
	input: { buy_lead_id: string },
): Promise<ResaleResult<{ buy_lead_id: string }>> {
	return inTransaction(deps, async (tx) => {
		const lead = await lockLead(tx, input.buy_lead_id);
		if (lead === undefined) return NO_LEAD;
		if (lead.status !== "open")
			return no("closed", `The lead is ${lead.status}.`);
		await tx
			.update(buyLeads)
			.set({ status: "declined", updatedAt: deps.clock.now() })
			.where(eq(buyLeads.id, lead.id));
		await audit(tx, deps, "buy_lead_declined", "buy_lead", lead.id);
		return done({ buy_lead_id: lead.id });
	});
}

/** What the owner bought: units on hand at their cost, on an item he has still to confirm. */
export function recordPurchase(
	deps: ResaleDeps,
	input: {
		readonly buy_lead_id: string | null;
		/** His words for the thing. */
		readonly owner_words: string | null;
		readonly quantity: number;
		readonly unit_cost_minor: number;
		readonly currency: string | null;
		readonly provenance: string | null;
	},
): Promise<ResaleResult<{ item_id: string; over_limit: boolean | null }>> {
	return inTransaction(deps, async (tx) => {
		if (!countOk(input.quantity))
			return no("bad_quantity", "The count is a whole number, one or more.");
		if (!amountOk(input.unit_cost_minor))
			return no("bad_amount", "The amount is out of range.");
		const currency = currencyFor(deps, input.currency);
		if (!currency.ok) return currency;
		if (currency.value === null)
			return no("currency_unknown", "Say which currency the price is in.");
		let lead: Lead | undefined;
		if (input.buy_lead_id !== null) {
			lead = await lockLead(tx, input.buy_lead_id);
			if (lead === undefined) return NO_LEAD;
			if (lead.status !== "open")
				return no("closed", `The lead is ${lead.status}.`);
		}
		const words =
			cleanText(input.owner_words, 2000) ?? lead?.description ?? null;
		if (words === null) return no("no_text", "Say what was bought.");
		const limits = await activeLimits(tx);
		const over_limit = overBuyingLimit({
			limits,
			category: lead?.category ?? null,
			quantity: input.quantity,
			asking_unit_minor: input.unit_cost_minor,
			currency: currency.value,
		});
		const now = deps.clock.now();
		const item_id = deps.ids.uuid();
		const [item] = await tx
			.insert(stockItems)
			.values({
				id: item_id,
				ownerWords: words,
				category: lead?.category ?? null,
				unitCostMinor: input.unit_cost_minor,
				currency: currency.value,
				provenance: line(input.provenance, 300),
				createdAt: now,
				updatedAt: now,
			})
			.returning();
		const purchase_id = deps.ids.uuid();
		const moved =
			item !== undefined &&
			(await move(tx, deps, item, {
				kind: "purchase",
				deltas: { on_hand: input.quantity },
				source_id: purchase_id,
			}));
		if (moved === false) throw new Error("a new item took no units");
		await tx.insert(stockPurchases).values({
			id: purchase_id,
			buyLeadId: lead?.id ?? null,
			itemId: item_id,
			quantity: input.quantity,
			unitCostMinor: input.unit_cost_minor,
			currency: currency.value,
			limitsVersion: limits?.version ?? null,
			overLimit: over_limit,
			recordedBy: "owner",
			at: now,
		});
		if (lead !== undefined)
			await tx
				.update(buyLeads)
				.set({ status: "bought", updatedAt: now })
				.where(eq(buyLeads.id, lead.id));
		await audit(tx, deps, "purchase_recorded", "stock_item", item_id, {
			quantity: input.quantity,
			over_limit,
		});
		return done({ item_id, over_limit });
	});
}

const INVALID = no(
	"invalid_limits",
	"Limits need a currency and, per category, a maximum, an opening share under 10000 and a largest count.",
);

/** A draft version: it judges nothing until the owner activates it. */
export async function draftLimits(
	deps: ResaleDeps,
	rules: unknown,
): Promise<ResaleResult<{ version: number }>> {
	const parsed = parseBuyingLimits(rules);
	if (!parsed.ok) return INVALID;
	const configured = deps.config.locale.currency;
	if (configured !== undefined && configured !== parsed.value.currency)
		return no("other_currency", `Amounts are in ${configured}.`);
	return inTransaction(deps, async (tx) => {
		await tx.execute(
			sql`select pg_advisory_xact_lock(hashtext('buying_limits'))`,
		);
		const [top] = await tx
			.select({ version: buyingLimits.version })
			.from(buyingLimits)
			.orderBy(desc(buyingLimits.version))
			.limit(1);
		const version = (top?.version ?? 0) + 1;
		const id = deps.ids.uuid();
		await tx.insert(buyingLimits).values({
			id,
			version,
			rules: parsed.value,
			createdAt: deps.clock.now(),
		});
		await audit(tx, deps, "buying_limits_drafted", "buying_limits", id, {
			version,
		});
		return done({ version });
	});
}

/** The owner's word that a version counts from now on; null turns judging off. */
export function activateLimits(
	deps: ResaleDeps,
	version: number | null,
): Promise<ResaleResult<{ version: number | null }>> {
	return inTransaction(deps, async (tx) => {
		await tx.execute(
			sql`select pg_advisory_xact_lock(hashtext('buying_limits'))`,
		);
		const now = deps.clock.now();
		const [row] =
			version === null
				? []
				: await tx
						.select()
						.from(buyingLimits)
						.where(eq(buyingLimits.version, version));
		if (version !== null) {
			if (row === undefined)
				return no("not_found", "There is no such version.");
			if (row.status !== "draft")
				return no("not_a_draft", `Version ${version} is ${row.status}.`);
			if (!parseBuyingLimits(row.rules).ok) return INVALID;
		}
		await tx
			.update(buyingLimits)
			.set({ status: "retired" })
			.where(eq(buyingLimits.status, "active"));
		if (row !== undefined)
			await tx
				.update(buyingLimits)
				.set({ status: "active", approvedBy: "owner", approvedAt: now })
				.where(
					and(eq(buyingLimits.id, row.id), eq(buyingLimits.status, "draft")),
				);
		await audit(
			tx,
			deps,
			version === null ? "buying_limits_off" : "buying_limits_activated",
			"buying_limits",
			row?.id ?? "none",
			{ version },
		);
		return done({ version });
	});
}

/** A version's limits as the owner reads them; null reads the one in force. */
export async function limitsFacts(
	deps: ResaleDeps,
	version: number | null,
): Promise<
	{ version: number; currency: string; limits: string[] } | undefined
> {
	const [row] = await deps.db
		.select()
		.from(buyingLimits)
		.where(
			version === null
				? eq(buyingLimits.status, "active")
				: eq(buyingLimits.version, version),
		);
	const rules = row === undefined ? undefined : parseBuyingLimits(row.rules);
	if (row === undefined || rules === undefined || !rules.ok) return undefined;
	const { currency, categories } = rules.value;
	return {
		version: row.version,
		currency,
		limits: limitLines(
			currency,
			Object.entries(categories).map(([category, rule]) => ({
				category,
				...rule,
			})),
		),
	};
}

export const limitLines = (
	currency: string,
	categories: readonly {
		readonly category: string;
		readonly maximum_unit_minor: number;
		readonly opening_bps: number;
		readonly maximum_quantity: number;
	}[],
): string[] =>
	[...categories]
		.sort((a, b) => (a.category < b.category ? -1 : 1))
		.map(
			(c) =>
				`${c.category}: at most ${moneyWithCode(c.maximum_unit_minor, currency)} each, a counter opens at ${c.opening_bps / 100} percent of it, at most ${c.maximum_quantity}`,
		);

export const listLimits = (deps: ResaleDeps) =>
	deps.db
		.select()
		.from(buyingLimits)
		.orderBy(desc(buyingLimits.version))
		.limit(50);

export function listBuyLeads(deps: ResaleDeps, limit = 100) {
	return deps.db
		.select({ lead: buyLeads, caller_words: tasks.body })
		.from(buyLeads)
		.leftJoin(tasks, eq(tasks.id, buyLeads.taskId))
		.orderBy(desc(buyLeads.updatedAt), desc(buyLeads.id))
		.limit(limit);
}

export const judgementsOf = (deps: ResaleDeps, buy_lead_id: string) =>
	deps.db
		.select()
		.from(buyJudgements)
		.where(eq(buyJudgements.buyLeadId, buy_lead_id))
		.orderBy(desc(buyJudgements.at));
