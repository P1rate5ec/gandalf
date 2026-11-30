// Unknown-fact mining, the weekly ranked report (part 5, P5a).
//
// WHAT EXISTS (read 2026-11-30 on k1/kernel 40b69f0):
// - src/services/owner_day/unanswered.ts: harvestUnanswered() reads tool_invocations
//   (get_business_info answered "unknown" -> kind fact, keyed by the topic; search_products with no
//   match -> kind product) and construction leads (a job outside topics.services -> service, a
//   town outside topics.service_area -> area) from the last 90 days into unanswered_questions (one
//   row per kind and key, label stripped of numbers and small words) and unanswered_hits (one hit
//   per source record, idempotent). listUnanswered() lists open questions by ALL-TIME hit count,
//   then last_at, retention markers ([deleted], [expired]) excluded. Tested in
//   tests/integration/owner/facts.test.ts.
// - src/tools/owner/fact_tools.ts: list_unanswered (harvests, then lists with suggested_path
//   "topics.<label>" for a fact), propose_fact (path, words, value_json, unanswered_id),
//   confirm_fact (the owner's exact yes writes the business file), dismiss_unanswered.
// - src/tools/public/pass_to_team.ts: passAppointmentToTeam files one task of kind
//   appointment_change_notice per call and title; the titles are code's own
//   (VISIT_REQUEST_TITLE in src/services/unproven_visit.ts), never the caller's words.
// - src/services/owner_day/briefing.ts: counts open unanswered questions, nothing ranked.
//
// WHAT IS MISSING (pinned here): a WEEKLY window (hits in the last N days, not all time); the
// passed-to-team cases in the same ranking; a one-step owner action per row; ties broken by id.
//
// Module under test (new): src/services/owner_day/unknown_report.ts,
//   weeklyUnknownReport(deps, { now: Date, days: number }): Promise<UnknownReportRow[]>
//   UnknownReportRow = exactly {
//     kind: "fact" | "product" | "service" | "area" | "passed_to_team",
//     id: string,           the unanswered question's id; for passed_to_team any stable string
//     label: string,        the harvested label (a topic id for a fact) or the task's stored title
//     hits: number,         hits (or passed-to-team tasks) inside the window
//     last_at: Date,        the latest of them inside the window
//     action: { tool: string, path?: string, unanswered_id?: string }
//   }
// Window: from now - days*24h (inclusive) to now (inclusive), whatever deps.clock says. Ranked
// by hits (desc), then last_at (desc), then id (asc). Read-only: it writes no row (the caller
// harvests first). Open questions only; retention markers out. passed_to_team counts tasks of
// kind appointment_change_notice by title, open or done. Counts and code text only: no caller
// words, no task body, no phone number, no call id. Fictional data only.
import { describe, expect, test } from "vitest";
import {
	tasks,
	unansweredHits,
	unansweredQuestions,
} from "../../../src/db/schema.js";
import {
	DELETED,
	EXPIRED,
	TASK_DELETED,
	TASK_EXPIRED,
} from "../../../src/services/retention_markers.js";
import { VISIT_REQUEST_TITLE } from "../../../src/services/unproven_visit.js";
import { createOwnerRegistry } from "../../../src/tools/owner/index.js";
import { createTestDeps, START, type TestDeps } from "../services/support.js";

/** The module under test does not exist yet: loaded per test so each test fails on its own. */
const load = () => import("../../../src/services/owner_day/unknown_report.js");

interface Row {
	kind: string;
	id: string;
	label: string;
	hits: number;
	last_at: Date;
	action: { tool: string; path?: string; unanswered_id?: string };
}

const DAY = 86_400_000;
const NOW = new Date(START.getTime() + 3 * DAY); // 2030-01-10T15:00Z
const ago = (ms: number) => new Date(NOW.getTime() - ms);

const q = (n: number) =>
	`a1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const src = (n: number) =>
	`b2000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const task = (n: number) =>
	`c3000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

let hitNo = 0;

async function withDeps(fn: (deps: TestDeps) => Promise<void>): Promise<void> {
	const deps = await createTestDeps({
		topics: {
			services: { answer: "Decks and fences." },
			service_area: { answer: "Toronto only." },
		},
	});
	try {
		await fn(deps);
	} finally {
		await deps.close();
	}
}

/** One question with hits at the given times (no call: the report never needs one). */
async function question(
	deps: TestDeps,
	n: number,
	kind: "fact" | "product" | "service" | "area",
	label: string,
	hitsAt: readonly Date[],
	state: "open" | "answered" | "dismissed" = "open",
): Promise<string> {
	const id = q(n);
	const times = hitsAt.length === 0 ? [ago(100 * DAY)] : hitsAt;
	const first = new Date(Math.min(...times.map((t) => t.getTime())));
	const last = new Date(Math.max(...times.map((t) => t.getTime())));
	await deps.db.insert(unansweredQuestions).values({
		id,
		kind,
		dedupeKey: `${label}-${n}`,
		label,
		state,
		firstAt: first,
		lastAt: last,
	});
	for (const at of hitsAt)
		await deps.db.insert(unansweredHits).values({
			sourceKind: "tool",
			sourceId: src(++hitNo),
			questionId: id,
			callId: null,
			at,
		});
	return id;
}

async function passed(
	deps: TestDeps,
	n: number,
	title: string,
	at: Date,
	over: Partial<typeof tasks.$inferInsert> = {},
): Promise<void> {
	await deps.db.insert(tasks).values({
		id: task(n),
		kind: "appointment_change_notice",
		title,
		body: "A caller asked about an appointment. Nothing was listed, moved or cancelled.",
		createdAt: at,
		updatedAt: at,
		...over,
	});
}

const CANCEL = VISIT_REQUEST_TITLE.cancel_appointment;
const MOVE = VISIT_REQUEST_TITLE.reschedule_appointment;

const brief = (rows: Row[]) => rows.map((r) => [r.kind, r.label, r.hits]);

describe("the weekly window", () => {
	test("counts only hits in the last 7 days, ranked by those counts, not all-time counts", async () => {
		await withDeps(async (deps) => {
			const { weeklyUnknownReport } = await load();
			// financing: 5 hits all-time but only 1 this week; warranty: 2 this week.
			await question(deps, 1, "fact", "financing", [
				ago(1 * DAY),
				ago(10 * DAY),
				ago(20 * DAY),
				ago(30 * DAY),
				ago(40 * DAY),
			]);
			await question(deps, 2, "fact", "warranty", [ago(2 * DAY), ago(3 * DAY)]);
			const rows: Row[] = await weeklyUnknownReport(deps, {
				now: NOW,
				days: 7,
			});
			expect(brief(rows)).toEqual([
				["fact", "warranty", 2],
				["fact", "financing", 1],
			]);
		});
	});

	test("the window's edges: exactly 7 days before now is in; 1 ms earlier, or after now, is out", async () => {
		await withDeps(async (deps) => {
			const { weeklyUnknownReport } = await load();
			await question(deps, 1, "fact", "financing", [
				ago(7 * DAY),
				ago(7 * DAY + 1),
				new Date(NOW.getTime() + 1),
				NOW,
			]);
			const rows: Row[] = await weeklyUnknownReport(deps, {
				now: NOW,
				days: 7,
			});
			expect(brief(rows)).toEqual([["fact", "financing", 2]]);
			expect(rows[0]?.last_at).toEqual(NOW);
		});
	});

	test("a question with no hit this week is not listed", async () => {
		await withDeps(async (deps) => {
			const { weeklyUnknownReport } = await load();
			await question(deps, 1, "fact", "financing", [ago(8 * DAY)]);
			expect(await weeklyUnknownReport(deps, { now: NOW, days: 7 })).toEqual(
				[],
			);
		});
	});

	test("last_at is the latest hit inside the window, not the question's last_at overall", async () => {
		await withDeps(async (deps) => {
			const { weeklyUnknownReport } = await load();
			await question(deps, 1, "fact", "financing", [
				ago(3 * DAY),
				new Date(NOW.getTime() + DAY),
			]);
			const rows: Row[] = await weeklyUnknownReport(deps, {
				now: NOW,
				days: 7,
			});
			expect(rows[0]?.last_at).toEqual(ago(3 * DAY));
		});
	});

	test("the window follows the given now, not the clock", async () => {
		await withDeps(async (deps) => {
			const { weeklyUnknownReport } = await load();
			const later = new Date(NOW.getTime() + 30 * DAY);
			await question(deps, 1, "fact", "financing", [
				new Date(later.getTime() - DAY),
			]);
			expect(
				brief(await weeklyUnknownReport(deps, { now: later, days: 7 })),
			).toEqual([["fact", "financing", 1]]);
			expect(await weeklyUnknownReport(deps, { now: NOW, days: 7 })).toEqual(
				[],
			);
		});
	});

	test("days other than a whole number from 1 to 90 is refused", async () => {
		await withDeps(async (deps) => {
			const { weeklyUnknownReport } = await load();
			for (const days of [0, -7, 1.5, 91, Number.NaN])
				await expect(
					weeklyUnknownReport(deps, { now: NOW, days }),
				).rejects.toThrow();
			await expect(
				weeklyUnknownReport(deps, { now: new Date("nope"), days: 7 }),
			).rejects.toThrow();
		});
	});
});

describe("ranking and ties", () => {
	test("hits first, then the most recent, then id", async () => {
		await withDeps(async (deps) => {
			const { weeklyUnknownReport } = await load();
			// Two with 2 hits: the more recent first. Two with 1 hit at the same time: lower id first.
			await question(deps, 4, "fact", "parking", [ago(DAY), ago(2 * DAY)]);
			await question(deps, 3, "fact", "financing", [
				ago(DAY / 2),
				ago(5 * DAY),
			]);
			await question(deps, 9, "product", "hot tub covers", [ago(3 * DAY)]);
			await question(deps, 7, "area", "sudbury", [ago(3 * DAY)]);
			await question(deps, 1, "fact", "warranty", [ago(1), ago(2), ago(3)]);
			const rows: Row[] = await weeklyUnknownReport(deps, {
				now: NOW,
				days: 7,
			});
			expect(rows.map((r) => r.label)).toEqual([
				"warranty",
				"financing",
				"parking",
				"sudbury",
				"hot tub covers",
			]);
			expect(rows.map((r) => r.id).slice(3)).toEqual([q(7), q(9)]);
		});
	});

	test("the same data gives the same report twice", async () => {
		await withDeps(async (deps) => {
			const { weeklyUnknownReport } = await load();
			await question(deps, 1, "fact", "financing", [ago(DAY)]);
			await question(deps, 2, "service", "plumbing", [ago(DAY)]);
			await passed(deps, 1, CANCEL, ago(DAY));
			const first = await weeklyUnknownReport(deps, { now: NOW, days: 7 });
			const second = await weeklyUnknownReport(deps, { now: NOW, days: 7 });
			expect(second).toEqual(first);
			expect(first).toHaveLength(3);
		});
	});
});

describe("what the receptionist passed to the team", () => {
	test("appointment_change_notice tasks this week are counted by title, open or done, and ranked with the rest", async () => {
		await withDeps(async (deps) => {
			const { weeklyUnknownReport } = await load();
			await passed(deps, 1, CANCEL, ago(DAY));
			await passed(deps, 2, CANCEL, ago(2 * DAY), { status: "done" });
			await passed(deps, 3, CANCEL, ago(3 * DAY));
			await passed(deps, 4, MOVE, ago(4 * DAY));
			await passed(deps, 5, MOVE, ago(9 * DAY));
			await question(deps, 1, "fact", "financing", [ago(DAY), ago(2 * DAY)]);
			const rows: Row[] = await weeklyUnknownReport(deps, {
				now: NOW,
				days: 7,
			});
			expect(brief(rows)).toEqual([
				["passed_to_team", CANCEL, 3],
				["fact", "financing", 2],
				["passed_to_team", MOVE, 1],
			]);
			expect(rows[0]?.last_at).toEqual(ago(DAY));
		});
	});

	test("other task kinds are not passed-to-team cases", async () => {
		await withDeps(async (deps) => {
			const { weeklyUnknownReport } = await load();
			await passed(deps, 1, "Call back about a deck", ago(DAY), {
				kind: "callback",
			});
			await passed(deps, 2, "Urgent: gas smell", ago(DAY), { kind: "urgent" });
			expect(await weeklyUnknownReport(deps, { now: NOW, days: 7 })).toEqual(
				[],
			);
		});
	});
});

describe("retention and state", () => {
	test("questions erased by retention and tasks whose details were removed are left out", async () => {
		await withDeps(async (deps) => {
			const { weeklyUnknownReport } = await load();
			await question(deps, 1, "product", DELETED, [ago(DAY), ago(2 * DAY)]);
			await question(deps, 2, "area", EXPIRED, [ago(DAY)]);
			await passed(deps, 1, TASK_DELETED, ago(DAY));
			await passed(deps, 2, TASK_EXPIRED, ago(DAY));
			await question(deps, 3, "fact", "financing", [ago(DAY)]);
			const rows: Row[] = await weeklyUnknownReport(deps, {
				now: NOW,
				days: 7,
			});
			expect(brief(rows)).toEqual([["fact", "financing", 1]]);
		});
	});

	test("answered and dismissed questions are left out", async () => {
		await withDeps(async (deps) => {
			const { weeklyUnknownReport } = await load();
			await question(deps, 1, "fact", "financing", [ago(DAY)], "answered");
			await question(deps, 2, "fact", "parking", [ago(DAY)], "dismissed");
			await question(deps, 3, "fact", "warranty", [ago(DAY)]);
			const rows: Row[] = await weeklyUnknownReport(deps, {
				now: NOW,
				days: 7,
			});
			expect(rows.map((r) => r.label)).toEqual(["warranty"]);
		});
	});

	test("the report writes nothing", async () => {
		await withDeps(async (deps) => {
			const { weeklyUnknownReport } = await load();
			await question(deps, 1, "fact", "financing", [ago(DAY)]);
			await passed(deps, 1, CANCEL, ago(DAY));
			const snapshot = async () =>
				JSON.stringify([
					await deps.db.select().from(unansweredQuestions),
					await deps.db.select().from(unansweredHits),
					await deps.db.select().from(tasks),
				]);
			const before = await snapshot();
			await weeklyUnknownReport(deps, { now: NOW, days: 7 });
			expect(await snapshot()).toBe(before);
		});
	});
});

describe("one step for the owner", () => {
	test.each([
		["fact", "financing", "topics.financing"],
		["service", "plumbing", "topics.services"],
		["area", "sudbury", "topics.service_area"],
	] as const)(
		"a %s miss proposes the fact: propose_fact on %s's path, naming the question",
		async (kind, label, path) => {
			await withDeps(async (deps) => {
				const { weeklyUnknownReport } = await load();
				const id = await question(deps, 1, kind, label, [ago(DAY)]);
				const [row]: Row[] = await weeklyUnknownReport(deps, {
					now: NOW,
					days: 7,
				});
				expect(row?.action).toEqual({
					tool: "propose_fact",
					path,
					unanswered_id: id,
				});
				// The owner's one step is a valid propose_fact call: only the words are theirs.
				const prepared = createOwnerRegistry().prepare(
					["propose_fact"],
					"propose_fact",
					{
						path: row?.action.path,
						words: "the owner's answer",
						value_json: JSON.stringify({ answer: "Fictional answer." }),
						unanswered_id: row?.action.unanswered_id,
					},
				);
				expect(prepared).toMatchObject({ ok: true });
			});
		},
	);

	test("every row's action names a real owner tool", async () => {
		await withDeps(async (deps) => {
			const { weeklyUnknownReport } = await load();
			await question(deps, 1, "fact", "financing", [ago(DAY)]);
			await question(deps, 2, "product", "hot tub covers", [ago(DAY)]);
			await question(deps, 3, "service", "plumbing", [ago(DAY)]);
			await question(deps, 4, "area", "sudbury", [ago(DAY)]);
			await passed(deps, 1, CANCEL, ago(DAY));
			const names = new Set(createOwnerRegistry().names());
			const rows: Row[] = await weeklyUnknownReport(deps, {
				now: NOW,
				days: 7,
			});
			expect(rows.map((r) => r.kind).sort()).toEqual([
				"area",
				"fact",
				"passed_to_team",
				"product",
				"service",
			]);
			for (const row of rows) expect(names.has(row.action.tool)).toBe(true);
		});
	});
});

describe("counts and code text only", () => {
	test("a row has exactly the pinned fields; no task body, caller words, phone number or call id", async () => {
		await withDeps(async (deps) => {
			const { weeklyUnknownReport } = await load();
			await passed(deps, 1, CANCEL, ago(DAY), {
				body: "Marigold Fictional at 416 555 0147 wants her Tuesday visit cancelled",
			});
			await question(deps, 1, "fact", "financing", [ago(DAY)]);
			const rows: Row[] = await weeklyUnknownReport(deps, {
				now: NOW,
				days: 7,
			});
			expect(rows).toHaveLength(2);
			for (const row of rows)
				expect(Object.keys(row).sort()).toEqual([
					"action",
					"hits",
					"id",
					"kind",
					"label",
					"last_at",
				]);
			const text = JSON.stringify(rows);
			expect(text).not.toMatch(
				/Marigold|555|0147|Tuesday|caller asked about an appointment\. nothing/i,
			);
			expect(text).not.toMatch(/example_call_id|call_id|body/);
		});
	});
});
