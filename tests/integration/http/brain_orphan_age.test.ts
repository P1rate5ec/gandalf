// Wave 2 task 13, fix round 1, rulings S and U.2: the PERIODIC orphan pass (the one the
// scheduler runs) leaves an open call alone while its latest turn or audit is younger than
// idle_session_ms, and closes it once older; start-up closes regardless of age. The scheduled
// path is proven itself (the scheduler's tick, not only the awaited sweepIdle), and a pass already
// running makes the next tick skip (in-flight guard).
// How the scheduled pass is observed: `closeOrphans` (session_lost.ts, what LiveCalls' sweep
// calls) is wrapped so each pass's promise is recorded and can be held at a gate; the real
// function runs underneath. Time is the services' ManualClock; no wall-clock waits.
import { afterEach, describe, expect, test, vi } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { recordAudit } from "../../../src/services/audit.js";
import { appendTurn } from "../../../src/services/calls.js";
import {
	AGED_MS,
	actionOf,
	brainOn,
	contactRows,
	FOLLOW_UP_TITLE,
	IDLE_MS,
	orphanCall,
	orphanDetailsCall,
	REVIEW_TITLE,
	tasksOf,
} from "./brain_restart_support.js";
import type { BrainFixture } from "./brain_support.js";

const passes = vi.hoisted(() => ({
	started: 0,
	running: [] as Promise<unknown>[],
	hold: undefined as Promise<void> | undefined,
	release: () => {},
}));
vi.mock("../../../src/http/brain/session_lost.js", async (importOriginal) => {
	const real =
		await importOriginal<
			typeof import("../../../src/http/brain/session_lost.js")
		>();
	return {
		...real,
		closeOrphans: (...args: Parameters<typeof real.closeOrphans>) => {
			passes.started++;
			const hold = passes.hold;
			const run = (async () => {
				if (hold !== undefined) await hold;
				return real.closeOrphans(...args);
			})();
			passes.running.push(run);
			return run;
		},
	};
});

let fx: BrainFixture | undefined;
afterEach(async () => {
	passes.release(); // a failed test never leaves a pass held
	passes.hold = undefined;
	await Promise.all(passes.running);
	await fx?.close();
	fx = undefined;
});

/** A brain whose start-up pass is done; the pass counter then starts at 0. */
async function brain(): Promise<BrainFixture> {
	fx = await brainOn([{ events: say("Okay.") }]);
	await Promise.all(passes.running);
	passes.started = 0;
	passes.running = [];
	return fx;
}

/** One scheduled sweep (the scheduler's own job), and its orphan pass run to the end. */
async function scheduledSweep(f: BrainFixture): Promise<void> {
	expect(f.scheduler.isScheduled).toBe(true);
	await f.scheduler.tick();
	await Promise.all(passes.running);
}

describe("S: the periodic sweep leaves an active call alone", () => {
	test("a young orphan is skipped (details not stored) while an old one is closed in the same pass; once old it is closed", async () => {
		const f = await brain();
		const old = await orphanCall(f.deps, "orphan-old");
		f.deps.clock.advance(AGED_MS);
		const young = await orphanDetailsCall(f.deps, "orphan-young");
		await scheduledSweep(f);
		// The pass ran (the old orphan closed) ...
		expect(
			(await actionOf(f.deps, old.callId, "book_appointment")).status,
		).toBe("expired");
		expect((await tasksOf(f.deps, old.callId)).map((t) => t.title)).toEqual([
			FOLLOW_UP_TITLE,
		]);
		// ... and left the young one alone: still proposed, nothing stored, no task.
		const pending = await actionOf(f.deps, young.callId, "save_caller_details");
		expect(pending.status).toBe("proposed");
		expect(await contactRows(f.deps)).toEqual([]);
		expect(await tasksOf(f.deps, young.callId)).toEqual([]);
		// Once older than idle_session_ms, the scheduled path closes it (U.2) and stores once.
		f.deps.clock.advance(AGED_MS);
		await scheduledSweep(f);
		expect(
			(await actionOf(f.deps, young.callId, "save_caller_details")).status,
		).toBe("expired");
		expect((await contactRows(f.deps)).map((c) => c.phoneVerifiedAt)).toEqual([
			null,
		]);
		expect((await tasksOf(f.deps, young.callId)).map((t) => t.title)).toEqual([
			REVIEW_TITLE,
		]);
	});

	test.each([{ by: "a turn" as const }, { by: "an audit row" as const }])(
		"the age is measured from the call's latest activity ($by), not from its start",
		async ({ by }) => {
			const f = await brain();
			const quiet = await orphanCall(f.deps, "orphan-quiet");
			const busy = await orphanCall(f.deps, "orphan-busy");
			f.deps.clock.advance(IDLE_MS - 10_000);
			if (by === "a turn")
				await appendTurn(f.deps, busy.callId, {
					role: "caller",
					kind: "speech",
					text: "hello?",
				});
			else
				await recordAudit(f.deps.db, {
					actor_type: "system",
					action: "task13_activity_probe",
					call_id: busy.callId,
					at: f.deps.clock.now(),
				});
			f.deps.clock.advance(20_000); // both started past idle; busy was active 20 s ago
			await scheduledSweep(f);
			expect(
				(await actionOf(f.deps, quiet.callId, "book_appointment")).status,
			).toBe("expired"); // the pass ran
			expect(
				(await actionOf(f.deps, busy.callId, "book_appointment")).status,
			).toBe("proposed");
			f.deps.clock.advance(AGED_MS);
			await scheduledSweep(f);
			expect(
				(await actionOf(f.deps, busy.callId, "book_appointment")).status,
			).toBe("expired");
		},
	);

	test("control: start-up (onReady) closes an orphan regardless of age (unchanged)", async () => {
		const f = await brain();
		const young = await orphanDetailsCall(f.deps, "orphan-young");
		const b = f.build();
		await b.ready();
		await Promise.all(passes.running);
		expect(
			(await actionOf(f.deps, young.callId, "save_caller_details")).status,
		).toBe("expired");
		expect((await tasksOf(f.deps, young.callId)).map((t) => t.title)).toEqual([
			REVIEW_TITLE,
		]);
	});
});

describe("U.2: the scheduled orphan pass has an in-flight guard", () => {
	test("while a pass is running, the next tick skips it; the running pass completes the work once", async () => {
		const f = await brain();
		const old = await orphanCall(f.deps, "orphan-old");
		f.deps.clock.advance(AGED_MS);
		passes.hold = new Promise<void>((r) => {
			passes.release = r;
		});
		await f.scheduler.tick(); // pass 1 starts and is held
		expect(passes.started).toBe(1);
		await f.scheduler.tick(); // pass 1 is still running: this tick skips the pass
		expect(passes.started).toBe(1);
		passes.release();
		await Promise.all(passes.running);
		expect(
			(await actionOf(f.deps, old.callId, "book_appointment")).status,
		).toBe("expired");
		expect(await tasksOf(f.deps, old.callId)).toHaveLength(1);
		// Once it has finished, the next tick runs a pass again.
		passes.hold = undefined;
		await f.scheduler.tick();
		expect(passes.started).toBe(2);
		await Promise.all(passes.running);
	});
});
