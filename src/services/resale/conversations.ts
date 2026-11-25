import { and, asc, count, desc, eq, gte, inArray, or } from "drizzle-orm";
import {
	calls,
	contacts,
	negotiationEvents,
	outboundMessages,
	productRequests,
	products,
	resaleConversations,
	resaleMessages,
	resaleOfferEvents,
	stockItems,
} from "../../db/schema.js";
import { normalizePhone } from "../../domain/contact/index.js";
import { statesAmount as ownerStates } from "../../domain/office/owner_words.js";
import {
	type Decision,
	evaluateOffer,
	isOfferBelowFloor,
	MAX_AMOUNT_MINOR_UNITS,
	MAX_QUANTITY,
	type NegotiationPolicy,
	unitOfTotal,
} from "../../domain/pricing/index.js";
import {
	namesOtherCurrency,
	statesAmount,
} from "../../domain/resale/offer_text.js";
import { composeReply } from "../../domain/resale/replies.js";
import { inTransaction, isUuid, type Tx } from "../deps.js";
import { loadActivePolicy, structuredResult } from "../negotiation.js";
import {
	ENTERED,
	NOT_PLAIN,
	type Origin,
	OWNER_PAGE,
	ownerQuotes,
} from "../office/owner_words.js";
import {
	audit,
	cleanText,
	done,
	no,
	type ResaleDeps,
	type ResaleResult,
} from "./common.js";

/*
 * Buyers who write. The owner (or his agent) puts what they wrote in; code checks that an
 * offer is in their own words, the same pricing policy as the phone's judges it, and the reply
 * is code's own sentence, kept as a draft. Nothing is sent.
 *
 * What one person has been told is remembered across messages, conversations, addresses the
 * owner tied to one contact, and calls; and a product stops being judged at all after
 * `resale.offer_cap_per_product` offers from everybody together, so no row of invented people
 * can feel its way along a price.
 */

type Product = typeof products.$inferSelect;
type Conversation = typeof resaleConversations.$inferSelect;

export const BUYER_CHANNELS = ["sms", "email", "pasted"] as const;
export type BuyerChannel = (typeof BUYER_CHANNELS)[number];

export interface InquiryInput {
	/** Null starts a conversation, or goes on with this buyer's open one about the product. */
	readonly conversation_id: string | null;
	readonly sku: string;
	readonly channel: BuyerChannel;
	/** The buyer's number or email, as the owner gave it. */
	readonly from: string | null;
	readonly contact_id: string | null;
	readonly text: string;
	readonly offer: {
		readonly amount_minor: number;
		/** Whether the amount is for one unit or for all of them. */
		readonly for: "each" | "total";
		readonly quantity: number;
		readonly claimed_conditions: readonly string[];
		readonly bundle_skus: readonly string[];
	} | null;
}

export interface InquiryOutcome {
	readonly conversation_id: string;
	readonly reply: string;
	/** Set when the reply waits in the outbox; null when there is no address to send to. */
	readonly outbound_message_id: string | null;
	readonly decision: string | null;
	readonly reasons: readonly string[];
	readonly product_request_id: string | null;
}

const EMAIL = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}$/;

function addressOf(
	deps: ResaleDeps,
	channel: BuyerChannel,
	from: string | null,
): ResaleResult<string | null> {
	if (from === null || from.trim() === "") return done(null);
	const given = from.trim();
	if (channel === "email" || given.includes("@"))
		return EMAIL.test(given)
			? done(given.toLowerCase())
			: no("bad_address", "That is not an email address.");
	const phone = normalizePhone(
		given,
		deps.config.locale.default_country ?? null,
	);
	return phone.ok
		? done(phone.value.e164)
		: no("bad_address", "That is not a phone number with a known country.");
}

async function openConversation(
	tx: Tx,
	deps: ResaleDeps,
	input: InquiryInput,
	product: Product,
	address: string | null,
): Promise<ResaleResult<Conversation>> {
	if (input.conversation_id !== null) {
		if (!isUuid(input.conversation_id))
			return no("not_found", "There is no such conversation.");
		const [row] = await tx
			.select()
			.from(resaleConversations)
			.where(eq(resaleConversations.id, input.conversation_id))
			.for("update");
		if (row === undefined || row.productId !== product.id)
			return no(
				"not_found",
				"There is no such conversation about that product.",
			);
		if (row.status !== "open")
			return no("closed", "That conversation is closed.");
		return done(row);
	}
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
	const now = deps.clock.now();
	const same = or(
		address === null ? undefined : eq(resaleConversations.address, address),
		input.contact_id === null
			? undefined
			: eq(resaleConversations.contactId, input.contact_id),
	);
	const [known] =
		same === undefined
			? []
			: await tx
					.select()
					.from(resaleConversations)
					.where(
						and(
							same,
							eq(resaleConversations.productId, product.id),
							eq(resaleConversations.status, "open"),
						),
					)
					.orderBy(desc(resaleConversations.updatedAt))
					.limit(1)
					.for("update");
	if (known !== undefined) {
		const [row] = await tx
			.update(resaleConversations)
			.set({
				address: known.address ?? address,
				contactId: known.contactId ?? input.contact_id,
				channel: known.address === null ? input.channel : known.channel,
				updatedAt: now,
			})
			.where(eq(resaleConversations.id, known.id))
			.returning();
		return done(row ?? known);
	}
	const [row] = await tx
		.insert(resaleConversations)
		.values({
			id: deps.ids.uuid(),
			productId: product.id,
			contactId: input.contact_id,
			channel: input.channel,
			address,
			createdAt: now,
			updatedAt: now,
		})
		.returning();
	if (row === undefined) throw new Error("conversation insert returned no row");
	return done(row);
}

interface Past {
	/** Counters this person was given, a repeated one counted once. */
	readonly rounds: number;
	readonly evaluations: number;
	readonly best_offer: number | null;
	/** Everyone's offers on the product in the window. */
	readonly everyone: number;
}

/** What this person has already been told about the product, in any conversation or call. */
async function pastOf(
	tx: Tx,
	deps: ResaleDeps,
	conversation: Conversation,
): Promise<Past> {
	const { productId, contactId, address } = conversation;
	const theirs = await tx
		.select({ id: resaleConversations.id })
		.from(resaleConversations)
		.where(
			and(
				eq(resaleConversations.productId, productId),
				or(
					eq(resaleConversations.id, conversation.id),
					address === null
						? undefined
						: eq(resaleConversations.address, address),
					contactId === null
						? undefined
						: eq(resaleConversations.contactId, contactId),
				),
			),
		);
	const written = await tx
		.select()
		.from(resaleOfferEvents)
		.where(
			and(
				eq(resaleOfferEvents.productId, productId),
				inArray(
					resaleOfferEvents.conversationId,
					theirs.map((row) => row.id),
				),
			),
		);
	const spoken =
		contactId === null
			? []
			: await tx
					.select({
						decision: negotiationEvents.decision,
						offered: negotiationEvents.offeredUnitPriceCents,
					})
					.from(negotiationEvents)
					.innerJoin(calls, eq(calls.id, negotiationEvents.callId))
					.where(
						and(
							eq(negotiationEvents.productId, productId),
							eq(calls.contactId, contactId),
						),
					);
	const since = new Date(
		deps.clock.now().getTime() - deps.config.resale.offer_cap_days * 86_400_000,
	);
	const [w] = await tx
		.select({ n: count() })
		.from(resaleOfferEvents)
		.where(
			and(
				eq(resaleOfferEvents.productId, productId),
				gte(resaleOfferEvents.at, since),
			),
		);
	const [s] = await tx
		.select({ n: count() })
		.from(negotiationEvents)
		.where(
			and(
				eq(negotiationEvents.productId, productId),
				gte(negotiationEvents.createdAt, since),
			),
		);
	const repeated = (result: unknown): boolean =>
		(result as { repeat?: unknown } | null)?.repeat === true;
	const offers = [
		...written.map((e) => e.offeredUnitMinor),
		...spoken.map((e) => e.offered),
	];
	return {
		rounds:
			written.filter((e) => e.decision === "counter" && !repeated(e.result))
				.length + spoken.filter((e) => e.decision === "counter").length,
		evaluations: written.length + spoken.length,
		best_offer: offers.length === 0 ? null : Math.max(...offers),
		everyone: (w?.n ?? 0) + (s?.n ?? 0),
	};
}

function refusedDecision(reason: string): Decision {
	return {
		kind: "stopped",
		policy_version: null,
		currency: null,
		concessions: [],
		required_terms: null,
		requires_owner_approval: true,
		reasons: [reason],
		speakable: { allowed_amounts_cents: [], allowed_percent_bps: [] },
	};
}

function judge(
	deps: ResaleDeps,
	policy: NegotiationPolicy | null,
	product: Product,
	offer: NonNullable<InquiryInput["offer"]>,
	unit: number,
	past: Past,
	other_currency: boolean,
): { decision: Decision; repeat: boolean; below_minimum: boolean | null } {
	const base = {
		policy,
		product: {
			sku: product.sku,
			category: product.category ?? "",
			list_price_cents: product.listPriceCents,
			currency: product.currency,
		},
		quantity: offer.quantity,
		offered_unit_price_cents: unit,
		claimed_conditions: [...offer.claimed_conditions],
		bundle_skus: [...offer.bundle_skus],
	};
	const below_minimum = isOfferBelowFloor(base);
	if (past.everyone >= deps.config.resale.offer_cap_per_product)
		return {
			decision: refusedDecision("product_offer_cap"),
			repeat: false,
			below_minimum,
		};
	if (other_currency)
		return {
			decision: {
				...refusedDecision("other_currency"),
				kind: "escalate",
			},
			repeat: false,
			below_minimum: null,
		};
	/* An offer no better than the last is answered as the last was: asking again buys nothing. */
	const repeat =
		past.rounds > 0 && past.best_offer !== null && unit <= past.best_offer;
	return {
		decision: evaluateOffer({
			...base,
			prior_rounds: repeat ? past.rounds - 1 : past.rounds,
			prior_evaluations: past.evaluations,
			caller_asked_for_human: false,
		}),
		repeat,
		below_minimum,
	};
}

/** Takes in what a buyer wrote, judges an offer in it, and drafts the reply. */
export async function recordInquiry(
	deps: ResaleDeps,
	input: InquiryInput,
): Promise<ResaleResult<InquiryOutcome>> {
	const text = cleanText(input.text, 4000);
	if (text === null) return no("no_text", "There is no text from the buyer.");
	const address = addressOf(deps, input.channel, input.from);
	if (!address.ok) return address;
	const { offer } = input;
	let unit: number | null = null;
	if (offer !== null) {
		if (
			!Number.isSafeInteger(offer.quantity) ||
			offer.quantity < 1 ||
			offer.quantity > MAX_QUANTITY
		)
			return no("bad_quantity", "The quantity is a whole number.");
		if (
			!Number.isSafeInteger(offer.amount_minor) ||
			offer.amount_minor < 1 ||
			offer.amount_minor > MAX_AMOUNT_MINOR_UNITS
		)
			return no("bad_amount", "The amount is out of range.");
		if (!statesAmount(text, offer.amount_minor))
			return no(
				"offer_not_in_text",
				"That amount is not in the buyer's own words.",
			);
		unit =
			offer.for === "each"
				? offer.amount_minor
				: unitOfTotal(offer.amount_minor, offer.quantity);
		if (unit === null || unit < 1)
			return no("bad_amount", "The amount is out of range.");
	}
	return inTransaction(deps, async (tx, txDeps) => {
		/* Locked: offers on one product are counted and judged one at a time. */
		const [product] = await tx
			.select()
			.from(products)
			.where(eq(products.sku, input.sku.trim()))
			.for("update");
		if (product === undefined)
			return no("unknown_product", "There is no product with that sku.");
		const opened = await openConversation(
			tx,
			deps,
			input,
			product,
			address.value,
		);
		if (!opened.ok) return opened;
		const conversation = opened.value;
		const now = deps.clock.now();
		await tx.insert(resaleMessages).values({
			id: deps.ids.uuid(),
			conversationId: conversation.id,
			direction: "inbound",
			body: text,
			at: now,
		});
		const named = { sku: product.sku, name: product.name };
		const for_sale = product.isActive ? (product.quantityOnHand ?? 1) : 0;
		const asks = {
			kind: "inquiry" as const,
			product: named,
			price_minor: product.listPriceCents,
			currency: product.currency,
			for_sale,
		};
		let reply = composeReply(asks);
		let decision: Decision | null = null;
		let product_request_id: string | null = null;
		if (offer !== null && unit !== null && for_sale > 0) {
			const policy = await loadActivePolicy(txDeps, null);
			const past = await pastOf(tx, deps, conversation);
			const judged = judge(
				deps,
				policy,
				product,
				offer,
				unit,
				past,
				product.currency !== null && namesOtherCurrency(text, product.currency),
			);
			decision = judged.decision;
			await tx.insert(resaleOfferEvents).values({
				id: deps.ids.uuid(),
				conversationId: conversation.id,
				productId: product.id,
				policyVersion: decision.policy_version,
				quantity: offer.quantity,
				offeredUnitMinor: unit,
				currency: product.currency,
				decision: decision.kind,
				result: {
					...structuredResult(
						decision,
						{
							claimed_conditions: [...offer.claimed_conditions],
							bundle_skus: [...offer.bundle_skus],
						},
						policy,
					),
					repeat: judged.repeat,
					/* For the owner's page only; no tool returns it. */
					below_minimum: judged.below_minimum,
				},
				at: now,
			});
			if (decision.kind === "accept") {
				product_request_id = deps.ids.uuid();
				await tx.insert(productRequests).values({
					id: product_request_id,
					contactId: conversation.contactId,
					productId: product.id,
					quantity: offer.quantity,
					kind: "proposed_agreement",
					status: "pending_owner_approval",
					unitPriceCents: decision.unit_price_cents ?? null,
					currency: decision.currency,
					terms: {
						conversation_id: conversation.id,
						total_cents: decision.total_cents ?? null,
						required_terms: decision.required_terms,
						concessions: decision.concessions,
					},
					policyVersion: decision.policy_version,
					createdAt: now,
					updatedAt: now,
				});
			}
			reply = composeReply({
				kind: "offer",
				product: named,
				quantity: offer.quantity,
				decision,
			});
		}
		const outbound_message_id = await draftReply(tx, deps, conversation, reply);
		await tx
			.update(resaleConversations)
			.set({ updatedAt: now })
			.where(eq(resaleConversations.id, conversation.id));
		await audit(
			tx,
			deps,
			"resale_inquiry_recorded",
			"resale_conversation",
			conversation.id,
			{ decision: decision?.kind ?? null, product_id: product.id },
		);
		return done({
			conversation_id: conversation.id,
			reply,
			outbound_message_id,
			decision: decision?.kind ?? null,
			reasons: decision?.reasons ?? [],
			product_request_id,
		});
	});
}

/** A draft on the conversation; also in the outbox, waiting, when there is an address. */
async function draftReply(
	tx: Tx,
	deps: ResaleDeps,
	conversation: Conversation,
	body: string,
): Promise<string | null> {
	const message_id = deps.ids.uuid();
	const { address } = conversation;
	let outbound: string | null = null;
	if (address !== null) {
		outbound = deps.ids.uuid();
		await tx.insert(outboundMessages).values({
			id: outbound,
			contactId: conversation.contactId,
			channel: address.includes("@") ? "email" : "sms",
			toAddress: address,
			template: "resale_reply",
			body,
			status: "pending_approval",
			idempotencyKey: `resale:${message_id}`,
			createdAt: deps.clock.now(),
		});
	}
	await tx.insert(resaleMessages).values({
		id: message_id,
		conversationId: conversation.id,
		direction: "reply_draft",
		body,
		outboundMessageId: outbound,
		at: deps.clock.now(),
	});
	return outbound;
}

/** The owner's own agreement with a buyer, whatever the policy said: it waits for his approval. */
export async function proposeAgreement(
	deps: ResaleDeps,
	input: {
		conversation_id: string;
		quantity: number;
		unit_price_minor: number;
		/** Null: the product's; another than the product's is refused. */
		currency: string | null;
	},
	stated: { origin: Origin; words: string } = {
		origin: OWNER_PAGE,
		words: ENTERED,
	},
): Promise<ResaleResult<{ product_request_id: string }>> {
	if (!isUuid(input.conversation_id))
		return no("not_found", "There is no such conversation.");
	if (
		!Number.isSafeInteger(input.quantity) ||
		input.quantity < 1 ||
		input.quantity > MAX_QUANTITY
	)
		return no("bad_quantity", "The quantity is a whole number.");
	if (
		!Number.isSafeInteger(input.unit_price_minor) ||
		input.unit_price_minor < 0 ||
		input.unit_price_minor > MAX_AMOUNT_MINOR_UNITS
	)
		return no("bad_amount", "The amount is out of range.");
	return inTransaction(deps, async (tx) => {
		const [row] = await tx
			.select({ conversation: resaleConversations, product: products })
			.from(resaleConversations)
			.innerJoin(products, eq(products.id, resaleConversations.productId))
			.where(eq(resaleConversations.id, input.conversation_id));
		if (row === undefined)
			return no("not_found", "There is no such conversation.");
		if (row.product.currency === null)
			return no("currency_unknown", "The product has no currency.");
		if (input.currency !== null && input.currency !== row.product.currency)
			return no(
				"other_currency",
				`The product is priced in ${row.product.currency}.`,
			);
		/* The model writes no price: an agent quotes the owner. */
		if (
			stated.origin.kind !== "owner_page" &&
			!ownerStates(
				await ownerQuotes({ ...deps, db: tx }, stated.origin, stated.words),
				input.unit_price_minor,
				row.product.currency,
			)
		)
			return no(
				"not_said",
				`The price of one is not in the owner's own words${NOT_PLAIN} Ask the owner for it.`,
			);
		const product_request_id = deps.ids.uuid();
		const now = deps.clock.now();
		await tx.insert(productRequests).values({
			id: product_request_id,
			contactId: row.conversation.contactId,
			productId: row.product.id,
			quantity: input.quantity,
			kind: "proposed_agreement",
			status: "pending_owner_approval",
			unitPriceCents: input.unit_price_minor,
			currency: row.product.currency,
			terms: { conversation_id: row.conversation.id, by: "owner" },
			createdAt: now,
			updatedAt: now,
		});
		await audit(
			tx,
			deps,
			"resale_agreement_proposed",
			"product_request",
			product_request_id,
			{ conversation_id: row.conversation.id },
		);
		return done({ product_request_id });
	});
}

export async function closeConversation(
	deps: ResaleDeps,
	input: { conversation_id: string },
): Promise<ResaleResult<{ conversation_id: string }>> {
	const [row] = isUuid(input.conversation_id)
		? await deps.db
				.update(resaleConversations)
				.set({ status: "closed", updatedAt: deps.clock.now() })
				.where(
					and(
						eq(resaleConversations.id, input.conversation_id),
						eq(resaleConversations.status, "open"),
					),
				)
				.returning({ id: resaleConversations.id })
		: [];
	if (row === undefined)
		return no("not_found", "There is no such open conversation.");
	await audit(
		deps.db,
		deps,
		"resale_conversation_closed",
		"resale_conversation",
		row.id,
	);
	return done({ conversation_id: row.id });
}

export function listConversations(deps: ResaleDeps, limit = 100) {
	return deps.db
		.select({
			conversation: resaleConversations,
			product: { sku: products.sku, name: products.name },
			item_id: stockItems.id,
		})
		.from(resaleConversations)
		.innerJoin(products, eq(products.id, resaleConversations.productId))
		.leftJoin(stockItems, eq(stockItems.productId, products.id))
		.orderBy(desc(resaleConversations.updatedAt))
		.limit(limit);
}

export async function conversationRecord(
	deps: ResaleDeps,
	conversation_id: string,
) {
	if (!isUuid(conversation_id)) return undefined;
	const [row] = await deps.db
		.select({ conversation: resaleConversations, product: products })
		.from(resaleConversations)
		.innerJoin(products, eq(products.id, resaleConversations.productId))
		.where(eq(resaleConversations.id, conversation_id));
	if (row === undefined) return undefined;
	const messages = await deps.db
		.select()
		.from(resaleMessages)
		.where(eq(resaleMessages.conversationId, conversation_id))
		.orderBy(asc(resaleMessages.at), asc(resaleMessages.id));
	const offers = await deps.db
		.select()
		.from(resaleOfferEvents)
		.where(eq(resaleOfferEvents.conversationId, conversation_id))
		.orderBy(asc(resaleOfferEvents.at), asc(resaleOfferEvents.id));
	return { ...row, messages, offers };
}
