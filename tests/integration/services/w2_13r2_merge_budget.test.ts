// OP-17 (review OR-7): once the turn merge's comparison budget is spent, no unredacted stored
// row is left beside a redacted copy: the stored row is masked by the cheap rule instead, and a
// countable event is logged. Adopted from the reviewer's probe or_turn_merge.test.ts (200 stored
// turns holding a mark and 100 new turns spend the 20,000 comparisons before the split half).
import { asc, eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { auditEvents, callTurns } from "../../../src/db/schema.js";
import { CARD_REDACTION_MARK } from "../../../src/domain/safety/index.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { planTurnMerge } from "../../../src/services/spool_turns.js";
import { createTestDeps, START, type TestDeps } from "./support.js";
import {
	callByProviderId,
	ListingSpool,
	storedPairs,
} from "./w2_13r_support.js";
import { cardDigitsIn, FIRST_GROUP, ONES, strings } from "./w2_13r2_support.js";

const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const HALF = () => `my card is ${FIRST_GROUP} ${ONES}`;
const HALF_REDACTED = `my card is ${CARD_REDACTION_MARK}`;
const EARLIER = (k: number) => `earlier ${k} ${CARD_REDACTION_MARK}`;
const NEW_WORDS = (k: number) => `new words ${k}`;

let deps: TestDeps | undefined;
afterEach(async () => {
	await deps?.close();
	deps = undefined;
});

describe("OP-17 (OR-7): a spent comparison budget never leaves an unredacted row beside a copy", () => {
	test("OP-17a the planner: the stored half is redacted, and its redacted form is not appended as a copy", () => {
		const half = { id: id(1), role: "caller", text: HALF() };
		const others = Array.from({ length: 200 }, (_, k) => ({
			id: id(k + 10),
			role: "caller",
			text: EARLIER(k),
		}));
		const turns = [
			...Array.from({ length: 100 }, (_, k) => ({
				role: "caller" as const,
				text: NEW_WORDS(k),
			})),
			{ role: "caller" as const, text: HALF_REDACTED },
		];
		const plan = planTurnMerge([...others, half], turns);
		expect(plan.append.map((t) => t.text)).not.toContain(HALF_REDACTED);
		expect(plan.append).toHaveLength(100);
		const step = plan.redact.find((r) => r.turn_id === half.id);
		expect(step, "the stored half is redacted").toBeDefined();
		expect(cardDigitsIn("redaction", step)).toEqual([]);
	});

	test("OP-17b through replay: one row for the half, no card digits stored, and a countable budget event (no caller data) is audited on the call exactly when the budget was spent", async () => {
		deps = await createTestDeps();
		const base: Omit<SpoolRecord, "turns"> = {
			spool_id: id(0xb17),
			recorded_at: START.toISOString(),
			call: {
				provider: "testvoice",
				provider_call_id: "pc-budget",
				from_e164: null,
				to_e164: null,
			},
			captured: {},
			reason: "database_unavailable",
		};
		const firstAttempt: SpoolRecord = {
			...base,
			turns: [
				...Array.from({ length: 200 }, (_, k) => ({
					role: "caller" as const,
					text: EARLIER(k),
				})),
				{ role: "caller", text: HALF() },
			],
		};
		// A resumed session's attempt: its own turns only, the half now redacted.
		const laterAttempt: SpoolRecord = {
			...base,
			turns: [
				...Array.from({ length: 100 }, (_, k) => ({
					role: "caller" as const,
					text: NEW_WORDS(k),
				})),
				{ role: "caller", text: HALF_REDACTED },
			],
		};
		expect(
			(await replaySpool(new ListingSpool([firstAttempt]), deps)).imported,
		).toBe(1);
		// Round 3 (ER-2): whether this record spends the budget is the planner's business (a design
		// that narrows the candidates first may never reach it); the event is required exactly when
		// the planner reports turns the budget left unchecked.
		const before = await callByProviderId(deps.db, "pc-budget");
		const storedRows = await deps.db
			.select({ id: callTurns.id, role: callTurns.role, text: callTurns.text })
			.from(callTurns)
			.where(eq(callTurns.callId, before.id))
			.orderBy(asc(callTurns.seq));
		const spent =
			((planTurnMerge(storedRows, laterAttempt.turns) as { unchecked?: number })
				.unchecked ?? 0) > 0;
		const report = await replaySpool(new ListingSpool([laterAttempt]), deps);
		expect(report.failed).toEqual([]);
		const call = await callByProviderId(deps.db, "pc-budget");
		const stored = await storedPairs(deps.db, call.id);
		expect(cardDigitsIn("call_turns", stored)).toEqual([]);
		expect(
			stored.filter((p) => p.startsWith("caller: my card is")),
			"one row for the half",
		).toHaveLength(1);
		expect(stored).toHaveLength(301);
		const audits = await deps.db
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.callId, call.id));
		const budget = audits.filter((a) => a.action.includes("budget"));
		expect(
			budget,
			spent
				? "one countable budget event"
				: "no budget event: it was not spent",
		).toHaveLength(spent ? 1 : 0);
		if (!spent) return;
		const data = budget[0]?.data;
		const numbers = Object.values(
			(data ?? {}) as Record<string, unknown>,
		).filter((v): v is number => typeof v === "number");
		expect(
			numbers.some((n) => n >= 1),
			"it carries a count",
		).toBe(true);
		for (const text of strings(data))
			expect(text).not.toMatch(/my card|new words|earlier/);
	});
});
