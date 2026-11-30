// P6b-1 round 2 (P6b-1c), RED. The review of 93471a0 approved with one named limit: a cut transfer
// writes a `transfer_withdrawn` row (cut_turn.ts recordWithdrawnTransfer) so the call's transfer
// guard (services/transfers.ts) stops counting it as under way. When that write fails for a reason
// that is not a database outage (a statement timeout, SQLSTATE 57014, or a read-only database
// after a failover, 25006; neither is in isDatabaseUnavailable's list), the failure is only
// logged, the guard still sees the `transferring` row, and every later transfer_to_human on the
// call answers "I'm already connecting you" with status ok and no callback offer, while nothing
// is transferring: a false promise and a lost lead (invariant 7).
//
// Pinned here:
// 1. After a cut transfer whose `transfer_withdrawn` write fails with 57014 or 25006 (every such
//    write on the call fails, so a fix may not rely on a retry of that one write), a later
//    transfer_to_human on the call never answers in progress and never says "already
//    connecting"; it transfers (one transfer action to the configured target) or ends in the
//    controlled fallback (a callback task, or speech offering a call back or to take the details).
// 2. Guards (pass today): two transfer_to_human calls in ONE model response give one transfer and
//    the second answers in progress; a transfer really handed to the carrier is still in progress
//    for another session of the same call (a duplicate start / restarted process), with no second
//    dial-out.
// 3. Nit: `decision_failed` is written only when the decision itself throws. When the call lock
//    fails the request's row says `lock_failed`; when the guard query fails it says
//    `guard_failed`. The decision is not run and the error still reaches the caller.
// Fictional data only: 555-01xx numbers.
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import type { Database } from "../../../src/db/client.js";
import { tasks } from "../../../src/db/schema.js";
import type { OutputEvent } from "../../../src/receptionist/types.js";
import type { ServiceDeps } from "../../../src/services/deps.js";
import { requestTransfer } from "../../../src/services/transfers.js";
import {
	actions,
	auditOf,
	collect,
	type Harness,
	openSession,
	said,
	tools,
} from "./support.js";

const TARGET = "+14165550188";
const CONFIG = { handoff: { transfer_target_e164: TARGET } };
const HANDOFF_LINE = "I'll connect you with someone now.";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

/** Plenty of plain model answers after the scripted tool steps, so no turn runs out of script. */
const fillers = Array.from({ length: 6 }, () => ({ events: say("Okay.") }));

function transferCall(id: string) {
	return tools({
		id,
		name: "transfer_to_human",
		args: { reason: "caller_request" },
	});
}

/** The codes transfer_to_human returned, in order (the registry's tool_executed audit rows). */
async function transferCodes(harness: Harness): Promise<unknown[]> {
	return (await auditOf(harness.db))
		.filter(
			(a) =>
				a.action === "tool_executed" &&
				(a.data as { tool_name?: unknown }).tool_name === "transfer_to_human",
		)
		.map((a) => (a.data as { code?: unknown }).code);
}

/**
 * Makes every insert of a `transfer_withdrawn` audit row on this database fail with the given
 * SQLSTATE, whatever path writes it (pool or transaction), the way Postgres reports a statement
 * timeout (57014) or a read-only database (25006). Every other row is written as usual.
 */
async function failWithdrawnWrites(
	harness: Harness,
	sqlstate: "57014" | "25006",
): Promise<void> {
	await harness.db.execute(
		sql.raw(`CREATE FUNCTION p6b1c_fail_withdrawn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF NEW.action = 'transfer_withdrawn' THEN
		RAISE EXCEPTION 'injected failure for a test' USING ERRCODE = '${sqlstate}';
	END IF;
	RETURN NEW;
END $$`),
	);
	await harness.db.execute(
		sql.raw(
			"CREATE TRIGGER p6b1c_fail_withdrawn BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION p6b1c_fail_withdrawn()",
		),
	);
}

type CutWhere = "over the handoff line" | "while its row is written";

/**
 * Runs one caller turn whose model asks for a transfer, and cuts it: either the caller talks over
 * the handoff line (the abort lands as that sentence goes out), or the abort lands at the next id
 * the session draws after that sentence (the assistant turn row's id, inside persistTurn).
 * (The same cut as tests/unit/receptionist/p6b1_cut_transfer.test.ts.)
 */
async function cutTransferTurn(
	harness: Harness,
	where: CutWhere,
): Promise<OutputEvent[]> {
	const controller = new AbortController();
	let armed = false;
	if (where === "while its row is written") {
		const ids = harness.services.ids;
		const uuid = ids.uuid.bind(ids);
		ids.uuid = () => {
			if (armed && !controller.signal.aborted) controller.abort();
			return uuid();
		};
	}
	const out: OutputEvent[] = [];
	for await (const event of harness.session.handleInput(
		{ kind: "speech", text: "can I talk to a person please" },
		controller.signal,
	)) {
		out.push(event);
		if (event.type === "say" && event.text === HANDOFF_LINE) {
			if (where === "over the handoff line") controller.abort();
			else armed = true;
		}
	}
	return out;
}

function transferActions(events: OutputEvent[]): OutputEvent[] {
	return events.filter(
		(e) => e.type === "action" && e.action.kind === "transfer",
	);
}

describe("a cut transfer whose transfer_withdrawn row cannot be written never leaves the call 'already connecting'", () => {
	const cases = [
		{ sqlstate: "57014", what: "a statement timeout" },
		{ sqlstate: "25006", what: "a read-only database" },
	] as const;
	for (const { sqlstate, what } of cases) {
		for (const where of [
			"over the handoff line",
			"while its row is written",
		] as const) {
			it(`${sqlstate} (${what}) at the transfer_withdrawn write, cut ${where}: a later transfer_to_human transfers or ends in the fallback`, async () => {
				h = await openSession({
					config: CONFIG,
					steps: [transferCall("t-first"), transferCall("t-again"), ...fillers],
				});
				await collect(h.session.greet());
				await failWithdrawnWrites(h, sqlstate);

				const cut = await cutTransferTurn(h, where);
				// Setup checks: the cut turn handed the carrier nothing, the tool did run and decided a
				// transfer, and the injected failure kept the transfer_withdrawn row out.
				expect(actions(cut), "the cut turn's actions").not.toContain(
					"transfer",
				);
				expect(await transferCodes(h)).toEqual(["transferring"]);
				expect(
					(await auditOf(h.db)).filter(
						(a) => a.action === "transfer_withdrawn",
					),
					"no transfer_withdrawn row could be written",
				).toEqual([]);

				const later = await collect(
					h.session.handleInput({
						kind: "speech",
						text: "hello? I still want to talk to someone",
					}),
				);
				const words = said(later).join(" ");
				// Nothing is pending in this session: no in-progress answer, no "already connecting".
				expect(
					(await transferCodes(h)).slice(1),
					"later transfer_to_human codes",
				).not.toContain("transfer_in_progress");
				expect(words).not.toMatch(/already connecting/i);

				const transferred = transferActions(later);
				if (transferred.length > 0) {
					expect(transferred).toEqual([
						{
							type: "action",
							action: { kind: "transfer", target_e164: TARGET },
						},
					]);
				} else {
					// The controlled fallback: a callback is queued, offered, or the details are taken.
					const callbacks = (await h.db.select().from(tasks)).filter(
						(t) => t.kind === "callback",
					);
					const offered = /call you back|take (your|a) (details|message)/i.test(
						words,
					);
					expect(
						callbacks.length > 0 || offered,
						`no transfer: a callback is offered or queued; said: ${words}`,
					).toBe(true);
				}
			});
		}
	}
});

describe("guards: a transfer that is really pending still answers in progress", () => {
	it("two transfer_to_human calls in ONE model response: one transfer action; the second answers in progress", async () => {
		h = await openSession({
			config: CONFIG,
			steps: [
				tools(
					{
						id: "t-one",
						name: "transfer_to_human",
						args: { reason: "caller_request" },
					},
					{
						id: "t-two",
						name: "transfer_to_human",
						args: { reason: "caller_request" },
					},
				),
				...fillers,
			],
		});
		await collect(h.session.greet());
		const events = await collect(
			h.session.handleInput({ kind: "speech", text: "a person please" }),
		);
		expect(transferActions(events)).toEqual([
			{ type: "action", action: { kind: "transfer", target_e164: TARGET } },
		]);
		expect(await transferCodes(h)).toEqual([
			"transferring",
			"transfer_in_progress",
		]);
	});

	it("a transfer handed to the carrier is still in progress for another session of the same call: no second dial-out", async () => {
		h = await openSession({
			config: CONFIG,
			steps: [transferCall("t-first"), transferCall("t-other"), ...fillers],
		});
		await collect(h.session.greet());
		const first = await collect(
			h.session.handleInput({ kind: "speech", text: "a person please" }),
		);
		// Setup: the carrier got the transfer; its result has not come back.
		expect(transferActions(first)).toEqual([
			{ type: "action", action: { kind: "transfer", target_e164: TARGET } },
		]);

		// A duplicate start of the same call (a restarted process): same provider call id.
		const other = h.another();
		await collect(other.greet());
		expect(other.callId).toBe(h.session.callId);
		const again = await collect(
			other.handleInput({ kind: "speech", text: "is anyone there?" }),
		);
		expect(transferActions(again), "no second dial-out").toEqual([]);
		expect(await transferCodes(h)).toEqual([
			"transferring",
			"transfer_in_progress",
		]);
	});
});

/** An error the way the driver reports a SQLSTATE (drizzle wraps it; the code is on the cause). */
function sqlError(code: string, message: string): Error {
	return new Error(`Failed query: ${message}`, {
		cause: Object.assign(new Error(message), { code }),
	});
}

/**
 * Service deps whose database fails every `method` call (on the pool and inside any transaction)
 * with `error`, while every other query runs as usual.
 */
function depsFailing(
	harness: Harness,
	method: "execute" | "select",
	error: () => Error,
): ServiceDeps {
	const wrap = <T extends object>(target: T, inner: boolean): T =>
		new Proxy(target, {
			get(t, property) {
				if (property === method)
					return () => {
						throw error();
					};
				const value = Reflect.get(t, property);
				if (property === "transaction" && !inner && typeof value === "function")
					return (
						work: (tx: unknown) => Promise<unknown>,
						...rest: unknown[]
					) =>
						(value as (...args: unknown[]) => Promise<unknown>).call(
							t,
							(tx: object) => work(wrap(tx, true)),
							...rest,
						);
				return typeof value === "function" ? value.bind(t) : value;
			},
		});
	return { ...harness.services, db: wrap(harness.db, false) as Database };
}

async function requestRows(harness: Harness): Promise<unknown[]> {
	return (await auditOf(harness.db))
		.filter((a) => a.action === "transfer_requested")
		.map((a) => (a.data as { outcome?: unknown }).outcome);
}

describe("nit: decision_failed only when the decision itself throws", () => {
	const INPUT = { reason: "caller_request", target_configured: true };

	it("the call lock fails (55P03): the request's row says lock_failed, not decision_failed; nothing is decided; the error is reported", async () => {
		h = await openSession({ config: CONFIG });
		await collect(h.session.greet());
		const decide = vi.fn(async () => ({ code: "transferring" }));
		const deps = depsFailing(h, "execute", () =>
			sqlError("55P03", "could not obtain lock on row in relation calls"),
		);
		await expect(
			requestTransfer(deps, { call_id: h.session.callId, ...INPUT }, decide),
		).rejects.toThrow();
		expect(decide).not.toHaveBeenCalled();
		expect(await requestRows(h)).toEqual(["lock_failed"]);
	});

	it("the guard query fails (57014): the request's row says guard_failed, not decision_failed; nothing is decided; the error is reported", async () => {
		h = await openSession({ config: CONFIG });
		await collect(h.session.greet());
		const decide = vi.fn(async () => ({ code: "transferring" }));
		const deps = depsFailing(h, "select", () =>
			sqlError("57014", "canceling statement due to statement timeout"),
		);
		await expect(
			requestTransfer(deps, { call_id: h.session.callId, ...INPUT }, decide),
		).rejects.toThrow();
		expect(decide).not.toHaveBeenCalled();
		expect(await requestRows(h)).toEqual(["guard_failed"]);
	});

	it("guard: the decision throws: the request's row says decision_failed and the error is reported", async () => {
		h = await openSession({ config: CONFIG });
		await collect(h.session.greet());
		const decide = vi.fn(async (): Promise<{ code: string }> => {
			throw new Error("decision broke");
		});
		await expect(
			requestTransfer(
				h.services,
				{ call_id: h.session.callId, ...INPUT },
				decide,
			),
		).rejects.toThrow("decision broke");
		expect(await requestRows(h)).toEqual(["decision_failed"]);
	});
});
