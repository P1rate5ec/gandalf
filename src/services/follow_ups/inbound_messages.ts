import { and, eq, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
	contacts,
	followUpQueue,
	inboundMessages,
	messageOptOuts,
} from "../../db/schema.js";
import { MAX_INBOUND_TEXT_CHARS } from "../../domain/automations/engine/claim_contract.js";
import {
	boundInboundText,
	normaliseAddress,
} from "../../domain/automations/engine/claim_normalise.js";
import { classifyInbound } from "../../domain/automations/engine/stops.js";
import { redactCardNumbers } from "../../domain/safety/index.js";
import { recordAudit } from "../audit.js";
import { inTransaction, type ServiceDeps, type Tx } from "../deps.js";
import { type FollowUpContext, loadContext } from "./context.js";
import { recipientsOf, strangerRecipient } from "./drafts.js";
import { raiseFollowUpTask } from "./owner_tasks.js";
import { queueStopConfirmation } from "./stop_confirmation.js";

/*
 * One inbound text or email. A definite STOP is an opt-out at once (E-04, E-23: the only
 * kind an inbound path may write): it is kept for good, cancels everything queued to that
 * person and is confirmed once if the wording is approved. An uncertain STOP holds them
 * until the owner clears it. The text is stored for the owner; no log or audit holds it.
 */

const inputSchema = z.object({
	channel: z.enum(["sms", "email"]),
	provider: z.string().min(1).max(40),
	provider_message_id: z.string().min(1).max(200),
	from: z.string().min(1).max(320),
	/* Bounded below; a longer text is cut and then held as uncertain by the engine. */
	body: z.string().max(100_000),
});
export type InboundMessageInput = z.input<typeof inputSchema>;

export interface InboundOptions {
	/**
	 * A STOP is an opt-out only when exactly one contact's stored address is the sender's, in full
	 * (after trimming, letter case aside: re-review N-4, D-163); otherwise it is held as uncertain
	 * for the owner (review F-6, D-161). For mail read from Gmail, whose From line anyone can write
	 * (FL-224: no sender authentication is read).
	 */
	readonly stop_needs_exact_contact?: boolean;
}

export interface RecordedInbound {
	readonly message_id: string;
	readonly duplicate: boolean;
	readonly classification: "stop" | "stop_uncertain" | "help" | "other";
	readonly cancelled: number;
}

/** Closes everything still queued to these people as opted out. */
export async function cancelQueued(
	tx: Tx,
	now: Date,
	who: { address: string | null; contact_ids: readonly string[] },
): Promise<number> {
	const target = or(
		who.address === null ? undefined : eq(followUpQueue.address, who.address),
		who.contact_ids.length === 0
			? undefined
			: inArray(followUpQueue.contactRef, [...who.contact_ids]),
	);
	if (target === undefined) return 0;
	const closed = await tx
		.update(followUpQueue)
		.set({ state: "skipped", closedReason: "opted_out", updatedAt: now })
		.where(
			and(inArray(followUpQueue.state, ["queued", "pending_approval"]), target),
		)
		.returning({ id: followUpQueue.id, trigger: followUpQueue.triggerId });
	for (const row of closed)
		await recordAudit(tx, {
			actor_type: "system",
			action: "follow_up_skipped",
			entity_type: "follow_up",
			entity_id: row.id,
			data: { trigger_id: row.trigger, reason: "opted_out" },
			at: now,
		});
	return closed.length;
}

async function contactsAt(
	tx: Tx,
	channel: "sms" | "email",
	address: string,
): Promise<{ id: string; stored: string | null }[]> {
	const rows = await tx
		.select({
			id: contacts.id,
			stored: channel === "sms" ? contacts.phoneE164 : contacts.email,
		})
		.from(contacts)
		.where(
			channel === "sms"
				? eq(contacts.phoneE164, address)
				: sql`lower(trim(${contacts.email})) = ${address}`,
		);
	return rows;
}

/** Read before the write begins: a confirmation that cannot be prepared loses no STOP. */
async function contextOrNone(
	deps: ServiceDeps,
	now: Date,
): Promise<FollowUpContext | undefined> {
	try {
		return await loadContext(deps, now);
	} catch {
		return undefined;
	}
}

/*
 * FL-98: no card number sent by text or WhatsApp is kept. The whole body is screened before
 * the cut, so a number that straddles the bound is still caught; a body with no card number
 * is stored exactly as it came (the screen's normalised text is used only when it removed one).
 */
function storedBody(body: string): string {
	const found = redactCardNumbers(body);
	const kept = found.redactions === 0 ? body : found.text;
	return kept.slice(0, MAX_INBOUND_TEXT_CHARS + 1);
}

export async function recordInboundMessage(
	deps: ServiceDeps,
	raw: InboundMessageInput,
	options: InboundOptions = {},
): Promise<RecordedInbound> {
	const input = inputSchema.parse(raw);
	const now = deps.clock.now();
	const long = input.body.length > MAX_INBOUND_TEXT_CHARS;
	const said = classifyInbound(boundInboundText(input.body));
	/* Words beyond the bound may hold anything: never ordinary (contract C2). */
	const first = long && said !== "stop" ? "stop_uncertain" : said;
	const normal = normaliseAddress(input.channel, input.from);
	const address = normal.ok ? normal.address : null;

	const base = first === "stop" ? await contextOrNone(deps, now) : undefined;

	return inTransaction(deps, async (tx, txDeps) => {
		const message_id = txDeps.ids.uuid();
		const found =
			address === null ? [] : await contactsAt(tx, input.channel, address);
		const matches = found.map((row) => row.id);
		const contact_id = matches.length === 1 ? (matches[0] ?? null) : null;
		// F-6, re-review N-4 (D-163): held, not honoured, unless the sender is exactly one contact's
		// stored address: the full address, compared without regard to letter case (the sender is
		// lower-cased, the stored one may be as typed), and nothing else loosened. This proves only
		// that the From header names that address, not who sent it (FL-224).
		const unproven =
			first === "stop" &&
			options.stop_needs_exact_contact === true &&
			!(
				found.length === 1 &&
				address !== null &&
				found[0]?.stored?.trim().toLowerCase() === address.toLowerCase()
			);
		const classification = unproven ? "stop_uncertain" : first;
		const inserted = await tx
			.insert(inboundMessages)
			.values({
				id: message_id,
				channel: input.channel,
				provider: input.provider,
				providerMessageId: input.provider_message_id,
				fromAddress: input.from,
				fromNormal: address,
				contactId: contact_id,
				/* One character past the bound keeps "too long" true for the engine. */
				body: storedBody(input.body),
				classification,
				receivedAt: now,
				createdAt: now,
			})
			.onConflictDoNothing()
			.returning({ id: inboundMessages.id });
		if (inserted.length === 0)
			return { message_id, duplicate: true, classification, cancelled: 0 };
		await recordAudit(tx, {
			actor_type: "system",
			action: "inbound_message_recorded",
			entity_type: "inbound_message",
			entity_id: message_id,
			data: { channel: input.channel, classification },
			at: now,
		});

		let cancelled = 0;
		if (classification === "stop") {
			const stop_id = txDeps.ids.uuid();
			await tx.insert(messageOptOuts).values({
				id: stop_id,
				address: address ?? input.from,
				contactId: contact_id,
				kind: "stop_keyword",
				source: "inbound",
				at: now,
			});
			await recordAudit(tx, {
				actor_type: "system",
				action: "opt_out_recorded",
				entity_type: "opt_out",
				entity_id: stop_id,
				data: { kind: "stop_keyword", channel: input.channel },
				at: now,
			});
			cancelled = await cancelQueued(tx, now, {
				address,
				contact_ids: matches,
			});
			if (address !== null && base !== undefined) {
				const ctx = { ...base, deps: txDeps };
				const known =
					contact_id === null
						? undefined
						: (await recipientsOf(ctx, [contact_id])).get(contact_id);
				await queueStopConfirmation(
					ctx,
					{ id: stop_id, at: now, address, channel: input.channel },
					known ?? strangerRecipient("inbound", message_id, address),
				);
			}
		}
		if (
			address === null &&
			(classification === "stop" || classification === "stop_uncertain")
		)
			await raiseFollowUpTask(txDeps, {
				dedupe_key: `inbound:unreadable:${message_id}`,
				reason: "opt_out_unattributed",
				title: "A STOP came from an address that cannot be read",
				detail: "opt_out_uncertain",
				urgent: false,
			});
		else if (unproven)
			await raiseFollowUpTask(txDeps, {
				dedupe_key: `inbound:unproven:${message_id}`,
				reason: "opt_out_uncertain",
				title: "A STOP came from an address that is not exactly one on file",
				detail: "opt_out_uncertain",
				urgent: false,
				contact_id,
			});
		else if (classification === "other")
			await raiseFollowUpTask(txDeps, {
				dedupe_key: `inbound:written:${contact_id ?? message_id}`,
				reason: "written_inquiry",
				title: "A written message arrived: please answer it",
				detail: input.channel,
				urgent: false,
				contact_id,
			});
		return { message_id, duplicate: false, classification, cancelled };
	});
}
