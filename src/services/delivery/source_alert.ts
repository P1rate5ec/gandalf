import { and, asc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { calls, carrierDeliveries, ownerAlerts } from "../../db/schema.js";
import { noteText } from "../../domain/call_note/note.js";
import { nextAlertStep } from "../../domain/delivery/alert_steps.js";
import { type DeliveryFacts, judge } from "../../domain/delivery/judge.js";
import { buildCallNote } from "../call_note.js";
import { inTransaction, type ServiceDeps, type Tx } from "../deps.js";
import {
	type Candidate,
	type DeliverySettings,
	floorOf,
	type Loaded,
} from "./settings.js";
import { CALL_NOTE_PROVIDERS } from "./source_call_note.js";
import { MAX_CANDIDATES } from "./source_outbound.js";
import type { DeliveryPorts } from "./worker.js";

/*
 * An emergency nobody has acknowledged: the first person is told, then told again, then the
 * second, until somebody acknowledges it (`pnpm alerts --ack`). Day and night, and beside the
 * customers' daily cap; never past the switch or the allow-list. The first text, and every text
 * to the second person, holds no word of the call and no number; a reminder to the first person by
 * text message carries the call's note (D4, F-01), when there is one.
 */

const KEY = /^alert:([0-9a-f-]{36}):([12]):(\d{1,2})$/;

export const alertKey = (id: string, person: number, time: number): string =>
	`alert:${id}:${person}:${time}`;

export async function alertCandidates(
	deps: ServiceDeps,
	settings: DeliverySettings,
	now: Date,
): Promise<Candidate[]> {
	const floor = floorOf(settings, now);
	if (floor === undefined) return [];
	const alerts = await deps.db
		.select({ id: ownerAlerts.id })
		.from(ownerAlerts)
		.where(
			and(
				isNull(ownerAlerts.acknowledgedAt),
				inArray(ownerAlerts.status, ["queued", "sent", "failed"]),
				gte(ownerAlerts.createdAt, floor),
			),
		)
		.orderBy(asc(ownerAlerts.createdAt), asc(ownerAlerts.id))
		.limit(MAX_CANDIDATES);
	const out: Candidate[] = [];
	const push = (id: string, person: number, time: number) =>
		out.push({
			source: "owner_alert",
			source_id: id,
			key: alertKey(id, person, time),
			recipient_kind: "owner",
		});
	for (const alert of alerts) {
		const rows = await deps.db
			.select()
			.from(carrierDeliveries)
			.where(
				and(
					eq(carrierDeliveries.source, "owner_alert"),
					eq(carrierDeliveries.sourceId, alert.id),
				),
			);
		const sent = rows.flatMap((row) => {
			const step = KEY.exec(row.idempotencyKey);
			return step === null
				? []
				: [
						{
							person: Number(step[2]),
							time: Number(step[3]),
							at: row.createdAt.getTime(),
							dead: ["failed", "blocked", "undelivered"].includes(row.state),
							waiting: row.state === "retry",
						},
					];
		});
		for (const one of sent)
			if (one.waiting) push(alert.id, one.person, one.time);
		const next = nextAlertStep({
			now: now.getTime(),
			has_second: settings.alert.second !== undefined,
			chase_ms: settings.alert.chase_ms,
			max_per_person: settings.alert.max_per_person,
			sent,
		});
		if (next !== undefined) push(alert.id, next.person, next.time);
	}
	return out;
}

/**
 * The longest the reminder's note may hold its emergency up, in milliseconds, in all: one deadline
 * from the start of the note, not one for each read (security review S-2, ruling D-121).
 */
const NOTE_DEADLINE_MS = 500;
/**
 * Less time left than this and the note is given up before its next read (D-124 C-4): the
 * savepoint's rollback runs under the last read's timeout, and never under one of a millisecond.
 */
const NOTE_FLOOR_MS = 20;

/**
 * The same transaction, every query of which first waits on `before`. Drizzle prepares every query
 * through the session and runs it by the prepared query's `execute`, `all` or `values`, so every
 * read of the note is held to it, those of helpers it calls and any added later too. Without a
 * session to hold, it throws, and nothing is read.
 */
function eachQueryAfter(tx: Tx, before: () => Promise<void>): Tx {
	const session: unknown = Reflect.get(tx, "session");
	if (
		typeof session !== "object" ||
		session === null ||
		typeof Reflect.get(session, "prepareQuery") !== "function"
	)
		throw new Error("no session to hold");
	const held = (prepared: object): object =>
		new Proxy(prepared, {
			get(target, key, receiver) {
				const value: unknown = Reflect.get(target, key, receiver);
				if (
					typeof value !== "function" ||
					(key !== "execute" && key !== "all" && key !== "values")
				)
					return value;
				return async (...args: unknown[]) => {
					await before();
					return Reflect.apply(value, receiver, args);
				};
			},
		});
	const holding = new Proxy(session, {
		get(target, key, receiver) {
			const value: unknown = Reflect.get(target, key, receiver);
			if (key !== "prepareQuery" || typeof value !== "function") return value;
			return (...args: unknown[]) => held(Reflect.apply(value, receiver, args));
		},
	});
	return Object.create(tx, { session: { value: holding } }) as Tx;
}

export async function loadAlert(
	deps: ServiceDeps,
	settings: DeliverySettings,
	candidate: Candidate,
	log?: DeliveryPorts["log"],
): Promise<Loaded | undefined> {
	const step = KEY.exec(candidate.key);
	const [row] = await deps.db
		.select({
			alert: ownerAlerts,
			simulated: calls.isSimulated,
			seeded: calls.isSeeded,
		})
		.from(ownerAlerts)
		.innerJoin(calls, eq(calls.id, ownerAlerts.callId))
		.where(eq(ownerAlerts.id, candidate.source_id));
	if (row === undefined || step === null) return undefined;
	const { alert } = row;
	const { channel, first, second } = settings.alert;
	const address = step[2] === "2" ? second : first;
	const first_time = step[3] === "1";
	const again = first_time ? "" : ` (reminder ${step[3]})`;
	const body = `Emergency call${again}: a caller reported something urgent and nobody has acknowledged it yet. Open the urgent task now. Alert ${alert.id.slice(0, 8)}.`;
	const facts: DeliveryFacts = {
		switch_on: settings.owner_alerts,
		channel_configured: settings.channels.has(channel),
		address: address ?? null,
		allow_list: settings.allow_list,
		simulated: row.simulated || row.seeded,
		wanted: alert.acknowledgedAt === null ? true : { block: "acknowledged" },
		opted_out: "no",
		consent: true,
		quiet: null,
		sent_today: 0,
		sent_today_to_address: 0,
		complained: false,
		daily_cap: 0,
		daily_cap_per_recipient: 0,
		// The people are the owner's own choice, by name, in the settings.
		exempt: { opt_out: true, consent: true, quiet: true, caps: true },
	};
	const carries =
		step[2] === "1" &&
		!first_time &&
		channel === "sms" &&
		judge(facts).kind === "send";
	const note = carries ? await noteOf(deps, alert.callId, log) : null;
	return {
		contact_id: null,
		channel,
		address: address ?? "",
		body: note === null ? body : `${body} ${note}`,
		facts,
	};
}

/**
 * The call's note, or null: the emergency goes whatever becomes of it. In a savepoint of its own,
 * because a query that fails aborts the transaction it is in, and that is the emergency's. Its
 * reads have half a second in all, timed from the start of this function (S-2, D-121): before
 * each read, the time left is that read's `statement_timeout`, so no one read outlasts the
 * deadline, and the time is checked in this process too, so no read is even begun once it has
 * passed. With less than 20 ms left the note is given up (D-124 C-4: the savepoint's rollback runs
 * under the last read's timeout, so that is never a millisecond or two, and 0, which would be no
 * limit at all, is never set): the savepoint is rolled back and the emergency goes with its plain
 * body (invariant 7). `SET LOCAL`
 * outlives a savepoint that is released, so the timeout the emergency had is put back before it
 * is; a savepoint rolled back undoes it itself. Only a call whose note is itself texted has one
 * here (S-6); its provider is read in the savepoint too, so the emergency does not wait on it. A
 * note that cannot be built, or runs out of time, is said in one log line of its kind alone (S-7):
 * no word of the note and no error text, which could quote what was stored.
 */
async function noteOf(
	deps: ServiceDeps,
	call_id: string,
	log: DeliveryPorts["log"],
): Promise<string | null> {
	const started = performance.now();
	try {
		const note = await inTransaction(deps, async (tx, own) => {
			const before = (
				await tx.execute<{ timeout: string }>(
					sql`select current_setting('statement_timeout') as timeout`,
				)
			).rows[0]?.timeout;
			// Thrown, the savepoint is rolled back and takes the timeout with it.
			if (before === undefined) throw new Error("no statement_timeout");
			const timed: ServiceDeps = {
				...own,
				db: eachQueryAfter(tx, async () => {
					const left = Math.floor(
						NOTE_DEADLINE_MS - (performance.now() - started),
					);
					if (left < NOTE_FLOOR_MS) throw new Error("the note is out of time");
					await tx.execute(sql.raw(`set local statement_timeout = ${left}`));
				}),
			};
			const [call] = await timed.db
				.select({ provider: calls.provider })
				.from(calls)
				.where(eq(calls.id, call_id));
			const texted = CALL_NOTE_PROVIDERS.some(
				(provider) => provider === call?.provider,
			);
			const built = texted ? await buildCallNote(timed, call_id) : undefined;
			await tx.execute(
				sql`select set_config('statement_timeout', ${before}, true)`,
			);
			return built;
		});
		return note === undefined ? null : noteText(note);
	} catch {
		log?.("call_note_unbuilt", { source: "owner_alert" });
		return null;
	}
}
