// CTO night review m-1, ruling D-121: the reminder's note has ONE deadline of 500 ms in all,
// measured from the start of the note, not 500 ms for each of its reads. Before each read the time
// left is that read's limit; with no time left the note is given up (its savepoint rolled back, one
// `call_note_unbuilt` log line with no word of the note) and the emergency goes with its plain body
// (invariant 7). The slowness here is client side: every table read of the note's is held 200 ms in
// the driver (PGlite's transaction handle), so no statement_timeout can cut it, and what is proved
// is that the note stops ISSUING reads once its half second is spent.
import type { PGlite } from "@electric-sql/pglite";
import { afterEach, expect, test } from "vitest";
import { noteText } from "../../../src/domain/call_note/note.js";
import { buildCallNote } from "../../../src/services/call_note.js";
import type { DeliverySettings } from "../../../src/services/delivery/settings.js";
import {
	alertKey,
	loadAlert,
} from "../../../src/services/delivery/source_alert.js";
import { endedAlert } from "./call_note_support.js";
import { createDelivery, ON } from "./support.js";

/** D-121: the note's whole budget. */
const DEADLINE_MS = 500;
/** Each table read of the note's, held this long in the driver. */
const SLOW_MS = 200;
/**
 * A read may reach the driver a little after the check that let it go (one `set local` round trip
 * in process, a few ms). 100 ms covers that on a loaded machine and is still far below the next
 * read the old code makes (about 600, 800, 1000 ms...).
 */
const SLACK_MS = 100;
/**
 * The wall clock, loosely: the deadline, one read already in flight when it passes (it runs its
 * full 200 ms here, as nothing client side cuts it), and 300 ms for a loaded machine. The old code
 * takes about 13 reads x 200 ms.
 */
const WALL_MS = DEADLINE_MS + SLOW_MS + 300;

const SETTINGS: DeliverySettings = {
	...ON,
	call_notes: false,
	outbound_messages: false,
	follow_ups: false,
	text_replies: false,
};
const TODAY = (id: string, n: number) =>
	`Emergency call (reminder ${n}): a caller reported something urgent and nobody has acknowledged it yet. Open the urgent task now. Alert ${id.slice(0, 8)}.`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A table read: a select with a from. Not `current_setting`, `set_config` or `set local`. */
const READ = /^\s*select\b[\s\S]*\bfrom\b/i;

/**
 * Every query run in a transaction goes through PGlite's transaction handle (drizzle's savepoints
 * too). Once armed, the first table read (loadAlert's own read of the alert) goes at once, and every
 * later one is held SLOW_MS; the moment each was issued, from `t0`, is kept.
 */
function slowReads(client: PGlite) {
	const starts: number[] = [];
	let armed: { t0: number; skip: number } | undefined;
	const original = client.transaction.bind(client);
	client.transaction = ((callback: (tx: unknown) => Promise<unknown>) =>
		original((tx) =>
			callback(
				new Proxy(tx, {
					get(target, key) {
						const value = Reflect.get(target, key, target);
						if (typeof value !== "function") return value;
						if (key !== "query") return value.bind(target);
						return async (query: string, ...rest: unknown[]) => {
							if (armed !== undefined && READ.test(query)) {
								if (armed.skip > 0) armed.skip--;
								else {
									starts.push(performance.now() - armed.t0);
									await sleep(SLOW_MS);
								}
							}
							return value.call(target, query, ...rest);
						};
					},
				}),
			),
		)) as PGlite["transaction"];
	return {
		starts,
		arm: () => {
			armed = { t0: performance.now(), skip: 1 };
		},
	};
}

let d: Awaited<ReturnType<typeof createDelivery>>;
afterEach(() => d?.close());

test("m-1 (D-121): slow note reads: the note gives up at 500 ms in all, and the emergency goes plain", async () => {
	d = await createDelivery(SETTINGS);
	const slow = slowReads((d.deps.db as unknown as { $client: PGlite }).$client);
	const { id, callId } = await endedAlert(d.w);
	const candidate = {
		source: "owner_alert" as const,
		source_id: id,
		key: alertKey(id, 1, 2),
		recipient_kind: "owner" as const,
	};
	const logs: [string, Record<string, unknown>][] = [];
	const load = () =>
		d.deps.db.transaction(async (tx) => {
			const loaded = await loadAlert(
				{ ...d.deps, db: tx },
				SETTINGS,
				candidate,
				(event, fields) => logs.push([event, fields]),
			);
			// The emergency's own transaction is still usable after its note.
			await tx.execute("select 1");
			return loaded;
		});

	// The control, at full speed: this reminder carries the note.
	const note = await buildCallNote(d.deps, callId);
	expect(note).toBeDefined();
	const control = await load();
	expect(control?.body).toBe(
		`${TODAY(id, 2)} ${noteText(note as NonNullable<typeof note>)}`,
	);
	expect(logs).toEqual([]);

	// Every read of the note's now takes 200 ms.
	slow.arm();
	const t0 = performance.now();
	const loaded = await load();
	const took = performance.now() - t0;

	// (a) No read is issued once the half second is spent.
	const late = slow.starts.filter((at) => at >= DEADLINE_MS + SLACK_MS);
	expect(
		late.map((at) => Math.round(at)),
		`note reads issued after the ${DEADLINE_MS} ms deadline`,
	).toEqual([]);
	expect(took).toBeLessThan(WALL_MS);
	// (b) The emergency goes, with its plain body.
	expect(loaded?.body).toBe(TODAY(id, 2));
	// (c) One line, of its kind alone.
	expect(logs).toEqual([["call_note_unbuilt", { source: "owner_alert" }]]);
}, 20_000);
