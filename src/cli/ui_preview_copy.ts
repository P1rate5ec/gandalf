import { randomUUID } from "node:crypto";
import type { Database } from "../db/client.js";
import {
	appointments,
	auditEvents,
	calls,
	callTurns,
	consentRecords,
	contacts,
	jobSites,
	leads,
	negotiationEvents,
	negotiationPolicies,
	outboundMessages,
	pendingActions,
	productRequests,
	products,
	tasks,
	toolInvocations,
} from "../db/schema.js";

/*
 * Copies everything one simulator run wrote (its own in-memory database) into the preview
 * database, for `pnpm ui:preview` only. Every uuid gets a fresh value (each run counts its
 * ids from 1), every instant moves by `shiftMs` (each run starts at the same fixture time),
 * and a row that would collide with one already copied (the same product SKU, policy
 * version or phone number) is merged into that row instead.
 */

/** Parents before children, so every reference is already present when a row arrives. */
const ORDER = [
	negotiationPolicies,
	products,
	contacts,
	jobSites,
	calls,
	callTurns,
	leads,
	appointments,
	tasks,
	productRequests,
	negotiationEvents,
	pendingActions,
	toolInvocations,
	consentRecords,
	outboundMessages,
	auditEvents,
] as const;

type Row = Record<string, unknown>;
// One table type stands in for all: the query builder's surface is the same for each.
type AnyTable = typeof contacts;

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

async function rowsOf(db: Database, table: unknown): Promise<Row[]> {
	return (await db.select().from(table as AnyTable)) as unknown as Row[];
}

function remap(
	value: unknown,
	ids: Map<string, string>,
	shiftMs: number,
): unknown {
	if (value instanceof Date) return new Date(value.getTime() + shiftMs);
	if (typeof value === "string")
		return value.replace(UUID, (id) => ids.get(id.toLowerCase()) ?? id);
	if (Array.isArray(value)) return value.map((v) => remap(v, ids, shiftMs));
	if (value !== null && typeof value === "object") {
		return Object.fromEntries(
			Object.entries(value).map(([k, v]) => [
				remap(k, ids, 0) as string,
				remap(v, ids, shiftMs),
			]),
		);
	}
	return value;
}

/** The key under which a row would collide with one already in the target, if any. */
function naturalKey(table: unknown, row: Row): string | undefined {
	if (table === products) return `sku:${String(row.sku)}`;
	if (table === negotiationPolicies) return `version:${String(row.version)}`;
	if (table === contacts && typeof row.phoneE164 === "string")
		return `phone:${row.phoneE164}`;
	return undefined;
}

export interface CopyReport {
	readonly copied: number;
	readonly merged: number;
}

export async function copyRun(
	from: Database,
	to: Database,
	shiftMs: number,
): Promise<CopyReport> {
	const source = new Map<unknown, Row[]>();
	for (const table of ORDER) source.set(table, await rowsOf(from, table));

	// Existing rows a copied row may merge into, by natural key.
	const existing = new Map<string, string>();
	for (const table of [products, negotiationPolicies, contacts]) {
		for (const row of await rowsOf(to, table)) {
			const key = naturalKey(table, row);
			if (key !== undefined && typeof row.id === "string")
				existing.set(key, row.id);
		}
	}

	const ids = new Map<string, string>();
	const skip = new Set<Row>();
	for (const table of ORDER) {
		for (const row of source.get(table) ?? []) {
			if (typeof row.id !== "string") continue;
			const key = naturalKey(table, row);
			const merged = key === undefined ? undefined : existing.get(key);
			if (merged !== undefined) {
				ids.set(row.id.toLowerCase(), merged);
				skip.add(row);
			} else {
				ids.set(row.id.toLowerCase(), randomUUID());
			}
		}
	}

	let copied = 0;
	for (const table of ORDER) {
		for (const row of source.get(table) ?? []) {
			if (skip.has(row)) continue;
			const next = remap(row, ids, shiftMs) as Row;
			// Identity columns (audit and negotiation events) are numbered by the target.
			if (typeof row.id === "number") delete next.id;
			await to.insert(table as AnyTable).values(next as never);
			copied++;
		}
	}
	return { copied, merged: skip.size };
}
