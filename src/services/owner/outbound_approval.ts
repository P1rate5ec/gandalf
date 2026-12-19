import { and, asc, eq } from "drizzle-orm";
import {
	contacts,
	outboundApprovals,
	outboundMessages,
	purchaseRequests,
	suppliers,
} from "../../db/schema.js";
import {
	holdsCardNumber,
	mayBeCardAddress,
	mayHoldCard,
} from "../../domain/delivery/card_address.js";
import {
	type DraftFlag,
	flagsSeen,
} from "../../domain/delivery/draft_check.js";
import { redactCardNumbers } from "../../domain/safety/index.js";
import { err, ok, type Result } from "../../domain/shared/result.js";
import { recordAudit } from "../audit.js";
import { draftFlags, flagsWith } from "../delivery/draft_rules.js";
import { contentHash } from "../delivery/source_outbound.js";
import { inTransaction, isUuid, type ServiceDeps, type Tx } from "../deps.js";
import { readSettings } from "../follow_ups/context.js";
import {
	type CarriedDocument,
	type DocumentSeen,
	lockCarried,
	readCarried,
	releaseCarried,
	sameDocument,
	takeBackCarried,
} from "../office/release.js";
import { payLinksOfMessages } from "../payments/link_rows.js";
import { learnFromApproved, learnFromEdit } from "./style_learn.js";

/**
 * OWNER ONLY. The owner's yes to one queued message, as it is: the words, the channel and the
 * address, and the document it carries as it was shown. The worker refuses it if any of the first
 * three changes afterwards. Sends nothing. This is the only release there is: a document the
 * message carries is sent or issued here, with it.
 */

export interface WaitingMessage {
	readonly id: string;
	readonly channel: string;
	readonly to: string;
	readonly template: string;
	readonly body: string;
	readonly created_at: Date;
	readonly contact_id: string | null;
	readonly recipient_name: string | null;
	/** Of the channel, the address and the words together. */
	readonly content_sha256: string;
	/** What the written-draft check finds in the words now (D-179); a yes must have seen these. */
	readonly flags: readonly DraftFlag[];
}

type Row = typeof outboundMessages.$inferSelect;
const waiting = (
	row: Row,
	name: string | null,
	flags: readonly DraftFlag[],
): WaitingMessage => ({
	id: row.id,
	channel: row.channel,
	to: row.toAddress,
	template: row.template,
	body: row.body,
	created_at: row.createdAt,
	contact_id: row.contactId,
	recipient_name: name,
	content_sha256: contentHash(row),
	flags,
});

async function read(
	deps: ServiceDeps,
	id: string | undefined,
): Promise<WaitingMessage[]> {
	const rows = await deps.db
		.select({
			row: outboundMessages,
			name: contacts.fullName,
			phone: contacts.phoneE164,
			supplier: suppliers.name,
			supplier_phone: suppliers.phoneE164,
		})
		.from(outboundMessages)
		.leftJoin(contacts, eq(contacts.id, outboundMessages.contactId))
		.leftJoin(
			purchaseRequests,
			eq(purchaseRequests.messageId, outboundMessages.id),
		)
		.leftJoin(suppliers, eq(suppliers.id, purchaseRequests.supplierId))
		.where(
			and(
				eq(outboundMessages.status, "pending_approval"),
				id === undefined ? undefined : eq(outboundMessages.id, id),
			),
		)
		.orderBy(asc(outboundMessages.createdAt), asc(outboundMessages.id))
		.limit(200);
	if (rows.length === 0) return [];
	const settings = await readSettings(deps);
	const ids = rows.map(({ row }) => row.id);
	const carried = await readCarried(deps, ids);
	const pay_links = await payLinksOfMessages(deps.db, ids);
	return rows.map(({ row, name, supplier, phone, supplier_phone }) => {
		const pay_link = pay_links.get(row.id);
		return waiting(
			row,
			name ?? supplier,
			flagsWith(deps.config, settings, {
				body: row.body,
				own_numbers: [row.toAddress, phone, supplier_phone],
				// A pay-link message carries its invoice (FL-410).
				carries_document: carried.has(row.id) || pay_link !== undefined,
				...(pay_link === undefined ? {} : { pay_link }),
			}),
		);
	});
}

export const listWaitingMessages = (
	deps: ServiceDeps,
): Promise<WaitingMessage[]> => read(deps, undefined);

export const getWaitingMessage = async (
	deps: ServiceDeps,
	id: string,
): Promise<WaitingMessage | undefined> =>
	isUuid(id) ? (await read(deps, id))[0] : undefined;

export type ApprovalError =
	| { code: "not_found" | "not_waiting" | "no_name" }
	/** Its address may be a card number, or its words or the person's name hold one (m-1). */
	| { code: "holds_card" }
	/** It is not the message that was read out. */
	| { code: "changed" }
	/** The written-draft check flags it (D-179) and this yes did not say it saw why. */
	| { code: "flagged"; reasons: readonly string[] }
	/** The document it carries may not go now; the message says why. */
	| { code: "document_refused"; message: string };

interface Act {
	readonly message_id: string;
	readonly by: string;
	/** What was read out; anything else is refused. The owner's own form leaves it out. */
	readonly content_sha256?: string;
	/** The document it was shown with; null: shown without one. Left out: not compared. */
	readonly document?: DocumentSeen | null;
	/**
	 * What the written-draft check had found when it was shown (`flagsSeen`). Left out: nothing was
	 * shown, so a flagged message is refused. Anything but what is found now: it changed.
	 */
	readonly flags_seen?: string | undefined;
}

class Undo extends Error {
	constructor(readonly refusal: ApprovalError) {
		super("undo");
	}
}

/** The waiting message and what it carries, both locked: the document first, as its own acts do. */
async function act<Refused = never>(
	deps: ServiceDeps,
	input: Act,
	work: (
		tx: Tx,
		row: Row,
		carried: CarriedDocument | undefined,
		by: string,
	) => Promise<Refused | undefined>,
): Promise<Result<{ message_id: string }, ApprovalError | Refused>> {
	const by = input.by.trim().slice(0, 100);
	if (by === "") return err({ code: "no_name" });
	if (!isUuid(input.message_id)) return err({ code: "not_found" });
	try {
		return await inTransaction(deps, async (tx, txDeps) => {
			const carried = await lockCarried(tx, txDeps, input.message_id);
			const [row] = await tx
				.select()
				.from(outboundMessages)
				.where(eq(outboundMessages.id, input.message_id))
				.for("update");
			if (row === undefined) return err({ code: "not_found" as const });
			if (row.status !== "pending_approval")
				return err({ code: "not_waiting" as const });
			if (
				input.content_sha256 !== undefined &&
				input.content_sha256 !== contentHash(row)
			)
				return err({ code: "changed" as const });
			if (
				input.document !== undefined &&
				!sameDocument(carried, input.document)
			)
				return err({ code: "changed" as const });
			const refused = await work(tx, row, carried, by);
			return refused === undefined ? ok({ message_id: row.id }) : err(refused);
		});
	} catch (error) {
		if (error instanceof Undo) return err(error.refusal);
		throw error;
	}
}

/** The person as the owner is shown them: the contact, or the supplier (as `read` does). */
async function personOf(
	tx: Tx,
	row: Row,
): Promise<{ name: string | null; numbers: (string | null)[] }> {
	const [found] = await tx
		.select({
			name: contacts.fullName,
			phone: contacts.phoneE164,
			supplier: suppliers.name,
			supplier_phone: suppliers.phoneE164,
		})
		.from(outboundMessages)
		.leftJoin(contacts, eq(contacts.id, outboundMessages.contactId))
		.leftJoin(
			purchaseRequests,
			eq(purchaseRequests.messageId, outboundMessages.id),
		)
		.leftJoin(suppliers, eq(suppliers.id, purchaseRequests.supplierId))
		.where(eq(outboundMessages.id, row.id))
		.limit(1);
	return {
		name: found?.name ?? found?.supplier ?? null,
		numbers: [found?.phone ?? null, found?.supplier_phone ?? null],
	};
}

const setStatus = (tx: Tx, row: Row, status: "approved" | "cancelled") =>
	tx
		.update(outboundMessages)
		.set({ status })
		.where(
			and(
				eq(outboundMessages.id, row.id),
				eq(outboundMessages.status, "pending_approval"),
			),
		);

export async function approveOutboundMessage(
	deps: ServiceDeps,
	input: Act,
): Promise<Result<{ message_id: string }, ApprovalError>> {
	const now = deps.clock.now();
	let approved: Row | undefined;
	const answer = await act<never>(deps, input, async (tx, row, carried, by) => {
		const person = await personOf(tx, row);
		// m-1: no yes covers what could not be shown whole, on any path; fail closed.
		if (
			mayHoldCard({
				address: row.toAddress,
				name: person.name,
				words: row.body,
			})
		)
			throw new Undo({ code: "holds_card" });
		// D-179: a flagged message takes only a yes that was shown why, as it is found now.
		const pay_link = (await payLinksOfMessages(tx, [row.id])).get(row.id);
		const flags = await draftFlags(
			{ ...deps, db: tx },
			{
				body: row.body,
				own_numbers: [row.toAddress, ...person.numbers],
				// A pay-link message carries its invoice (FL-410).
				carries_document: carried !== undefined || pay_link !== undefined,
				...(pay_link === undefined ? {} : { pay_link }),
			},
		);
		const found = flagsSeen(flags);
		if (input.flags_seen === undefined && flags.length > 0)
			throw new Undo({
				code: "flagged",
				reasons: flags.map((flag) => flag.why),
			});
		if (input.flags_seen !== undefined && input.flags_seen !== found)
			throw new Undo({ code: "changed" });
		const released = await releaseCarried(carried, row);
		if (!released.ok)
			throw new Undo({
				code: "document_refused",
				message: released.error.message,
			});
		await tx.insert(outboundApprovals).values({
			messageId: row.id,
			approvedBy: by,
			approvedAt: now,
			contentSha256: contentHash(row),
		});
		await setStatus(tx, row, "approved");
		approved = row;
		await recordAudit(tx, {
			actor_type: "owner",
			action: "outbound_message_approved",
			entity_type: "outbound_message",
			entity_id: row.id,
			data: {
				channel: row.channel,
				template: row.template,
				...(flags.length === 0 ? {} : { flags_seen: found }),
				...(carried === undefined
					? {}
					: { [`${carried.kind}_id`]: carried.id }),
			},
			at: now,
		});
		return undefined;
	});
	// After the yes is kept: his own words, as he approved them, teach his style (D-155).
	if (answer.ok && approved !== undefined)
		await learnFromApproved(deps, {
			body: approved.body,
			template: approved.template,
			contact_id: approved.contactId,
		});
	return answer;
}

/** The owner's no: it can never be released, and the document it carries is taken back. */
export function dropOutboundMessage(
	deps: ServiceDeps,
	input: Act,
): Promise<Result<{ message_id: string }, ApprovalError>> {
	const now = deps.clock.now();
	return act<never>(deps, input, async (tx, row, carried) => {
		await takeBackCarried(carried);
		await setStatus(tx, row, "cancelled");
		await recordAudit(tx, {
			actor_type: "owner",
			action: "outbound_message_dropped",
			entity_type: "outbound_message",
			entity_id: row.id,
			data: { channel: row.channel, template: row.template },
			at: now,
		});
		return undefined;
	});
}

/** The most a waiting message may say. */
const MAX_WORDS = 4_000;

/** Line ends as a browser writes them are the same words. */
const asKept = (body: string) => body.replace(/\r\n?/g, "\n").trim();

/** Words that may be kept: some, not too many, no control character and no payment card. */
const usable = (body: string) =>
	body !== "" &&
	body.length <= MAX_WORDS &&
	!/(?!\n)\p{Cc}/u.test(body) &&
	redactCardNumbers(body).redactions === 0;

/**
 * The owner's own words in a message that still waits and carries no document. It answers nothing:
 * the message waits with the new words, and what was on the screen before is worth nothing.
 */
export async function changeWaitingWords(
	deps: ServiceDeps,
	input: {
		readonly message_id: string;
		readonly by: string;
		readonly content_sha256: string;
		readonly body: string;
	},
	/** learn false: the words are not his (his style put on by code, D-155). */
	options: { readonly learn?: boolean } = {},
): Promise<
	Result<
		{ message_id: string },
		ApprovalError | { code: "bad_words" } | { code: "has_document" }
	>
> {
	const body = asKept(input.body);
	if (!usable(body)) return err({ code: "bad_words" });
	const now = deps.clock.now();
	const { message_id, by, content_sha256 } = input;
	let edited: { before: string; contact_id: string | null } | undefined;
	const answer = await act<
		{ code: "has_document" } | { code: "bad_words" } | { code: "holds_card" }
	>(deps, { message_id, by, content_sha256 }, async (tx, row, carried) => {
		if (carried !== undefined) return { code: "has_document" };
		const { name } = await personOf(tx, row);
		// FL-340: new words cannot mend an address or a name that may hold a card number.
		if (mayBeCardAddress(row.toAddress) || holdsCardNumber(name, null))
			return { code: "holds_card" };
		if (asKept(row.body) === body) return undefined;
		// FL-340: the new words are screened as the old were, beside the person's name too.
		if (holdsCardNumber(name, body)) return { code: "bad_words" };
		// Words that may hold a card number teach nothing: they are never read again (D-180).
		if (!holdsCardNumber(name, row.body))
			edited = { before: row.body, contact_id: row.contactId };
		await tx
			.update(outboundMessages)
			.set({ body })
			.where(
				and(
					eq(outboundMessages.id, row.id),
					eq(outboundMessages.status, "pending_approval"),
				),
			);
		// Lengths, never words.
		await recordAudit(tx, {
			actor_type: "owner",
			action: "outbound_message_changed",
			entity_type: "outbound_message",
			entity_id: row.id,
			data: {
				channel: row.channel,
				template: row.template,
				old_length: row.body.length,
				new_length: body.length,
			},
			at: now,
		});
		return undefined;
	});
	// After the change is kept: the strongest sign of how he writes (D-155).
	if (answer.ok && edited !== undefined && options.learn !== false)
		await learnFromEdit(deps, { ...edited, after: body });
	return answer;
}
