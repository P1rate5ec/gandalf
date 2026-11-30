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
import { redactCardNumbers } from "../../domain/safety/redact_card_numbers.js";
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
 *
 * FL-98 (D-109): the body is stored with every card number replaced by the card mark, the
 * whole body screened before it is cut (a card across the bound leaves no part behind). Its
 * classification is the stricter of the body as it came and the body as stored (fix round 1,
 * D-3), so the database says what the engine holds and the owner can clear it; the engine also
 * trusts that stored reading where it holds more than the stored body would (stops.ts
 * inboundReading).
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
): Promise<string[]> {
	const rows = await tx
		.select({ id: contacts.id })
		.from(contacts)
		.where(
			channel === "sms"
				? eq(contacts.phoneE164, address)
				: sql`lower(trim(${contacts.email})) = ${address}`,
		);
	return rows.map((row) => row.id);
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

type Reading = RecordedInbound["classification"];

/** A body's reading, as the engine reads it: its words, and over the bound never ordinary (C2). */
function readingOf(body: string): Reading {
	const said = classifyInbound(boundInboundText(body));
	return body.length > MAX_INBOUND_TEXT_CHARS && said !== "stop"
		? "stop_uncertain"
		: said;
}

/** A STOP over an uncertain STOP over the rest; else the first reading. */
function stricter(first: Reading, second: Reading): Reading {
	for (const hold of ["stop", "stop_uncertain"] as const)
		if (first === hold || second === hold) return hold;
	return first;
}

export async function recordInboundMessage(
	deps: ServiceDeps,
	raw: InboundMessageInput,
): Promise<RecordedInbound> {
	const input = inputSchema.parse(raw);
	const now = deps.clock.now();
	/* FL-98: no card number is kept; screened whole, before the cut. */
	const stored = redactCardNumbers(input.body).text.slice(
		0,
		MAX_INBOUND_TEXT_CHARS + 1,
	);
	/* D-3: what is stored is what the engine reads again; the stricter reading is kept. */
	const classification = stricter(readingOf(input.body), readingOf(stored));
	const normal = normaliseAddress(input.channel, input.from);
	const address = normal.ok ? normal.address : null;

	const base =
		classification === "stop" ? await contextOrNone(deps, now) : undefined;

	return inTransaction(deps, async (tx, txDeps) => {
		const message_id = txDeps.ids.uuid();
		const matches =
			address === null ? [] : await contactsAt(tx, input.channel, address);
		const contact_id = matches.length === 1 ? (matches[0] ?? null) : null;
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
				body: stored,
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
