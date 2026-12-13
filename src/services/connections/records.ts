import { and, eq, lt, ne, or } from "drizzle-orm";
import { LOCATION_PATH } from "../../adapters/google_business/port.js";
import {
	businessReviews,
	connectionBusy,
	connectionDrafts,
	connectionInvoices,
	connectionSeen,
	connections,
} from "../../db/schema.js";
import {
	CATALOG,
	type ConnectionName,
	type ConnectionRecord,
	grantedUses,
	isConnectionName,
	STORED_STATES,
	type StoredState,
} from "../../domain/connections/index.js";
import { recordAudit } from "../audit.js";
import { type DbOrTx, inTransaction, type ServiceDeps } from "../deps.js";

/*
 * The connections' rows (migration 0023, D-157): read, switched, narrowed, marked. Every change is
 * audited by name and kind only (never an address, a scope list's owner or a token).
 */

export interface ConnectionSettings {
	/** Gmail: the label whose mail is read; none chosen reads nothing (review F-6, D-161). */
	readonly gmail_label?: string;
	/** Gmail: that label's name as shown. */
	readonly gmail_label_name?: string;
	/** Calendar: the calendars whose busy times are read. */
	readonly calendars?: readonly string[];
	/** Calendar: where approved visits are added, and its name as shown. */
	readonly write_calendar?: string;
	readonly write_calendar_name?: string;
	/** QuickBooks: the company and its base. */
	readonly realm_id?: string;
	readonly environment?: "sandbox" | "production";
	/** Google reviews: the business whose reviews are read (`accounts/{a}/locations/{l}`), and its name (D-167). */
	readonly business_location?: string;
	readonly business_location_name?: string;
}

export interface ConnectionRow extends ConnectionRecord {
	readonly account: string | null;
	readonly settings: ConnectionSettings;
	readonly connected_at: Date;
	readonly last_sync_at: Date | null;
	readonly last_sync_outcome: "ok" | "failed" | null;
	readonly last_sync_note: string | null;
	readonly updated_at: Date;
}

const strings = (value: unknown): string[] =>
	Array.isArray(value)
		? value.filter((v): v is string => typeof v === "string")
		: [];

function settingsOf(value: unknown): ConnectionSettings {
	if (typeof value !== "object" || value === null) return {};
	const v = value as Record<string, unknown>;
	const out: Record<string, unknown> = {};
	if (typeof v.gmail_label === "string") out.gmail_label = v.gmail_label;
	if (typeof v.gmail_label_name === "string")
		out.gmail_label_name = v.gmail_label_name;
	if (Array.isArray(v.calendars)) out.calendars = strings(v.calendars);
	if (typeof v.write_calendar === "string")
		out.write_calendar = v.write_calendar;
	if (typeof v.write_calendar_name === "string")
		out.write_calendar_name = v.write_calendar_name;
	if (typeof v.realm_id === "string") out.realm_id = v.realm_id;
	if (v.environment === "sandbox" || v.environment === "production")
		out.environment = v.environment;
	if (
		typeof v.business_location === "string" &&
		LOCATION_PATH.test(v.business_location)
	)
		out.business_location = v.business_location;
	if (typeof v.business_location_name === "string")
		out.business_location_name = v.business_location_name;
	return out as ConnectionSettings;
}

type Row = typeof connections.$inferSelect;

function rowOf(row: Row): ConnectionRow | undefined {
	if (
		!isConnectionName(row.name) ||
		!(STORED_STATES as readonly string[]).includes(row.state)
	)
		return undefined;
	const granted = strings(row.grantedScopes);
	// A use is kept only while its scopes are granted: a stored list can never widen the grant.
	const allowed = grantedUses(row.name, granted);
	return {
		name: row.name,
		state: row.state as StoredState,
		switched_on: row.switchedOn,
		granted_scopes: granted,
		uses: strings(row.uses).filter((u) => allowed.includes(u)),
		account: row.account,
		settings: settingsOf(row.settings),
		connected_at: row.connectedAt,
		last_sync_at: row.lastSyncAt,
		last_sync_outcome:
			row.lastSyncOutcome === "ok" || row.lastSyncOutcome === "failed"
				? row.lastSyncOutcome
				: null,
		last_sync_note: row.lastSyncNote,
		updated_at: row.updatedAt,
	};
}

export async function connectionRow(
	db: DbOrTx,
	name: ConnectionName,
): Promise<ConnectionRow | undefined> {
	const [row] = await db
		.select()
		.from(connections)
		.where(eq(connections.name, name));
	return row === undefined ? undefined : rowOf(row);
}

/** Every connection, in the catalogue's order; one never connected is absent. */
export async function connectionRows(
	db: DbOrTx,
): Promise<Map<ConnectionName, ConnectionRow>> {
	const rows = await db.select().from(connections);
	const out = new Map<ConnectionName, ConnectionRow>();
	for (const row of rows) {
		const one = rowOf(row);
		if (one !== undefined) out.set(one.name, one);
	}
	return out;
}

/** After `pnpm connect`: connected and OFF, with the uses the grant allows of those asked for. */
export async function recordConnected(
	deps: ServiceDeps,
	input: {
		name: ConnectionName;
		account: string | null;
		granted_scopes: readonly string[];
		asked_uses: readonly string[];
		settings: ConnectionSettings;
	},
): Promise<ConnectionRow> {
	const now = deps.clock.now();
	const allowed = grantedUses(input.name, input.granted_scopes);
	const uses = CATALOG[input.name].uses
		.map((u) => u.key)
		.filter((u) => allowed.includes(u) && input.asked_uses.includes(u));
	const values = {
		state: "connected",
		switchedOn: false,
		account: input.account,
		grantedScopes: [...input.granted_scopes].sort(),
		uses,
		settings: { ...input.settings },
		connectedAt: now,
		disconnectedAt: null,
		lastSyncAt: null,
		lastSyncOutcome: null,
		lastSyncNote: null,
		updatedAt: now,
	};
	await inTransaction(deps, async (tx) => {
		await tx
			.insert(connections)
			.values({ name: input.name, ...values })
			.onConflictDoUpdate({ target: connections.name, set: values });
		await recordAudit(tx, {
			actor_type: "owner",
			action: "connection_connected",
			entity_type: "connection",
			entity_id: input.name,
			data: { uses },
			at: now,
		});
	});
	const row = await connectionRow(deps.db, input.name);
	if (row === undefined)
		throw new Error("recordConnected: the row is not there");
	return row;
}

/** Deletes what was read through a connection that may no longer be used. */
async function forget(
	tx: DbOrTx,
	name: ConnectionName,
	now: Date,
	uses: readonly string[],
): Promise<void> {
	if (name === "calendar" && !uses.includes("busy_times"))
		await tx.delete(connectionBusy);
	if (name === "quickbooks" && !uses.includes("read_invoices"))
		await tx.delete(connectionInvoices);
	// D-167: the reviews read, and every reply with them (the replies' rows go with their review).
	if (name === "google_business" && !uses.includes("read_reviews"))
		await tx.delete(businessReviews);
	// Waiting drafts of a use now off can no longer be approved.
	const off: string[] = [];
	if (name === "gmail" && !uses.includes("draft_replies"))
		off.push("gmail_reply");
	if (name === "calendar" && !uses.includes("write_visits"))
		off.push("calendar_visit");
	if (name === "quickbooks" && !uses.includes("draft_reminders"))
		off.push("invoice_reminder");
	for (const kind of off)
		await tx
			.update(connectionDrafts)
			.set({
				state: "withdrawn",
				decidedAt: now,
				resultNote: "The connection or this use was turned off.",
			})
			.where(
				and(
					eq(connectionDrafts.kind, kind),
					eq(connectionDrafts.state, "waiting"),
				),
			);
}

export type SwitchResult =
	| { ok: true; row: ConnectionRow }
	| { ok: false; code: "not_connected" | "needs_reconnect" | "no_uses" };

export async function switchConnection(
	deps: ServiceDeps,
	name: ConnectionName,
	on: boolean,
): Promise<SwitchResult> {
	const now = deps.clock.now();
	return inTransaction(deps, async (tx) => {
		const [locked] = await tx
			.select()
			.from(connections)
			.where(eq(connections.name, name))
			.for("update");
		const row = locked === undefined ? undefined : rowOf(locked);
		if (row === undefined || row.state === "disconnected")
			return { ok: false, code: "not_connected" } as const;
		if (on && row.state === "needs_reconnect")
			return { ok: false, code: "needs_reconnect" } as const;
		if (on && row.uses.length === 0)
			return { ok: false, code: "no_uses" } as const;
		await tx
			.update(connections)
			.set({ switchedOn: on, updatedAt: now })
			.where(eq(connections.name, name));
		if (!on) await forget(tx, name, now, []);
		await recordAudit(tx, {
			actor_type: "owner",
			action: on ? "connection_switched_on" : "connection_switched_off",
			entity_type: "connection",
			entity_id: name,
			at: now,
		});
		const after = await connectionRow(tx, name);
		if (after === undefined)
			throw new Error("switchConnection: the row is not there");
		return { ok: true, row: after } as const;
	});
}

export type UsesResult =
	| { ok: true; row: ConnectionRow }
	| { ok: false; code: "not_connected" | "not_granted"; use?: string };

/** Narrow or widen the uses within what was granted; an empty list switches the connection off. */
export async function setUses(
	deps: ServiceDeps,
	name: ConnectionName,
	uses: readonly string[],
): Promise<UsesResult> {
	const now = deps.clock.now();
	return inTransaction(deps, async (tx) => {
		const [locked] = await tx
			.select()
			.from(connections)
			.where(eq(connections.name, name))
			.for("update");
		const row = locked === undefined ? undefined : rowOf(locked);
		if (row === undefined || row.state === "disconnected")
			return { ok: false, code: "not_connected" } as const;
		const allowed = grantedUses(name, row.granted_scopes);
		const missing = uses.find((u) => !allowed.includes(u));
		if (missing !== undefined)
			return { ok: false, code: "not_granted", use: missing } as const;
		const ordered = CATALOG[name].uses
			.map((u) => u.key)
			.filter((u) => uses.includes(u));
		await tx
			.update(connections)
			.set({
				uses: ordered,
				updatedAt: now,
				...(ordered.length === 0 ? { switchedOn: false } : {}),
			})
			.where(eq(connections.name, name));
		await forget(tx, name, now, ordered);
		await recordAudit(tx, {
			actor_type: "owner",
			action: "connection_uses_set",
			entity_type: "connection",
			entity_id: name,
			data: { uses: ordered },
			at: now,
		});
		const after = await connectionRow(tx, name);
		if (after === undefined) throw new Error("setUses: the row is not there");
		return { ok: true, row: after } as const;
	});
}

export async function setSettings(
	deps: ServiceDeps,
	name: ConnectionName,
	settings: ConnectionSettings,
): Promise<boolean> {
	const now = deps.clock.now();
	return inTransaction(deps, async (tx) => {
		const row = await connectionRow(tx, name);
		if (row === undefined || row.state === "disconnected") return false;
		await tx
			.update(connections)
			.set({ settings: { ...row.settings, ...settings }, updatedAt: now })
			.where(eq(connections.name, name));
		await recordAudit(tx, {
			actor_type: "owner",
			action: "connection_settings_set",
			entity_type: "connection",
			entity_id: name,
			data: { keys: Object.keys(settings).sort() },
			at: now,
		});
		return true;
	});
}

/** The provider refused the grant: off, and nothing more is read until he connects again. */
export async function markNeedsReconnect(
	deps: ServiceDeps,
	name: ConnectionName,
): Promise<void> {
	const now = deps.clock.now();
	await inTransaction(deps, async (tx) => {
		const updated = await tx
			.update(connections)
			.set({
				state: "needs_reconnect",
				switchedOn: false,
				lastSyncAt: now,
				lastSyncOutcome: "failed",
				lastSyncNote:
					"The provider no longer accepts this connection. Connect it again on the computer.",
				updatedAt: now,
			})
			.where(
				and(eq(connections.name, name), ne(connections.state, "disconnected")),
			)
			.returning({ name: connections.name });
		if (updated.length === 0) return;
		await forget(tx, name, now, []);
		await recordAudit(tx, {
			actor_type: "system",
			action: "connection_needs_reconnect",
			entity_type: "connection",
			entity_id: name,
			at: now,
		});
	});
}

export async function markSynced(
	deps: ServiceDeps,
	name: ConnectionName,
	outcome: "ok" | "failed",
	note: string,
): Promise<void> {
	const now = deps.clock.now();
	await deps.db
		.update(connections)
		.set({
			lastSyncAt: now,
			lastSyncOutcome: outcome,
			lastSyncNote: note.slice(0, 300),
			updatedAt: now,
		})
		.where(eq(connections.name, name));
}

/** The local half of a disconnect: off, uses and scopes cleared, everything read deleted. */
export async function recordDisconnected(
	deps: ServiceDeps,
	name: ConnectionName,
	revoked: string,
): Promise<void> {
	const now = deps.clock.now();
	await inTransaction(deps, async (tx) => {
		await tx
			.update(connections)
			.set({
				state: "disconnected",
				switchedOn: false,
				uses: [],
				grantedScopes: [],
				settings: {},
				account: null,
				disconnectedAt: now,
				updatedAt: now,
			})
			.where(eq(connections.name, name));
		await forget(tx, name, now, []);
		if (name === "gmail")
			await tx
				.delete(connectionSeen)
				.where(eq(connectionSeen.connection, "gmail"));
		await recordAudit(tx, {
			actor_type: "owner",
			action: "connection_disconnected",
			entity_type: "connection",
			entity_id: name,
			data: { revoked },
			at: now,
		});
	});
}

/** How long a decided draft or an invoice no longer seen is kept (D-157). */
export const CONNECTION_RECORD_DAYS = 30;

/**
 * Retention (D-157): decided drafts after 30 days, invoices not seen for 30 days. Run after every
 * read, and by `pnpm retention:purge` (review F-7, D-161) so they go even when nothing is reading.
 */
export async function purgeOldConnectionRecords(
	deps: Pick<ServiceDeps, "db" | "clock">,
): Promise<{ drafts: number; invoices: number }> {
	const cutoff = new Date(
		deps.clock.now().getTime() - CONNECTION_RECORD_DAYS * 86_400_000,
	);
	const drafts = await deps.db
		.delete(connectionDrafts)
		.where(
			or(
				and(
					ne(connectionDrafts.state, "waiting"),
					lt(connectionDrafts.decidedAt, cutoff),
				),
				and(
					eq(connectionDrafts.state, "waiting"),
					lt(connectionDrafts.expiresAt, cutoff),
				),
			),
		)
		.returning({ id: connectionDrafts.id });
	const invoices = await deps.db
		.delete(connectionInvoices)
		.where(lt(connectionInvoices.seenAt, cutoff))
		.returning({ id: connectionInvoices.id });
	return { drafts: drafts.length, invoices: invoices.length };
}
