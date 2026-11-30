// P5a-2: the owner tool `unknown_report` over weeklyUnknownReport (src/services/owner_day/unknown_report.ts).
// Pinned: read-only (no yes, repeatable), days 1..90 default 7 checked by the schema, the rows
// unchanged plus the window from the deps clock and a plain summary built in code, labels and
// counts only, held by the business-facts specialist beside list_unanswered, and absent from the
// receptionist's registry. Result shape: data = { rows, window: { from, to }, summary }.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	tasks,
	unansweredHits,
	unansweredQuestions,
} from "../../../src/db/schema.js";
import { READY_MADE } from "../../../src/owner/ready_made.js";
import { weeklyUnknownReport } from "../../../src/services/owner_day/unknown_report.js";
import { VISIT_REQUEST_TITLE } from "../../../src/services/unproven_visit.js";
import {
	createOwnerRegistry,
	ORCHESTRATOR_TOOL_NAMES,
} from "../../../src/tools/owner/index.js";
import { createPublicToolRegistry } from "../../../src/tools/public/index.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { type Bench, toolBench } from "./tool_bench.js";

const NAME = "unknown_report";
const DAY = 86_400_000;
let deps: TestDeps;
let bench: Bench;
beforeEach(async () => {
	deps = await createTestDeps({
		topics: {
			services: { answer: "Decks and fences." },
			service_area: { answer: "Toronto only." },
		},
	});
	deps.clock.advance(3 * DAY);
	bench = await toolBench(deps);
});
afterEach(async () => {
	await deps.close();
});

const ago = (ms: number) => new Date(deps.clock.now().getTime() - ms);
const qid = (n: number) =>
	`a1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
let hitNo = 0;

async function question(
	n: number,
	label: string,
	hitsAt: readonly Date[],
): Promise<void> {
	await deps.db.insert(unansweredQuestions).values({
		id: qid(n),
		kind: "fact",
		dedupeKey: `${label}-${n}`,
		label,
		state: "open",
		firstAt: hitsAt[hitsAt.length - 1] ?? ago(DAY),
		lastAt: hitsAt[0] ?? ago(DAY),
	});
	for (const at of hitsAt)
		await deps.db.insert(unansweredHits).values({
			sourceKind: "tool",
			sourceId: `b2000000-0000-4000-8000-${String(++hitNo).padStart(12, "0")}`,
			questionId: qid(n),
			callId: null,
			at,
		});
}

async function seed(): Promise<void> {
	await question(1, "financing", [ago(DAY), ago(2 * DAY), ago(20 * DAY)]);
	await question(2, "warranty", [ago(3 * DAY)]);
	await deps.db.insert(tasks).values({
		id: "c3000000-0000-4000-8000-000000000001",
		kind: "appointment_change_notice",
		title: VISIT_REQUEST_TITLE.cancel_appointment,
		body: "Marigold Fictional at 416 555 0147 wants Tuesday cancelled, call 7d1e5a3c-0000-4000-8000-00000000beef",
		createdAt: ago(DAY),
		updatedAt: ago(DAY),
	});
}

const data = (r: { data?: unknown }) => r.data as Record<string, unknown>;

/**
 * The rows as the tool sends them: every field unchanged except last_at, an ISO string (ruling
 * P5a2-R2), and the label of a product, service or area row, which is what a caller asked for:
 * it is null in the row and sent fenced as untrusted beside the data, as list_unanswered does
 * (ruling P5a2-R3). A fact's label is a topic id and a passed-to-team label is a code title.
 */
const CALLER_WORDED = new Set(["product", "service", "area"]);
const asSent = (
	rows: readonly { kind: string; label: string; last_at: Date }[],
) =>
	rows.map((row) => ({
		...row,
		label: CALLER_WORDED.has(row.kind) ? null : row.label,
		last_at: row.last_at.toISOString(),
	}));

describe("what the tool declares", () => {
	test("it is registered, reads only, needs no yes and is repeatable", () => {
		const registry = createOwnerRegistry();
		expect(registry.names()).toContain(NAME);
		expect(registry.prepare([NAME], NAME, {})).toMatchObject({
			ok: true,
			call: { name: NAME, gate: "run", repeatable: true },
		});
	});

	test("days defaults to 7 and takes whole numbers 1 to 90", () => {
		const registry = createOwnerRegistry();
		for (const days of [1, 7, 90])
			expect(registry.prepare([NAME], NAME, { days })).toMatchObject({
				ok: true,
			});
		const none = registry.prepare([NAME], NAME, {});
		const seven = registry.prepare([NAME], NAME, { days: 7 });
		if (!none.ok || !seven.ok) throw new Error("not prepared");
		expect(none.call.payload_text).toBe(seven.call.payload_text);
	});

	test.each([0, -7, 1.5, 91, "7", null, Number.NaN])(
		"days %s is refused by the schema",
		(days) => {
			expect(
				createOwnerRegistry().prepare([NAME], NAME, { days }),
			).toMatchObject({ ok: false, result: { code: "invalid_arguments" } });
		},
	);

	test("an unknown argument is refused", () => {
		expect(
			createOwnerRegistry().prepare([NAME], NAME, { days: 7, extra: 1 }),
		).toMatchObject({ ok: false, result: { code: "invalid_arguments" } });
	});

	test("a refused call reads nothing: the bench gets the refusal, not a report", async () => {
		await seed();
		const result = await bench.run(NAME, { days: 0 });
		expect(result).toMatchObject({ code: "invalid_arguments" });
		// Ruling P5a2-R1: a schema refusal carries data.issues; what must be absent is the report.
		expect(
			(result.data as { rows?: unknown } | undefined)?.rows,
		).toBeUndefined();
	});
});

describe("what it returns", () => {
	test("the report's rows unchanged, in order, plus the window from the clock", async () => {
		await seed();
		const result = await bench.run(NAME, {});
		expect(result.status).toBe("ok");
		const now = deps.clock.now();
		const expected = await weeklyUnknownReport(deps, { now, days: 7 });
		expect(expected.length).toBe(3);
		// Ruling P5a2-R2: last_at goes to the model as an ISO string (a Date would be scrubbed to {}).
		expect(data(result).rows).toEqual(asSent(expected));
		expect(data(result).window).toEqual({
			from: new Date(now.getTime() - 7 * DAY).toISOString(),
			to: now.toISOString(),
		});
	});

	test("days widens the window and the rows with it", async () => {
		await seed();
		const result = await bench.run(NAME, { days: 30 });
		const now = deps.clock.now();
		expect(data(result).rows).toEqual(
			asSent(await weeklyUnknownReport(deps, { now, days: 30 })),
		);
		expect(data(result).window).toEqual({
			from: new Date(now.getTime() - 30 * DAY).toISOString(),
			to: now.toISOString(),
		});
		const rows = data(result).rows as { label: string; hits: number }[];
		expect(rows.find((r) => r.label === "financing")?.hits).toBe(3);
	});

	test("the window follows the deps clock", async () => {
		await seed();
		deps.clock.advance(30 * DAY);
		const result = await bench.run(NAME, {});
		expect(data(result).rows).toEqual([]);
		expect(data(result).window).toEqual({
			from: new Date(deps.clock.now().getTime() - 7 * DAY).toISOString(),
			to: deps.clock.now().toISOString(),
		});
	});

	test("a plain one-line summary from the rows: the count and the top label", async () => {
		await seed();
		const summary = data(await bench.run(NAME, {})).summary;
		expect(typeof summary).toBe("string");
		const line = summary as string;
		expect(line).not.toMatch(/\n/);
		expect(line.length).toBeLessThanOrEqual(300);
		expect(line).toMatch(/\b3\b/);
		expect(line).toContain("financing");
	});

	test("an empty week still gives a plain summary line", async () => {
		const result = await bench.run(NAME, {});
		expect(data(result).rows).toEqual([]);
		expect(typeof data(result).summary).toBe("string");
		expect(data(result).summary).not.toBe("");
	});

	test("it writes nothing", async () => {
		await seed();
		const snapshot = async () =>
			JSON.stringify([
				await deps.db.select().from(unansweredQuestions),
				await deps.db.select().from(unansweredHits),
				await deps.db.select().from(tasks),
			]);
		const before = await snapshot();
		expect((await bench.run(NAME, {})).status).toBe("ok");
		expect(await snapshot()).toBe(before);
	});
});

describe("counts and code text only", () => {
	test("no caller words, phone number, task body or call id anywhere in the result", async () => {
		await seed();
		const result = await bench.run(NAME, {});
		expect(result.status).toBe("ok");
		expect((data(result).rows as unknown[]).length).toBe(3);
		const text = JSON.stringify(result);
		expect(text).not.toMatch(/Marigold|555|0147|Tuesday|beef|7d1e5a3c/i);
		expect(text).not.toMatch(/example_call_id|call_id|body/);
	});
});

describe("who can reach it", () => {
	test("the business-facts specialist holds it beside list_unanswered; the orchestrator holds neither", () => {
		const one = READY_MADE.find((s) => s.name === "business-facts");
		expect(one?.tools).toContain("list_unanswered");
		expect(one?.tools).toContain(NAME);
		expect(one?.tools.length).toBeLessThanOrEqual(19);
		expect(ORCHESTRATOR_TOOL_NAMES).not.toContain(NAME);
		expect(ORCHESTRATOR_TOOL_NAMES).not.toContain("list_unanswered");
	});

	test("the receptionist's registry has no such tool", () => {
		expect(createOwnerRegistry().names()).toContain(NAME);
		expect(createPublicToolRegistry().names()).not.toContain(NAME);
	});
});
