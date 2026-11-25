// F-02, Task 3: the two rows, written and read. Time is the service's clock, never the database's.
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, expect, test } from "vitest";
import { WARN_AFTER_MS } from "../../../src/domain/heartbeat/words.js";
import {
	readBeats,
	recordClock,
	recordWorker,
	touchClock,
} from "../../../src/services/heartbeats.js";
import { createTestDeps, START, type TestDeps } from "./support.js";

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps();
});
afterEach(async () => {
	await deps?.close();
});
const rename = (from: string, to: string) =>
	deps.db.execute(sql.raw(`alter table ${from} rename to ${to}`));
const worker = async () => (await readBeats(deps)).worker;

test("the clock's row: started, good, failed, started again, good", async () => {
	expect(await readBeats(deps)).toEqual({ clock: null, worker: null });
	await touchClock(deps);
	expect((await readBeats(deps)).clock).toEqual({
		last_ok_at: null,
		last_error_kind: null,
		state: null,
		updated_at: START,
	});
	await recordClock(deps, { ok: true });
	expect((await readBeats(deps)).clock).toMatchObject({ last_ok_at: START });
	deps.clock.advance(120_000);
	await recordClock(deps, { ok: false, kind: "switches_unreadable" });
	// Catches a start that clears what the last run said (a failing clock that looks new).
	deps.clock.advance(1_000);
	await touchClock(deps);
	expect((await readBeats(deps)).clock).toEqual({
		last_ok_at: START,
		last_error_kind: "switches_unreadable",
		state: null,
		updated_at: deps.clock.now(),
	});
	await recordClock(deps, { ok: true });
	expect((await readBeats(deps)).clock).toEqual({
		last_ok_at: deps.clock.now(),
		last_error_kind: null,
		state: null,
		updated_at: deps.clock.now(),
	});
	expect(await worker()).toBeNull();
});

test("a first run that fails makes the row, with no good run in it", async () => {
	await recordClock(deps, { ok: false, kind: "database" });
	expect((await readBeats(deps)).clock).toEqual({
		last_ok_at: null,
		last_error_kind: "database",
		state: null,
		updated_at: START,
	});
});

test("the worker's row: starting, good, refused; the clock's row is not touched", async () => {
	await recordWorker(deps, "on");
	expect(await worker()).toEqual({
		last_ok_at: null,
		last_error_kind: null,
		state: "on",
		updated_at: START,
	});
	await recordWorker(deps, "on", { ok: true });
	deps.clock.advance(15_000);
	await recordWorker(deps, "on", { ok: false, kind: "provider_refused" });
	expect(await worker()).toEqual({
		last_ok_at: START,
		last_error_kind: "provider_refused",
		state: "on",
		updated_at: deps.clock.now(),
	});
	// Starting again keeps what the last pass said, as the clock's start does.
	await recordWorker(deps, "on");
	expect(await worker()).toMatchObject({
		last_ok_at: START,
		last_error_kind: "provider_refused",
	});
	expect((await readBeats(deps)).clock).toBeNull();
});

// Review Focus 4. Catches: the last writer wins (the page says nothing is sent while texts go out).
test("an off worker beside a sending one changes nothing until that one is silent", async () => {
	await recordWorker(deps, "on", { ok: true });
	const on = await worker();
	for (const ms of [0, 15_000, WARN_AFTER_MS - 15_000]) {
		deps.clock.advance(ms);
		await recordWorker(deps, "off");
		await recordWorker(deps, "off", { ok: true });
		await recordWorker(deps, "off", { ok: false, kind: "database" });
		expect(await worker()).toEqual(on);
	}
	expect(deps.clock.now().getTime()).toBe(START.getTime() + WARN_AFTER_MS);
	deps.clock.advance(1);
	await recordWorker(deps, "off");
	expect(await worker()).toMatchObject({
		state: "off",
		updated_at: deps.clock.now(),
	});
	// And the other way at once: a worker that sends is believed before it sends.
	await recordWorker(deps, "on");
	expect(await worker()).toMatchObject({
		state: "on",
		updated_at: deps.clock.now(),
	});
});

// Review Focus 1 and 4 together. Catches: the age as an absolute difference, or a future "on"
// taken for an old one.
test("a clock set back does not let an off worker speak for a sending one", async () => {
	await recordWorker(deps, "on", { ok: true });
	deps.clock.set(new Date(START.getTime() - 3 * 3_600_000));
	await recordWorker(deps, "off");
	expect(await worker()).toMatchObject({ state: "on", updated_at: START });
});

// Catches a rule on the age alone: an off worker refreshes its own row every pass.
test("an off worker keeps its own row fresh", async () => {
	await recordWorker(deps, "off");
	deps.clock.advance(15_000);
	await recordWorker(deps, "off", { ok: true });
	expect(await worker()).toEqual({
		last_ok_at: deps.clock.now(),
		last_error_kind: null,
		state: "off",
		updated_at: deps.clock.now(),
	});
});

// Review Focus 5. Catches: an unreadable table read as "no row" (which says the clock is not
// running), a page that crashes, and a write that fails without saying so.
test("a table that cannot be read is unreadable, not a crash and not empty", async () => {
	await recordClock(deps, { ok: true });
	await rename("process_heartbeats", "gone");
	expect(await readBeats(deps)).toEqual({
		clock: "unreadable",
		worker: "unreadable",
	});
	await expect(touchClock(deps)).rejects.toThrow();
	await expect(recordClock(deps, { ok: true })).rejects.toThrow();
	await expect(recordWorker(deps, "on")).rejects.toThrow();
});
