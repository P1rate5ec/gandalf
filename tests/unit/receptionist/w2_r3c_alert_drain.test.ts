// D-030 round 3 (re-review of round 2: CR2-1, CR2-2, CR2-3, CR2-4, item 4 and the rulings), on
// the embedded database.
//
// CAP-12 (CR2-1): the owner alert arms nothing that ends its own session and sets no limit of
// its own; the database client's limits bound it.
// CAP-13 (item 4, CR2-3): end() resolves on the call's own finish alone; alerts in flight are
// tracked for the process (the seam in w2_r3c_owner_alerts_support.ts) and drained, with a
// bound, at close; an /end that comes before the cap decision still gets its alert, once.
// CAP-14: labelled pins for the two limits the re-review accepted (CR2-2, CR2-4).
//
// Every wait is for a condition or an explicit gate; the bound on close() is an injected wait.
// The per-test timeouts below only turn a call that waits forever into a failure sooner.
import { afterEach, describe, expect, test } from "vitest";
import { ScriptedLlmClient } from "../../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import { calls, tasks } from "../../../src/db/schema.js";
import { createCallSession } from "../../../src/receptionist/call_session.js";
import { SPEND_CAP_ALERT_TITLES } from "../../../src/services/spend_cap_alerts.js";
import { createPublicToolRegistry } from "../../../src/tools/public/index.js";
import type { Statement } from "../../support/hooked_db.js";
import { nextMacrotask, until } from "../../support/until.js";
import { collect, loadLexicon, MemorySpool, said } from "./support.js";
import {
	type CapHarness,
	DAY_MS,
	openCapHarness,
	pathOf,
} from "./w2_r3_caps_support.js";
import {
	captureSessionLogger,
	type Gate,
	gate,
	processWatch,
	requireOwnerAlerts,
} from "./w2_r3c_owner_alerts_support.js";

let h: CapHarness | undefined;
let release: Gate | undefined;
afterEach(async () => {
	release?.open();
	release = undefined;
	if (h !== undefined) {
		h.db.beforeStatement = null;
		h.db.beforeTransaction = null;
	}
	await h?.close();
	h = undefined;
});

const LIMITS = (withheld: number, shared: number, perNumber = 20) => ({
	limits: {
		max_withheld_calls_per_day: withheld,
		max_calls_per_day: shared,
		max_calls_per_number_per_day: perNumber,
	},
});

const WITHHELD_TITLE = SPEND_CAP_ALERT_TITLES.withheld;

async function withheldAlerts(harness: CapHarness): Promise<number> {
	return (await harness.tasks()).filter((t) => t.title === WITHHELD_TITLE)
		.length;
}

/**
 * Holds the first transaction that begins after the cap count (the owner alert's) at a gate,
 * before it begins, so nothing holds the embedded database meanwhile. `reached()` says the
 * alert is waiting there.
 */
function holdTheAlert(harness: CapHarness): {
	gate: Gate;
	reached(): boolean;
} {
	const held = gate();
	let armed = false;
	let reached = false;
	harness.db.beforeStatement = (s) => {
		if (/count\(\*\) filter/i.test(s.sql)) armed = true;
	};
	harness.db.beforeTransaction = () => {
		if (!armed) return;
		armed = false;
		reached = true;
		return held.promise;
	};
	return { gate: held, reached: () => reached };
}

async function macrotasks(n: number): Promise<void> {
	for (let i = 0; i < n; i++) await nextMacrotask();
}

describe("CAP-13 (item 4) the drain seam", () => {
	test("CAP-13 the seam exists: createOwnerAlerts() gives { drain, close, in_flight }; with nothing in flight, drain and close resolve and close never calls its wait", async () => {
		const { createOwnerAlerts } = await requireOwnerAlerts();
		const waits: number[] = [];
		const alerts = createOwnerAlerts({
			close_bound_ms: 1_000,
			wait: (ms) => {
				waits.push(ms);
				return new Promise<void>(() => {});
			},
		});
		expect(typeof alerts.drain).toBe("function");
		expect(typeof alerts.close).toBe("function");
		expect(alerts.in_flight).toBe(0);
		await alerts.drain();
		await alerts.close();
		expect(waits).toEqual([]);
	});
});

describe("CAP-13 (item 4) end() resolves on the call's own finish alone", () => {
	// No timeout of its own: the configured one applies. Where end() still awaits the alert, this
	// test fails by that timeout (the gate never opens); the drain and close tests below fail
	// on their own assertions.
	test("CAP-13 with the alert held before its transaction, end() of the capped call resolves while the alert is still in flight; the drain then sees it written", async () => {
		await requireOwnerAlerts();
		h = await openCapHarness({ config: LIMITS(1, 50) });
		expect(await h.greetAndHangUp(null)).toBe("model");
		const held = holdTheAlert(h);
		release = held.gate;
		const { session, path } = await h.greet(null);
		expect(path).toBe("capped");
		await until(held.reached);
		await session.end("caller_hangup");
		// end() is done, and the alert has not even begun its transaction.
		expect(held.gate.opened).toBe(false);
		expect(h.alerts?.in_flight).toBe(1);
		held.gate.open();
		await h.drainAlerts();
		expect(h.alerts?.in_flight).toBe(0);
		expect(await withheldAlerts(h)).toBe(1);
	});

	test("CAP-13 (CR2-3) an /end that arrives before the cap decision: the alert is still written, exactly once, observable after the drain", async () => {
		await requireOwnerAlerts();
		h = await openCapHarness({ config: LIMITS(1, 50) });
		expect(await h.greetAndHangUp(null)).toBe("model");
		const harness = h;
		const session = harness.call(null);
		let ending: Promise<unknown> | undefined;
		harness.db.beforeStatement = (s) => {
			if (ending !== undefined || !/count\(\*\) filter/i.test(s.sql)) return;
			// The transport's /end comes now, while the greeting is still before the decision.
			ending = session.end("caller_hangup");
		};
		const lines = said(await collect(session.greet()));
		harness.db.beforeStatement = null;
		expect(ending).toBeDefined();
		await ending;
		expect(pathOf(lines)).not.toBe("model");
		await harness.drainAlerts();
		expect(await withheldAlerts(harness)).toBe(1);
		await harness.drainAlerts();
		expect(await withheldAlerts(harness)).toBe(1);
	});
});

describe("CAP-13 (item 4) drain and close", () => {
	test("CAP-13 drain() waits for every alert in flight: it stays pending while the alert is held, and resolves once it is written", async () => {
		await requireOwnerAlerts();
		h = await openCapHarness({ config: LIMITS(1, 50) });
		expect(await h.greetAndHangUp(null)).toBe("model");
		const held = holdTheAlert(h);
		release = held.gate;
		expect(await h.greetAndHangUp(null)).toBe("capped");
		await until(held.reached);
		let drained = false;
		const draining = h.drainAlerts().then(() => {
			drained = true;
		});
		await macrotasks(20);
		expect(drained, "drain() returned before the alert settled").toBe(false);
		held.gate.open();
		await draining;
		expect(await withheldAlerts(h)).toBe(1);
	});

	test("CAP-13 close() with an alert that never settles completes within its bound (an injected wait), and the abandoned alert writes nothing afterwards; nothing reaches the process", async () => {
		const { createOwnerAlerts } = await requireOwnerAlerts();
		const bound = gate();
		const waits: number[] = [];
		const log = captureSessionLogger();
		const alerts = createOwnerAlerts({
			close_bound_ms: 7_000,
			wait: (ms) => {
				waits.push(ms);
				return bound.promise;
			},
			logger: log.logger,
		});
		h = await openCapHarness({
			config: LIMITS(1, 50),
			owner_alerts: alerts,
			logger: log.logger,
		});
		expect(await h.greetAndHangUp(null)).toBe("model");
		const held = holdTheAlert(h);
		release = held.gate;
		expect(await h.greetAndHangUp(null)).toBe("capped");
		await until(held.reached);
		const watch = processWatch();
		try {
			let closed = false;
			const closing = alerts.close().then(() => {
				closed = true;
			});
			await macrotasks(20);
			expect(closed, "close() did not wait for the alert in flight").toBe(
				false,
			);
			expect(waits).toEqual([7_000]);
			// The bound runs out: close() completes although the alert never settled.
			bound.open();
			await closing;
			expect(held.gate.opened).toBe(false);
			// Now let the abandoned alert go on: it must issue no write.
			const after: Statement[] = [];
			h.db.beforeStatement = (s) => {
				after.push(s);
			};
			held.gate.open();
			await macrotasks(5);
			// The embedded database runs one thing at a time: this answers only after anything
			// the alert started there has finished.
			await h.db.raw("select 1");
			await macrotasks(5);
			expect(
				after
					.map((s) => s.sql)
					.filter((q) => /insert into "(tasks|audit_events)"/i.test(q)),
			).toEqual([]);
			expect(await withheldAlerts(h)).toBe(0);
			expect(watch.uncaught).toEqual([]);
			expect(watch.unhandled).toEqual([]);
		} finally {
			watch.stop();
		}
	});
});

describe("CAP-12 (CR2-1) the alert arms nothing that ends its own session", () => {
	test("CAP-12 the alert's transaction sets no limit of its own (no statement, lock or idle-in-transaction timeout, no set_config, no SET other than its isolation level): the client's limits bound it", async () => {
		h = await openCapHarness({ config: LIMITS(1, 50) });
		expect(await h.greetAndHangUp(null)).toBe("model");
		const inTransaction: string[] = [];
		h.db.beforeStatement = (s) => {
			if (s.inTransaction) inTransaction.push(s.sql);
		};
		expect(await h.greetAndHangUp(null)).toBe("capped");
		await h.drainAlerts();
		h.db.beforeStatement = null;
		expect(await withheldAlerts(h)).toBe(1);
		// The alert did run its transaction (so the check below is not vacuous).
		expect(inTransaction.some((q) => /insert into "tasks"/i.test(q))).toBe(
			true,
		);
		expect(
			inTransaction.filter(
				(q) =>
					/set_config/i.test(q) ||
					/^\s*set\s+(?!transaction\b)/i.test(q) ||
					/(statement_timeout|lock_timeout|idle_in_transaction_session_timeout)/i.test(
						q,
					),
			),
		).toEqual([]);
	});
});

describe("CAP-14 regression pins for the limits accepted in the re-review (a change here must update the review's register)", () => {
	test("CAP-14 ACCEPTED LIMIT CR2-2, regression pin (runbook step): a clock that jumps a year ahead and comes back over-caps withheld callers until real time passes the stray row, then they are back", async () => {
		h = await openCapHarness({ config: LIMITS(1, 50) });
		const realNow = h.services.clock.now().getTime();
		h.services.clock.set(new Date(realNow + 365 * DAY_MS));
		expect(await h.greetAndHangUp(null)).toBe("model");
		h.services.clock.set(new Date(realNow + 100 * DAY_MS));
		expect(await h.greetAndHangUp(null)).toBe("capped");
		h.services.clock.set(new Date(realNow + 364 * DAY_MS));
		expect(await h.greetAndHangUp(null)).toBe("capped");
		// The window has passed the row stamped a year ahead.
		h.services.clock.set(new Date(realNow + 366 * DAY_MS + 1));
		expect(await h.greetAndHangUp(null)).toBe("model");
	});

	test("CAP-14 ACCEPTED LIMIT CR2-4, regression pin: a start repeated with the same provider call id is one call for the caps (one row; every repeat reaches the model at a limit of 1)", async () => {
		h = await openCapHarness({ config: LIMITS(1, 50) });
		const harness = h;
		const got: string[] = [];
		for (let i = 0; i < 5; i++) {
			const s = createCallSession(
				{
					services: harness.services,
					llm: new ScriptedLlmClient([]),
					registry: createPublicToolRegistry(),
					lexicon: loadLexicon(),
					spool: new MemorySpool(),
					monotonic_ms: () => 0,
					llm_timeout_ms: 2_000,
					reply_judge: new ScriptedReplyJudge([]),
					reply_judge_timeout_ms: 1_500,
				},
				{
					provider: "sim",
					provider_call_id: "same-sid",
					from_e164: null,
					to_e164: null,
					is_simulated: false,
				},
			);
			got.push(pathOf(said(await collect(s.greet()))));
			await s.end("caller_hangup");
			harness.services.clock.advance(60_000);
		}
		expect(got).toEqual(["model", "model", "model", "model", "model"]);
		expect(await harness.db.db.select().from(calls)).toHaveLength(1);
		expect(await harness.db.db.select().from(tasks)).toEqual([]);
	});
});
