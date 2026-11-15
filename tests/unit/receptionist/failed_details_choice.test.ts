// Task 6 amendment J1 (review Important 1). At call end the details step looks at the
// NEWEST save_caller_details action among proposed, confirmed and failed, ordered by
// created_at then id, and stores its details unverified only when it is proposed or
// failed. A failed newest one gets a review task that says what really happened.
import { and, eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import type { ScriptedStep } from "../../../src/adapters/llm/scripted.js";
import { say } from "../../../src/adapters/llm/scripted.js";
import { contacts, pendingActions, tasks } from "../../../src/db/schema.js";
import { PUBLIC_TOOL_DEFINITIONS } from "../../../src/tools/public/index.js";
import { saveCallerDetailsTool } from "../../../src/tools/public/save_caller_details.js";
import { defineTool, ToolRegistry } from "../../../src/tools/registry.js";
import { expectPresent } from "../../support/narrow.js";
import {
	collect,
	type Harness,
	openSession,
	played,
	tools,
} from "./support.js";

const CA = { locale: { default_country: "CA" } };
const ANA = { full_name: "Ana Lima", phone: "416 555 0101" };
const ANA_WITH_EMAIL = { ...ANA, email: "ana.old@example.com" };
const BEA = { full_name: "Bea Moss", phone: "416 555 0199" };
const REVIEW_TITLE = "Review unconfirmed caller details";
/** Today's wording for details read back and never confirmed (unchanged). */
const PROPOSED_BODY =
	"The call ended before the caller confirmed the details read back. They are stored flagged unverified; confirm them with the caller.";
/** J1: the wording when the newest details were confirmed but their commit failed. */
const FAILED_BODY =
	"The caller confirmed these details on the call, but saving them did not go through. Details were stored unverified. Confirm them with the caller.";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

/** The public registry; save_caller_details' commit throws for its first `failures` calls. */
function registryFailingSaves(failures: number): ToolRegistry {
	let left = failures;
	const commit = saveCallerDetailsTool.commit;
	if (commit === undefined)
		throw new Error("save_caller_details has no commit");
	const flaky = defineTool({
		...saveCallerDetailsTool,
		commit: async (ctx, payload) => {
			if (left > 0) {
				left--;
				throw new Error("database write failed");
			}
			return commit(ctx, payload);
		},
	});
	return new ToolRegistry(
		"public",
		PUBLIC_TOOL_DEFINITIONS.map((definition) =>
			definition.name === "save_caller_details" ? flaky : definition,
		),
	);
}

/** Model steps for one details proposal (task 9: the proposal ends the turn). */
const propose = (id: string, args: unknown): ScriptedStep[] => [
	tools({ id, name: "save_caller_details", args }),
];

async function open(failures: number, steps: ScriptedStep[]): Promise<Harness> {
	h = await openSession({
		config: CA,
		registry: registryFailingSaves(failures),
		steps,
	});
	await collect(h.session.greet());
	return h;
}

/** The caller says their details and hears the read-back. */
async function sayDetails(harness: Harness, text: string): Promise<void> {
	await played(
		harness,
		await collect(harness.session.handleInput({ kind: "speech", text })),
	);
}

const pressOne = (harness: Harness) =>
	collect(harness.session.handleInput({ kind: "dtmf", digits: "1" }));

async function detailActions(harness: Harness) {
	return harness.db
		.select()
		.from(pendingActions)
		.where(eq(pendingActions.toolName, "save_caller_details"));
}

async function reviewTasks(harness: Harness) {
	return harness.db
		.select()
		.from(tasks)
		.where(
			and(eq(tasks.kind, "review_unverified"), eq(tasks.title, REVIEW_TITLE)),
		);
}

describe("J1: the newest details action decides what is stored at call end", () => {
	it("a failed save followed by a confirmed save stores nothing from the failed one and raises no review task", async () => {
		const harness = await open(1, [
			...propose("s1", ANA_WITH_EMAIL),
			{ events: say("Sorry, that didn't save.") },
			...propose("s2", ANA),
			{ events: say("Thanks, that's saved.") },
		]);
		await sayDetails(harness, "Ana Lima, 416 555 0101, ana.old@example.com");
		await pressOne(harness);
		await sayDetails(harness, "Just my name and number");
		await pressOne(harness);
		// Setup guard: the first save failed and the second was committed.
		expect((await detailActions(harness)).map((a) => a.status).sort()).toEqual([
			"confirmed",
			"failed",
		]);
		await harness.session.end("caller_hangup");
		const rows = await harness.db.select().from(contacts);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.email).toBeNull();
		expect(expectPresent(rows[0]).nameVerifiedAt).not.toBeNull();
		expect(await reviewTasks(harness)).toHaveLength(0);
	});

	it.each([
		{ order: "insertion order", swap: false, stored: "Bea Moss" },
		{
			order: "id order against insertion order",
			swap: true,
			stored: "Ana Lima",
		},
	])(
		"two failed saves at the same instant: the later by id is stored ($order)",
		async ({ swap, stored }) => {
			const harness = await open(2, [
				...propose("s1", ANA),
				{ events: say("Sorry, that didn't save.") },
				...propose("s2", BEA),
				{ events: say("Sorry, that didn't save either.") },
			]);
			await sayDetails(harness, "Ana Lima, 416 555 0101");
			await pressOne(harness);
			await sayDetails(harness, "Bea Moss, 416 555 0199");
			await pressOne(harness);
			const actions = await detailActions(harness);
			// Setup guard: both failed, at the same clock instant (the test clock never moves).
			expect(actions.map((a) => a.status)).toEqual(["failed", "failed"]);
			expect(actions[0]?.createdAt.getTime()).toBe(
				actions[1]?.createdAt.getTime(),
			);
			if (swap) {
				// The second save gets an id below the first one's. The UPDATE also moves its
				// row to the end of the table, so insertion order, heap order and created_at
				// all point at the second save, and only id order points at the first.
				const second = actions.find(
					(a) => (a.payload as { full_name?: string }).full_name === "Bea Moss",
				);
				await harness.db.execute(
					sql`update pending_actions set id = '00000000-0000-4000-8000-000000000000' where id = ${second?.id}`,
				);
			}
			await harness.session.end("caller_hangup");
			const rows = await harness.db.select().from(contacts);
			expect(rows.map((c) => c.fullName)).toEqual([stored]);
			expect(rows[0]?.nameVerifiedAt).toBeNull();
		},
	);

	it("newest failed: the review task says the caller confirmed and saving did not go through", async () => {
		const harness = await open(1, [
			...propose("s1", ANA),
			{ events: say("Sorry, that didn't save.") },
		]);
		await sayDetails(harness, "Ana Lima, 416 555 0101");
		await pressOne(harness);
		await harness.session.end("caller_hangup");
		const [review] = await reviewTasks(harness);
		expect(review?.body).toBe(FAILED_BODY);
		expect(review?.body).not.toBe(PROPOSED_BODY);
		for (const value of ["Ana", "Lima", "416", "0101", "555"])
			expect(review?.body).not.toContain(value);
		const rows = await harness.db.select().from(contacts);
		expect(rows.map((c) => c.fullName)).toEqual(["Ana Lima"]);
	});

	it("newest proposed after an earlier failed save: the proposed details are stored with today's wording", async () => {
		const harness = await open(1, [
			...propose("s1", ANA),
			{ events: say("Sorry, that didn't save.") },
			...propose("s2", BEA),
		]);
		await sayDetails(harness, "Ana Lima, 416 555 0101");
		await pressOne(harness);
		await sayDetails(harness, "Bea Moss, 416 555 0199");
		await harness.session.end("caller_hangup");
		const rows = await harness.db.select().from(contacts);
		expect(rows.map((c) => c.fullName)).toEqual(["Bea Moss"]);
		expect(rows[0]?.nameVerifiedAt).toBeNull();
		const [review] = await reviewTasks(harness);
		expect(review?.body).toBe(PROPOSED_BODY);
	});
});
