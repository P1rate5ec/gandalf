import { and, asc, eq, gt } from "drizzle-orm";
import { describeFailure } from "../../db/describe_failure.js";
import { ownerAgentApprovals } from "../../db/schema.js";
import type { ServiceDeps } from "../deps.js";
import {
	campaignHoldsCard,
	listPreparedCampaigns,
	MAX_CAMPAIGNS,
} from "../follow_ups/campaign_shown.js";
import {
	listWaitingFollowUps,
	MAX_WAITING_FOLLOW_UPS,
} from "../follow_ups/waiting.js";
import { listProposals, MAX_PROPOSALS } from "../owner_day/facts.js";
import { MAX_REQUESTS, requestsWaiting } from "../resale/desk.js";
import { isAboutVisit } from "../visit_messages.js";
import type {
	ApprovalItem,
	ApprovalKind,
	Approvals,
	MessagePort,
} from "./approvals_types.js";
import { readCarried } from "./release.js";

/*
 * Everything that waits for the owner's yes, in one order. Reads only. Each of the six sources is
 * read on its own: one that cannot be read is named, never shown as empty, and takes nothing of the
 * others with it.
 */

/** The most the port gives (src/services/owner/outbound_approval.ts). */
const MAX_MESSAGES = 200;
const MAX_ASSISTANT = 50;

interface Read {
	readonly items: readonly ApprovalItem[];
	/** Read to the most that is read of it. */
	readonly full: boolean;
	/** What the assistant's open questions are about, by kind and id; its own lines stand for themselves. */
	readonly asks?: ReadonlyMap<string, readonly string[]>;
}

const NOT_YET = { assistant_asks: false } as const;
const about = (kind: ApprovalKind, id: string) => `${kind}:${id}`;

async function messages(deps: ServiceDeps, port: MessagePort): Promise<Read> {
	const rows = await port.list();
	// A message whose document could not be read is not listed: a yes would cover it unseen.
	const carried = await readCarried(
		deps,
		rows.map((row) => row.id),
	);
	return {
		full: rows.length >= MAX_MESSAGES,
		items: rows.map((row) => {
			const document = carried.get(row.id) ?? null;
			return {
				...NOT_YET,
				kind: "message",
				id: row.id,
				group: document === null ? 1 : 0,
				created_at: row.created_at,
				expires_at: null,
				if_nothing: "It waits here and does not go out.",
				link: null,
				channel: row.channel,
				to: row.to,
				recipient_name: row.recipient_name,
				contact_id: row.contact_id,
				template: row.template,
				body: row.body,
				content_sha256: row.content_sha256,
				document,
				about_visit: isAboutVisit(row.template),
			};
		}),
	};
}

async function followUps(deps: ServiceDeps): Promise<Read> {
	const rows = await listWaitingFollowUps(deps);
	return {
		full: rows.length >= MAX_WAITING_FOLLOW_UPS,
		items: rows.map((row) => ({
			...NOT_YET,
			kind: "follow_up",
			id: row.queue_id,
			group: row.carries_money ? 0 : 1,
			created_at: row.created_at,
			expires_at: row.latest_at,
			if_nothing: "It waits here.",
			link: null,
			trigger_id: row.trigger_id,
			channel: row.channel,
			to: row.to,
			recipient_name: row.recipient_name,
			contact_id: row.contact_id,
			body: row.body,
			payload_sha256: row.payload_sha256,
			shown_sha256: row.shown_sha256,
			can_approve: row.can_approve,
		})),
	};
}

async function campaigns(deps: ServiceDeps): Promise<Read> {
	const rows = await listPreparedCampaigns(deps);
	// No Approve for words that hold a card number; the approve checks again (owner_campaigns).
	const holding = new Set<string>();
	for (const row of rows)
		if (await campaignHoldsCard(deps.db, row.run_id)) holding.add(row.run_id);
	return {
		full: rows.length >= MAX_CAMPAIGNS,
		items: rows.map((row) => ({
			...NOT_YET,
			kind: "campaign",
			id: row.run_id,
			group: 1,
			created_at: row.created_at,
			expires_at: row.lapses_at,
			if_nothing: "It lapses.",
			link: null,
			trigger_id: row.trigger_id,
			subject: row.subject,
			audience_count: row.audience_count,
			templates: row.templates,
			first_names: row.first_names,
			content_sha256: row.content_sha256,
			can_approve: !holding.has(row.run_id),
		})),
	};
}

async function buyerRequests(deps: ServiceDeps): Promise<Read> {
	const rows = await requestsWaiting(deps);
	return {
		full: rows.length >= MAX_REQUESTS,
		items: rows.map((row) => ({
			...NOT_YET,
			kind: "buyer_request",
			id: row.product_request_id,
			group: 0,
			created_at: row.created_at,
			expires_at: null,
			if_nothing: "It waits.",
			link: "/resale",
			product: row.product,
			quantity: row.quantity,
			asks_for: row.kind,
			unit_price_minor: row.unit_price_minor,
			currency: row.currency,
		})),
	};
}

async function proposedFacts(deps: ServiceDeps): Promise<Read> {
	const rows = await listProposals(deps, "proposed");
	return {
		full: rows.length >= MAX_PROPOSALS,
		items: rows.map((row) => ({
			...NOT_YET,
			kind: "proposed_fact",
			id: row.id,
			group: 1,
			created_at: row.createdAt,
			expires_at: null,
			if_nothing: "It waits.",
			link: "/unanswered",
			words: row.words,
		})),
	};
}

/** Which item each of the assistant's actions is about, and the field that names it (C8). */
const ASKS: ReadonlyMap<string, readonly [field: string, kind: ApprovalKind]> =
	new Map([
		["outgoing_release", ["message_id", "message"]],
		["outgoing_drop", ["message_id", "message"]],
		["release_message", ["queue_id", "follow_up"]],
		["drop_message", ["queue_id", "follow_up"]],
		["start_campaign", ["campaign_id", "campaign"]],
		["cancel_campaign", ["campaign_id", "campaign"]],
	]);

/** The item a question names; undefined when its payload cannot be read: the line then stands. */
function askedAbout(action: string, payload: string): string | undefined {
	const found = ASKS.get(action);
	if (found === undefined) return undefined;
	const [field, kind] = found;
	let read: unknown;
	try {
		read = JSON.parse(payload);
	} catch {
		return undefined;
	}
	if (typeof read !== "object" || read === null || !Object.hasOwn(read, field))
		return undefined;
	const id = (read as Record<string, unknown>)[field];
	return typeof id === "string" ? about(kind, id) : undefined;
}

async function assistant(deps: ServiceDeps): Promise<Read> {
	const rows = await deps.db
		.select({
			id: ownerAgentApprovals.id,
			action: ownerAgentApprovals.action,
			payload: ownerAgentApprovals.payloadText,
			summary: ownerAgentApprovals.summary,
			created_at: ownerAgentApprovals.createdAt,
			expires_at: ownerAgentApprovals.expiresAt,
		})
		.from(ownerAgentApprovals)
		.where(
			and(
				eq(ownerAgentApprovals.state, "open"),
				gt(ownerAgentApprovals.expiresAt, deps.clock.now()),
			),
		)
		.orderBy(asc(ownerAgentApprovals.createdAt), asc(ownerAgentApprovals.id))
		.limit(MAX_ASSISTANT);
	const asks = new Map<string, string[]>();
	for (const row of rows) {
		const item = askedAbout(row.action, row.payload);
		if (item !== undefined) asks.set(item, [...(asks.get(item) ?? []), row.id]);
	}
	return {
		full: rows.length >= MAX_ASSISTANT,
		asks,
		items: rows.map((row) => ({
			...NOT_YET,
			kind: "assistant",
			id: row.id,
			group: 2,
			created_at: row.created_at,
			expires_at: row.expires_at,
			if_nothing: "It lapses.",
			link: "/assistant",
			summary: row.summary,
		})),
	};
}

/** Money first, then messages and facts, then the assistant; in each the oldest first, then by id. */
const inOrder = (a: ApprovalItem, b: ApprovalItem): number =>
	a.group - b.group ||
	a.created_at.getTime() - b.created_at.getTime() ||
	(a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** What the assistant also asks about stays once, where it can be answered; it says so. */
function once(
	items: readonly ApprovalItem[],
	asks: ReadonlyMap<string, readonly string[]>,
): ApprovalItem[] {
	const double = new Set<string>();
	const marked = items.map((item) => {
		const lines = asks.get(about(item.kind, item.id));
		if (lines === undefined) return item;
		for (const id of lines) double.add(id);
		return { ...item, assistant_asks: true };
	});
	return marked.filter(
		(item) => item.kind !== "assistant" || !double.has(item.id),
	);
}

export interface ApprovalPorts {
	/** The owner's own service; without it the messages cannot be read. */
	readonly messages?: MessagePort | undefined;
	/** Told of a source that could not be read: its name and the kind of failure, never words. */
	readonly failed?: (source: string, kind: string) => void;
}

export async function listApprovals(
	deps: ServiceDeps,
	ports: ApprovalPorts,
	options: { limit?: number } = {},
): Promise<Approvals> {
	const port = ports.messages;
	const sources: readonly (readonly [string, () => Promise<Read>])[] = [
		[
			"messages",
			async () => {
				if (port === undefined) throw new Error("no port");
				return messages(deps, port);
			},
		],
		["automatic messages", () => followUps(deps)],
		["campaigns", () => campaigns(deps)],
		["buyer requests", () => buyerRequests(deps)],
		["new facts", () => proposedFacts(deps)],
		["the assistant", () => assistant(deps)],
	];
	const found: ApprovalItem[] = [];
	const failed: string[] = [];
	let asks: ReadonlyMap<string, readonly string[]> = new Map();
	let may_be_more = false;
	for (const [name, read] of sources)
		try {
			const source = await read();
			found.push(...source.items);
			may_be_more ||= source.full;
			asks = source.asks ?? asks;
		} catch (error) {
			failed.push(name);
			ports.failed?.(name, describeFailure(error));
		}
	const items = once(found, asks).sort(inOrder);
	return {
		items: options.limit === undefined ? items : items.slice(0, options.limit),
		total: items.length,
		failed,
		may_be_more,
	};
}
