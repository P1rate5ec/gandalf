import {
	and,
	desc,
	eq,
	gte,
	inArray,
	isNotNull,
	isNull,
	lt,
	lte,
	notInArray,
} from "drizzle-orm";
import {
	EXPO_PUSH_TOKEN,
	ownerAgentPhoneDevices,
	ownerAgentPhonePushItems,
	ownerAgentPhonePushMessages,
	ownerAgentPhonePushTokens,
	ownerAgentTasks,
	type PUSH_PLATFORMS,
} from "../../db/schema.js";
import { recordAudit } from "../audit.js";
import { inTransaction, type ServiceDeps } from "../deps.js";

/*
 * OWNER ONLY (D-158). The push tables of migration 0024: one token per paired phone, the messages
 * handed to the push service, and what each phone was told about. The notifier that uses them is
 * src/owner/push/notifier.ts.
 */

export type PushPlatform = (typeof PUSH_PLATFORMS)[number];

export interface ActiveToken {
	readonly device_id: string;
	readonly token: string;
	readonly urgent_only: boolean;
	readonly updated_at: Date;
}

export interface TokenState {
	readonly registered: boolean;
	readonly urgent_only: boolean;
	readonly platform: PushPlatform | null;
	/** Why the last token stopped, when there is no live one. */
	readonly dropped: "device_not_registered" | "unpaired" | "turned_off" | null;
}

export const isExpoToken = (value: string): boolean =>
	EXPO_PUSH_TOKEN.test(value);

export async function tokenState(
	deps: ServiceDeps,
	device_id: string,
): Promise<TokenState> {
	const [row] = await deps.db
		.select()
		.from(ownerAgentPhonePushTokens)
		.where(eq(ownerAgentPhonePushTokens.deviceId, device_id));
	if (row === undefined)
		return {
			registered: false,
			urgent_only: false,
			platform: null,
			dropped: null,
		};
	return {
		registered: row.droppedAt === null,
		urgent_only: row.urgentOnly,
		platform: row.platform as PushPlatform,
		dropped:
			row.droppedAt === null
				? null
				: (row.droppedReason as TokenState["dropped"]),
	};
}

/**
 * The phone's token, after the owner turned alerts on. Replaces its earlier token; the same token
 * held by another (older) pairing of this phone moves here, so one phone never gets a thing twice.
 * Returns whether the token is new or changed (then what is already open is marked as seen).
 */
export async function registerToken(
	deps: ServiceDeps,
	input: {
		device_id: string;
		token: string;
		platform: PushPlatform;
		urgent_only: boolean;
	},
): Promise<{ changed: boolean }> {
	if (!isExpoToken(input.token)) throw new Error("not an Expo push token");
	const now = deps.clock.now();
	return inTransaction(deps, async (tx) => {
		const [device] = await tx
			.select({ revoked: ownerAgentPhoneDevices.revokedAt })
			.from(ownerAgentPhoneDevices)
			.where(eq(ownerAgentPhoneDevices.id, input.device_id))
			.for("update");
		if (device === undefined || device.revoked !== null)
			throw new Error("device is not paired");
		// Another pairing of the same phone held this token: it is gone from there.
		await tx
			.delete(ownerAgentPhonePushTokens)
			.where(
				and(
					eq(ownerAgentPhonePushTokens.token, input.token),
					notInArray(ownerAgentPhonePushTokens.deviceId, [input.device_id]),
				),
			);
		const [before] = await tx
			.select()
			.from(ownerAgentPhonePushTokens)
			.where(eq(ownerAgentPhonePushTokens.deviceId, input.device_id));
		const changed =
			before === undefined ||
			before.token !== input.token ||
			before.droppedAt !== null;
		await tx
			.insert(ownerAgentPhonePushTokens)
			.values({
				deviceId: input.device_id,
				token: input.token,
				platform: input.platform,
				urgentOnly: input.urgent_only,
				registeredAt: now,
				updatedAt: now,
			})
			.onConflictDoUpdate({
				target: ownerAgentPhonePushTokens.deviceId,
				set: {
					token: input.token,
					platform: input.platform,
					urgentOnly: input.urgent_only,
					updatedAt: now,
					...(changed ? { registeredAt: now } : {}),
					droppedAt: null,
					droppedReason: null,
				},
			});
		if (changed)
			await recordAudit(tx, {
				actor_type: "owner",
				action: "phone_push_on",
				entity_type: "phone_device",
				entity_id: input.device_id,
				data: { platform: input.platform, urgent_only: input.urgent_only },
				at: now,
			});
		return { changed };
	});
}

/** Urgent only, or everything; false when alerts are not on for this phone. */
export async function setUrgentOnly(
	deps: ServiceDeps,
	device_id: string,
	urgent_only: boolean,
): Promise<boolean> {
	const now = deps.clock.now();
	const rows = await deps.db
		.update(ownerAgentPhonePushTokens)
		.set({ urgentOnly: urgent_only, updatedAt: now })
		.where(
			and(
				eq(ownerAgentPhonePushTokens.deviceId, device_id),
				isNull(ownerAgentPhonePushTokens.droppedAt),
			),
		)
		.returning({ id: ownerAgentPhonePushTokens.deviceId });
	return rows.length > 0;
}

/** Stops alerts to a phone. `device_not_registered` only when its token is still the one that died. */
export async function dropToken(
	deps: ServiceDeps,
	device_id: string,
	reason: "device_not_registered" | "unpaired" | "turned_off",
	options: { unless_changed_since?: Date } = {},
): Promise<boolean> {
	const now = deps.clock.now();
	const rows = await deps.db
		.update(ownerAgentPhonePushTokens)
		.set({ droppedAt: now, droppedReason: reason, updatedAt: now })
		.where(
			and(
				eq(ownerAgentPhonePushTokens.deviceId, device_id),
				isNull(ownerAgentPhonePushTokens.droppedAt),
				...(options.unless_changed_since === undefined
					? []
					: [
							lte(
								ownerAgentPhonePushTokens.registeredAt,
								options.unless_changed_since,
							),
						]),
			),
		)
		.returning({ id: ownerAgentPhonePushTokens.deviceId });
	return rows.length > 0;
}

/** Every live token of a phone that is still paired. */
export function activeTokens(deps: ServiceDeps): Promise<ActiveToken[]> {
	return deps.db
		.select({
			device_id: ownerAgentPhonePushTokens.deviceId,
			token: ownerAgentPhonePushTokens.token,
			urgent_only: ownerAgentPhonePushTokens.urgentOnly,
			updated_at: ownerAgentPhonePushTokens.updatedAt,
		})
		.from(ownerAgentPhonePushTokens)
		.innerJoin(
			ownerAgentPhoneDevices,
			eq(ownerAgentPhoneDevices.id, ownerAgentPhonePushTokens.deviceId),
		)
		.where(
			and(
				isNull(ownerAgentPhonePushTokens.droppedAt),
				isNull(ownerAgentPhoneDevices.revokedAt),
			),
		);
}

/** Of these keys, those this phone was already told about. */
export async function noticedKeys(
	deps: ServiceDeps,
	device_id: string,
	keys: readonly string[],
): Promise<Set<string>> {
	if (keys.length === 0) return new Set();
	const rows = await deps.db
		.select({ key: ownerAgentPhonePushItems.itemKey })
		.from(ownerAgentPhonePushItems)
		.where(
			and(
				eq(ownerAgentPhonePushItems.deviceId, device_id),
				inArray(ownerAgentPhonePushItems.itemKey, [...keys]),
			),
		);
	return new Set(rows.map((r) => r.key));
}

/** Marks things as told (message null: already open when alerts were turned on). */
export async function markNoticed(
	deps: ServiceDeps,
	device_id: string,
	keys: readonly string[],
	message_id: string | null,
): Promise<void> {
	if (keys.length === 0) return;
	const now = deps.clock.now();
	await deps.db
		.insert(ownerAgentPhonePushItems)
		.values(
			keys.map((key) => ({
				deviceId: device_id,
				itemKey: key,
				messageId: message_id,
				noticedAt: now,
			})),
		)
		.onConflictDoNothing();
}

/** One message handed to the push service. */
export async function recordMessage(
	deps: ServiceDeps,
	input: {
		device_id: string;
		urgent: boolean;
		items: number;
		ticket: { ok: true; id: string } | { ok: false; error: string };
	},
): Promise<string> {
	const id = deps.ids.uuid();
	await deps.db.insert(ownerAgentPhonePushMessages).values({
		id,
		deviceId: input.device_id,
		sentAt: deps.clock.now(),
		urgent: input.urgent,
		items: input.items,
		ticketId: input.ticket.ok ? input.ticket.id : null,
		state: input.ticket.ok ? "accepted" : "failed",
		error: input.ticket.ok ? null : input.ticket.error,
	});
	return id;
}

/** Messages to this phone since `since`: all of them, and the urgent ones. */
export async function sentSince(
	deps: ServiceDeps,
	device_id: string,
	since: Date,
): Promise<{
	all: number;
	urgent: number;
	last: Date | null;
	last_urgent: Date | null;
	last_test: Date | null;
}> {
	const rows = await deps.db
		.select({
			urgent: ownerAgentPhonePushMessages.urgent,
			items: ownerAgentPhonePushMessages.items,
			at: ownerAgentPhonePushMessages.sentAt,
		})
		.from(ownerAgentPhonePushMessages)
		.where(
			and(
				eq(ownerAgentPhonePushMessages.deviceId, device_id),
				gte(ownerAgentPhonePushMessages.sentAt, since),
			),
		)
		.orderBy(desc(ownerAgentPhonePushMessages.sentAt));
	return {
		all: rows.length,
		urgent: rows.filter((r) => r.urgent).length,
		last: rows[0]?.at ?? null,
		last_urgent: rows.find((r) => r.urgent)?.at ?? null,
		last_test: rows.find((r) => r.items === 0)?.at ?? null,
	};
}

/** Messages whose receipt is due: taken at least `older_than` ago and not read yet. */
export function receiptsDue(
	deps: ServiceDeps,
	older_than: Date,
	limit: number,
): Promise<
	{ id: string; device_id: string; ticket_id: string; sent_at: Date }[]
> {
	return deps.db
		.select({
			id: ownerAgentPhonePushMessages.id,
			device_id: ownerAgentPhonePushMessages.deviceId,
			ticket_id: ownerAgentPhonePushMessages.ticketId,
			sent_at: ownerAgentPhonePushMessages.sentAt,
		})
		.from(ownerAgentPhonePushMessages)
		.where(
			and(
				eq(ownerAgentPhonePushMessages.state, "accepted"),
				isNotNull(ownerAgentPhonePushMessages.ticketId),
				lte(ownerAgentPhonePushMessages.sentAt, older_than),
			),
		)
		.orderBy(ownerAgentPhonePushMessages.sentAt)
		.limit(limit) as Promise<
		{ id: string; device_id: string; ticket_id: string; sent_at: Date }[]
	>;
}

export async function settleMessage(
	deps: ServiceDeps,
	id: string,
	outcome: { ok: true } | { ok: false; error: string },
): Promise<void> {
	await deps.db
		.update(ownerAgentPhonePushMessages)
		.set({
			state: outcome.ok ? "delivered" : "failed",
			error: outcome.ok ? null : outcome.error,
			checkedAt: deps.clock.now(),
		})
		.where(
			and(
				eq(ownerAgentPhonePushMessages.id, id),
				eq(ownerAgentPhonePushMessages.state, "accepted"),
			),
		);
}

/** Forgets told things older than `before` that are no longer open, so the table stays small. */
export async function pruneNoticed(
	deps: ServiceDeps,
	before: Date,
	still_open: readonly string[],
): Promise<void> {
	await deps.db
		.delete(ownerAgentPhonePushItems)
		.where(
			and(
				lt(ownerAgentPhonePushItems.noticedAt, before),
				...(still_open.length === 0
					? []
					: [notInArray(ownerAgentPhonePushItems.itemKey, [...still_open])]),
			),
		);
}

/** Of these assistant tasks, those the owner asked from his phone. */
export async function phoneAskedTasks(
	deps: ServiceDeps,
	ids: readonly string[],
): Promise<Set<string>> {
	if (ids.length === 0) return new Set();
	const rows = await deps.db
		.select({ id: ownerAgentTasks.id })
		.from(ownerAgentTasks)
		.where(
			and(
				inArray(ownerAgentTasks.id, [...ids]),
				eq(ownerAgentTasks.source, "owner_phone"),
			),
		);
	return new Set(rows.map((r) => r.id));
}
