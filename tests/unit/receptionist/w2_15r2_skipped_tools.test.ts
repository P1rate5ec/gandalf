// Task 15 round 2 (security re-review ER-4), EC-11: the "did not run ..." owner task, raised when
// a model round returns after the end of the call, names only skipped tools that WRITE something.
// A skipped `end_call` and a skipped read-only lookup (`get_business_info`, tier 0) raise none; a
// skipped details tool, booking tool, lead tool or tier-3 request (`get_my_appointments`, which
// records an owner task in `execute` since wave 3 task 3a) still raises exactly one, which names
// it and not the read-only ones beside it.
//
// The property pinned ("writes something"), decided from the tool definitions the registry
// already records: a tool writes when its tier is 1 (it writes in `execute`: a lead, a callback,
// an urgent report, a transfer request, a confirmation message), when it defines `commit` (tier 2:
// details, booking, hold), when its tier is 3 (W3 3a, K-01: every tier-3 tool records an owner
// task in `execute`; cancel and reschedule commit nothing any more), or when its tier is 4. Tier 0
// is read-only. Before wave 3 `get_my_appointments` was the read-only tier-3 case; under K-01 it
// writes (plan task 3a, contradiction C-6).
//
// EC-16 (surviving mutation): in spool mode the task is never attempted. The call ends with the
// database down (end() spools it); the database is back before the late model round returns; no
// task is written (the spool record is the call's channel) and no write is attempted. Pin.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { tasks } from "../../../src/db/schema.js";
import { until } from "../../support/until.js";
import { collect, type Harness } from "./support.js";
import { background } from "./w2_15r_support.js";
import { HeldModel, openRound2Session } from "./w2_15r2_support.js";

const CA = { locale: { default_country: "CA" } };
const SLOT = "2030-01-07T16:00:00.000Z";

const CALLS = {
	end_call: { id: "e1", name: "end_call", args: { reason: "caller_request" } },
	get_business_info: {
		id: "g1",
		name: "get_business_info",
		args: { topic: "hours" },
	},
	get_my_appointments: { id: "m1", name: "get_my_appointments", args: {} },
	save_caller_details: {
		id: "s1",
		name: "save_caller_details",
		args: { full_name: "Ana Lima", phone: "416 555 0101" },
	},
	book_appointment: {
		id: "b1",
		name: "book_appointment",
		args: { starts_at: SLOT, purpose: "deck estimate" },
	},
	create_lead: {
		id: "l1",
		name: "create_lead",
		args: { kind: "construction", job_type: "deck" },
	},
} as const;
type Name = keyof typeof CALLS;
const READ_ONLY: Name[] = ["end_call", "get_business_info"];

let h: Harness | undefined;
let model: HeldModel | undefined;
const warns: Record<string, unknown>[] = [];
afterEach(async () => {
	model?.release();
	h?.outage.goUp();
	await h?.close();
	h = undefined;
	model = undefined;
	warns.length = 0;
});

/** The model round returns `names` after the call ended (hang-up while the model answers). */
async function skipped(names: Name[], options: { spool?: boolean } = {}) {
	model = new HeldModel(names.map((n) => CALLS[n]));
	h = await openRound2Session({
		config: CA,
		llm: model,
		logger: { warn: (fields) => warns.push(fields) },
	});
	await collect(h.session.greet());
	const turn = background(
		h.session.handleInput({
			kind: "speech",
			text: "I'm Ana Lima, 416 555 0101. I need a deck estimate.",
		}),
	);
	await until(() => (model as HeldModel).reached || turn.done);
	if (!(model as HeldModel).reached)
		throw new Error("precondition: no model call in flight");
	if (options.spool === true) h.outage.goDown();
	await h.session.end("caller_hangup");
	if (options.spool === true) h.outage.goUp();
	model.release();
	await turn.finished;
	expect(turn.error).toBeUndefined();
	return h;
}

async function taskTexts(harness: Harness): Promise<string[]> {
	return (
		await harness.db
			.select()
			.from(tasks)
			.where(eq(tasks.callId, harness.session.callId))
	).map((t) => `${t.title} ${t.body ?? ""}`);
}

const naming = (texts: string[], tool: string) =>
	texts.filter((t) => new RegExp(`\\b${tool}\\b`).test(t));

describe("EC-11 (ER-4): the did-not-run task counts only tools that write", () => {
	test.each(READ_ONLY)(
		"EC-11a: a skipped %s (read-only) raises no did-not-run task",
		async (name) => {
			const harness = await skipped([name]);
			const texts = await taskTexts(harness);
			expect(naming(texts, name), `no task names ${name}`).toEqual([]);
			expect(texts.filter((t) => /did not run/i.test(t))).toEqual([]);
		},
	);

	test.each([
		"save_caller_details",
		"book_appointment",
		"create_lead",
		"get_my_appointments",
	] as const)(
		"EC-11b (regression pin): a skipped %s (writes) still raises exactly one task naming it",
		async (name) => {
			const harness = await skipped([name]);
			expect(naming(await taskTexts(harness), name)).toHaveLength(1);
		},
	);

	test("EC-11c: read-only tools skipped beside writing ones: one task, naming only the writing tools", async () => {
		const harness = await skipped([
			"get_business_info",
			"end_call",
			"get_my_appointments",
			"create_lead",
		]);
		const texts = await taskTexts(harness);
		expect(naming(texts, "create_lead")).toHaveLength(1);
		// W3 3a: get_my_appointments writes (an owner task); it is named in the same one task.
		expect(naming(texts, "get_my_appointments")).toEqual(
			naming(texts, "create_lead"),
		);
		expect(texts.filter((t) => /did not run/i.test(t))).toHaveLength(1);
		for (const name of READ_ONLY)
			expect(naming(texts, name), `no task names ${name}`).toEqual([]);
	});
});

describe("EC-16: the did-not-run task in spool mode", () => {
	test("EC-16d (regression pin): the call ended spooled; the late round's writing tool raises no task and no write is attempted", async () => {
		const harness = await skipped(["create_lead"], { spool: true });
		expect(
			harness.spool.records.length,
			"the call was spooled",
		).toBeGreaterThan(0);
		expect(await taskTexts(harness)).toEqual([]);
		expect(warns.filter((w) => w.event === "after_end_task_failed")).toEqual(
			[],
		);
	});
});
