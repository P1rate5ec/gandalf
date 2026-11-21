import { type HistoryRow, parseHistoryRow } from "./caps.js";
import {
	OWN_ROW_IN_FLIGHT_STATUSES,
	OWN_ROW_RETRY_STATUSES,
} from "./claim_contract.js";
import { normaliseListAddress } from "./claim_normalise.js";
import { listOf, snapshot } from "./claim_read.js";

/*
 * The history a claim reads (spec E-07, E-08, E-13, E-21; contract C5, C14). Split from
 * claim_facts.ts for size. Pure; nothing here throws; the existing engine (caps.ts) is
 * not changed: what it counts is decided by what it is handed.
 *
 *   C5   the claimed key's own rows that are in flight or delivered nothing (failed,
 *        cancelled: retried) are left out; its rows in any other state stay and block
 *        (already_sent).
 *   C14  for the engine, the rows of any other key count as ONE row, the one whose status
 *        blocks most (sent, then dead, skipped, in flight, failed, cancelled; the first
 *        such row as given); and a key whose most blocking status is dead or failed held
 *        no transmission, so it is left out: it is no send for any cap. A row that is not
 *        a well-formed history record (caps.ts parseHistoryRow) is handed on as it is,
 *        for the engine to refuse.
 */

/** C5: the claimed key's own rows that are left out of history. */
const OWN_ROWS_LEFT_OUT: ReadonlySet<string> = new Set([
	...OWN_ROW_IN_FLIGHT_STATUSES,
	...OWN_ROW_RETRY_STATUSES,
]);

/** C14: how much a status blocks; higher blocks more. A Map: no prototype is consulted. */
const BLOCKING_RANK: ReadonlyMap<string, number> = new Map([
	["sent", 6],
	["dead", 5],
	["skipped", 4],
	["queued", 3],
	["leased", 3],
	["pending_approval", 3],
	["approved", 3],
	["failed", 2],
	["cancelled", 1],
]);

/** C14: a key whose most blocking row is one of these transmitted nothing. */
const NO_TRANSMISSION: ReadonlySet<string> = new Set(["dead", "failed"]);

export interface ClaimHistory {
	/** C5 alone: what the STOP confirmation reads (C11), every row of every key. */
	readonly rows: readonly unknown[];
	/** C5 and C14: what the engine is handed. */
	readonly engine: readonly unknown[];
}

function wellFormed(row: unknown): HistoryRow | undefined {
	try {
		return parseHistoryRow(row);
	} catch {
		return undefined;
	}
}

/** C14: one row per other key, of the status that blocks most; keys that transmitted nothing left out. */
function onceEach(rows: readonly unknown[], rowKey: string): unknown[] {
	const parsed = rows.map(wellFormed);
	const best = new Map<string, { index: number; rank: number }>();
	parsed.forEach((row, index) => {
		if (row === undefined || row.idempotency_key === rowKey) return;
		const rank = BLOCKING_RANK.get(row.status) ?? 0;
		const kept = best.get(row.idempotency_key);
		if (kept === undefined || rank > kept.rank)
			best.set(row.idempotency_key, { index, rank });
	});
	const counted = new Set<number>();
	for (const { index } of best.values()) {
		const status = parsed[index]?.status;
		if (status !== undefined && !NO_TRANSMISSION.has(status))
			counted.add(index);
	}
	return rows.filter((_, index) => {
		const row = parsed[index];
		return (
			row === undefined || row.idempotency_key === rowKey || counted.has(index)
		);
	});
}

/**
 * C5, C14: the history with addresses in normal form, without the claimed row's own rows
 * that are in flight or delivered nothing. undefined when the list is absent or not a
 * list (facts_incomplete: never guessed to be empty).
 */
export function readHistory(
	value: unknown,
	rowKey: string,
): ClaimHistory | undefined {
	const items = listOf(value);
	if (items === undefined) return undefined;
	const rows: unknown[] = [];
	for (const item of items) {
		const fields = snapshot(item);
		if (fields === undefined) {
			rows.push(item);
			continue;
		}
		if (
			fields.idempotency_key === rowKey &&
			typeof fields.status === "string" &&
			OWN_ROWS_LEFT_OUT.has(fields.status)
		)
			continue;
		if (typeof fields.address === "string")
			fields.address = normaliseListAddress(fields.address);
		rows.push(fields);
	}
	return { rows, engine: onceEach(rows, rowKey) };
}
