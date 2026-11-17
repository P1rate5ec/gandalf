// Rebuild of task 13c, the outage path (D-024, D-053): shared helpers for the failing proofs
// named w2_13r_*. Test support only. Every caller value here is synthetic and obviously fake;
// the card number is the Visa test number, assembled at run time from its parts so no source
// line holds a card-shaped literal.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, asc, eq } from "drizzle-orm";
import { expect } from "vitest";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import type {
	LeadSpool,
	SpoolReadResult,
	SpoolRecord,
} from "../../../src/adapters/spool/port.js";
import type { Database } from "../../../src/db/client.js";
import {
	auditEvents,
	calls,
	callTurns,
	tasks,
} from "../../../src/db/schema.js";
import type { Harness } from "../../unit/receptionist/support.js";
import { START } from "./support.js";

export const NAME = "Zorbo Testcaller";
export const PHONE = "+14165550123";
export const URGENT_TITLE = "Urgent situation reported";
export const IMPORTED_ACTION = "spool_record_imported";

/** One four-digit group of the Visa test number, and its first group. */
const ONES = "1".repeat(4);
const FIRST_GROUP = `4${"1".repeat(3)}`;
/** The Visa test number (never a real card), spaced and compact. */
export const CARD = [FIRST_GROUP, ONES, ONES, ONES].join(" ");
/** Digit runs that are any half of the card: none may be stored anywhere. */
export const CARD_RUNS = [
	`${FIRST_GROUP} ${ONES}`,
	`${ONES} ${ONES}`,
	`${FIRST_GROUP}${ONES}`,
	`${ONES}${ONES}`,
	[FIRST_GROUP, ONES, ONES].join(""),
	[FIRST_GROUP, ONES, ONES].join(" "),
];
/** The card split in two: the first half said with the database up, the second after. */
export const CARD_FIRST_HALF = `my card is ${FIRST_GROUP} ${ONES}`;
export const CARD_SECOND_HALF = `${ONES} ${ONES} thanks`;
/** Twelve card digits (accepted as a phone number by the fallback) and the last group. */
export const CARD_TWELVE = [FIRST_GROUP, ONES, ONES].join(" ");
export const CARD_LAST_GROUP = ONES;

/** A temporary spool directory, removed by `remove()`. */
export function spoolDir(prefix: string): {
	dir: string;
	file: string;
	remove(): void;
} {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	return {
		dir,
		file: join(dir, "leads.jsonl"),
		remove: () => rmSync(dir, { recursive: true, force: true }),
	};
}

/** The spool file's non-empty lines ([] when there is no file). */
export function linesOf(file: string): string[] {
	try {
		return readFileSync(file, "utf8")
			.split("\n")
			.filter((l) => l !== "");
	} catch {
		return [];
	}
}

/**
 * The brain's spool, mirrored into a real spool file: each `sync()` appends the records the
 * session wrote since the last one, in order, through the file adapter (as the brain would).
 */
export class FileMirror {
	readonly spool: FileLeadSpool;
	private copied = 0;
	constructor(
		private readonly harness: Harness,
		dir: string,
	) {
		this.spool = new FileLeadSpool(dir);
	}
	async sync(): Promise<number> {
		const records = this.harness.spool.records;
		const fresh = records.slice(this.copied);
		for (const record of fresh) await this.spool.append(record);
		this.copied = records.length;
		return fresh.length;
	}
}

export type Pair = `${"caller" | "assistant"}: ${string}`;

export function pair(turn: { role: string; text: string }): Pair {
	return `${turn.role as "caller" | "assistant"}: ${turn.text}`;
}

/** The stored transcript of a call, oldest first, as "role: text". */
export async function storedPairs(
	db: Database,
	call_id: string,
): Promise<Pair[]> {
	const rows = await db
		.select()
		.from(callTurns)
		.where(eq(callTurns.callId, call_id))
		.orderBy(asc(callTurns.seq));
	return rows.map(pair);
}

/** Every distinct turn of the records, as "role: text" (the fixtures never repeat a text). */
export function recordPairs(records: readonly SpoolRecord[]): Pair[] {
	return [...new Set(records.flatMap((r) => r.turns.map(pair)))];
}

/**
 * D-024: every turn captured in any of the records is in the stored transcript exactly once,
 * and nothing else is stored for the call (the live-stored turns are in the records too).
 */
export async function expectEachTurnOnce(
	db: Database,
	call_id: string,
	records: readonly SpoolRecord[],
): Promise<void> {
	const stored = await storedPairs(db, call_id);
	for (const turn of recordPairs(records))
		expect(
			stored.filter((s) => s === turn),
			`stored exactly once: ${turn}`,
		).toHaveLength(1);
	expect([...stored].sort()).toEqual([...recordPairs(records)].sort());
}

export async function callByProviderId(db: Database, provider_call_id: string) {
	const rows = await db
		.select()
		.from(calls)
		.where(eq(calls.providerCallId, provider_call_id));
	expect(rows, `one call row for ${provider_call_id}`).toHaveLength(1);
	const [row] = rows;
	if (row === undefined) throw new Error("no call row");
	return row;
}

export async function tasksOfCall(db: Database, call_id: string) {
	return db
		.select()
		.from(tasks)
		.where(eq(tasks.callId, call_id))
		.orderBy(asc(tasks.createdAt), asc(tasks.id));
}

export async function importAudits(db: Database, spool_id: string) {
	return db
		.select()
		.from(auditEvents)
		.where(
			and(
				eq(auditEvents.action, IMPORTED_ACTION),
				eq(auditEvents.entityId, spool_id),
			),
		);
}

/** OP-11: what the emergency path raises for the owner, exactly once (task and flag). */
export async function expectUrgentOnce(
	db: Database,
	call_id: string,
): Promise<string> {
	const [call] = await db.select().from(calls).where(eq(calls.id, call_id));
	expect(call?.urgent, "the call is marked urgent").toBe(true);
	const urgent = (await tasksOfCall(db, call_id)).filter(
		(t) => t.kind === "urgent",
	);
	expect(urgent, "one urgent task").toHaveLength(1);
	expect(urgent[0]?.title).toBe(URGENT_TITLE);
	return urgent[0]?.id ?? "";
}

/** No half of the card in `value` (JSON text). */
export function expectNoCardRun(where: string, value: unknown): void {
	const json = typeof value === "string" ? value : JSON.stringify(value);
	for (const run of CARD_RUNS) expect(json, where).not.toContain(run);
}

// OP-7 (two replays at once), shared by the embedded proof and the real-PostgreSQL proof.

export function concurrentRecords(): SpoolRecord[] {
	return [1, 2, 3].map((n) => ({
		spool_id: `00000000-0000-4000-8000-00000000a70${n}`,
		recorded_at: START.toISOString(),
		call: {
			provider: "testvoice",
			provider_call_id: `pc-concurrent-${n}`,
			from_e164: PHONE,
			to_e164: null,
		},
		captured: { name: NAME, phone: PHONE },
		turns: [
			{ role: "assistant", text: `greeting for call ${n}` },
			{ role: "caller", text: `the words of call ${n}` },
		],
		reason: "database_unavailable",
	}));
}

/** What each of two runs is handed: the same records, every time. */
export class ListingSpool implements LeadSpool {
	constructor(private readonly records: readonly SpoolRecord[]) {}
	async append(): Promise<void> {}
	async readPending(): Promise<SpoolReadResult> {
		return { records: [...this.records], corrupt_lines: [] };
	}
	async markReplayed(): Promise<void> {}
}

/** OP-7: each record imported once: one import audit, each turn once, one callback task. */
export async function expectImportedOnce(
	db: Database,
	records: readonly SpoolRecord[],
): Promise<void> {
	for (const record of records) {
		expect(
			await importAudits(db, record.spool_id),
			`one import of ${record.spool_id}`,
		).toHaveLength(1);
		const call = await callByProviderId(db, record.call.provider_call_id);
		await expectEachTurnOnce(db, call.id, [record]);
		expect(
			(await db.select().from(tasks)).filter(
				(t) => t.callId === call.id && t.kind === "callback",
			),
		).toHaveLength(1);
	}
}
