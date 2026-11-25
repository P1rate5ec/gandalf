import { z } from "zod";
import { canonicalJson } from "../../domain/owner_agent/canonical.js";
import {
	FOLLOW_UP_OFFER_KINDS,
	followUpOfferWords,
} from "../../domain/pricing/follow_up_offer.js";
import { followUpsView } from "../../services/follow_ups/console.js";
import {
	activateOfferPolicy,
	createOfferPolicy,
} from "../../services/follow_ups/owner_offers.js";
import { activateNegotiationPolicy } from "../../services/owner/negotiation_policy.js";
import {
	deactivateNegotiationPolicy,
	listNegotiationPolicies,
} from "../../services/owner/negotiation_policy_admin.js";
import { CHANGED, NOT_FOUND, settle, uuid } from "./results.js";
import { type AnyOwnerTool, defineOwnerTool } from "./types.js";

/**
 * The money rules. A rule is decided in src/domain/pricing and stored as a version; the owner
 * turns one on with its exact amount or rules in front of him. No tool computes a price.
 */

const offer = {
	kind: z.enum(FOLLOW_UP_OFFER_KINDS),
	/** Integer minor units ("2500" is 25.00); null with a null currency names no reward. */
	amount_minor: z.int().positive().nullable(),
	currency: z
		.string()
		.regex(/^[A-Z]{3}$/)
		.nullable(),
};

type StoredOffer = {
	kind: string;
	amount_minor: number | null;
	currency: string | null;
};
const wordsOf = (o: StoredOffer): string | null => {
	const kind = FOLLOW_UP_OFFER_KINDS.find((k) => k === o.kind);
	return kind === undefined
		? null
		: (followUpOfferWords({ ...o, kind }) ?? null);
};

const listOffers = defineOwnerTool({
	name: "list_offer_policies",
	scope: "owner",
	description: "The offer policies, drafts and the active ones.",
	args: z.strictObject({}),
	effects: () => ["read"],
	summary: () => "look at the offer policies",
	async execute(ctx) {
		const v = await followUpsView(ctx.deps, { now: ctx.deps.clock.now() });
		return {
			status: "ok",
			data: {
				policies: v.policies.map((p) => ({
					policy_id: p.id,
					kind: p.kind,
					version: p.version,
					status: p.status,
					amount_minor: p.amount_minor,
					currency: p.currency,
					amount: wordsOf(p),
				})),
			},
		};
	},
});

const draftOffer = defineOwnerTool({
	name: "draft_offer_policy",
	scope: "owner",
	description:
		"Write down an offer policy as a draft: the amount the owner said, in minor units. Nothing uses it yet.",
	args: z.strictObject(offer),
	effects: () => ["draft"],
	summary: (a) => `draft a ${a.kind.replaceAll("_", " ")} policy`,
	execute: (ctx, a) => settle(createOfferPolicy(ctx.deps, a)),
});

const useOffer = defineOwnerTool({
	name: "use_offer_policy",
	scope: "owner",
	description:
		"Turn a draft offer policy on, with its exact amount. The owner is asked to approve it.",
	args: z.strictObject({ policy_id: uuid, ...offer }),
	effects: () => ["owner_rule"],
	summary: (a) =>
		`use a ${a.kind.replaceAll("_", " ")} offer of ${wordsOf(a) ?? "no amount"}`,
	async execute(ctx, a) {
		const v = await followUpsView(ctx.deps, { now: ctx.deps.clock.now() });
		const row = v.policies.find((p) => p.id === a.policy_id);
		if (row === undefined) return NOT_FOUND;
		if (
			row.kind !== a.kind ||
			row.amount_minor !== a.amount_minor ||
			row.currency !== a.currency
		)
			return CHANGED;
		return settle(activateOfferPolicy(ctx.deps, { policy_id: a.policy_id }));
	},
});

const showNegotiation = defineOwnerTool({
	name: "show_negotiation",
	scope: "owner",
	description:
		"Every negotiation policy version with its rules, and whether one is active. None active means negotiation is off.",
	args: z.strictObject({}),
	effects: () => ["read"],
	summary: () => "look at the negotiation rules",
	async execute(ctx) {
		const rows = await listNegotiationPolicies(ctx.deps);
		return {
			status: "ok",
			data: {
				active_version:
					rows.find((r) => r.status === "active")?.version ?? null,
				versions: rows.map((r) => ({
					policy_id: r.id,
					version: r.version,
					status: r.status,
					rules_json: canonicalJson(r.rules),
				})),
			},
		};
	},
});

const useNegotiation = defineOwnerTool({
	name: "use_negotiation_policy",
	scope: "owner",
	description:
		"Turn a draft negotiation version on, with its exact rules as show_negotiation gave them. The owner is asked to approve it.",
	args: z.strictObject({
		policy_id: uuid,
		version: z.int().positive(),
		rules_json: z.string().min(2).max(9000),
	}),
	effects: () => ["owner_rule"],
	summary: (a) => `turn negotiation ON with version ${a.version}`,
	async execute(ctx, a) {
		const rows = await listNegotiationPolicies(ctx.deps);
		const row = rows.find((r) => r.id === a.policy_id);
		if (row === undefined) return NOT_FOUND;
		if (row.version !== a.version || canonicalJson(row.rules) !== a.rules_json)
			return CHANGED;
		return settle(
			activateNegotiationPolicy(ctx.deps, {
				policy_id: a.policy_id,
				approved_by: "owner",
			}),
		);
	},
});

const offNegotiation = defineOwnerTool({
	name: "turn_off_negotiation",
	scope: "owner",
	description:
		"Retire the active negotiation version: negotiation is off. The owner is asked to approve it.",
	args: z.strictObject({ version: z.int().positive() }),
	effects: () => ["owner_rule"],
	summary: (a) => `turn negotiation off (version ${a.version})`,
	async execute(ctx, a) {
		const rows = await listNegotiationPolicies(ctx.deps);
		if (rows.find((r) => r.status === "active")?.version !== a.version)
			return CHANGED;
		const off = await deactivateNegotiationPolicy(ctx.deps);
		return off === undefined ? CHANGED : { status: "ok", data: off };
	},
});

export const MONEY_TOOLS: readonly AnyOwnerTool[] = [
	listOffers,
	draftOffer,
	useOffer,
	showNegotiation,
	useNegotiation,
	offNegotiation,
];
