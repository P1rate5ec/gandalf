// H1R-1 (High; fix round 1, the coordinator's ruling F1), on a real PostgreSQL server (run only
// through the harness: `vitest run --config vitest.pg.config.ts`). An unverified save racing the
// line-owner move never replaces a confirmed number.
//
// Contact A holds N (stated, confirmed; HR-1 case 1). A call from line N saves N for its own
// contact B (the line owner's save, confirmed or unverified: the move is taken on ownership), which
// moves N into A's raw slot with its confirmation time. At the same time A's own call makes an
// unverified save of another raw number. Run one after the other, in either order, A ends holding
// N as its confirmed raw number (move first: the unverified save is refused over a confirmed raw
// number; own save first: HR-1 case 4). Each sequential order is run here, on its own scratch
// database, to establish the two legitimate end states (A's and B's phone columns with exact
// timestamps, both saves' return values, the audit rows); the concurrent run must end in one of
// them, both saves settled and succeeded.
//
// The concurrent run is ordered by locks only, never by time: an owner session holds A's row
// (`select ... for update`); the move starts, and the gate waits until it is waiting for a lock or
// settled; then A's own save starts, and the gate waits until both are; then the holder commits.
// A save that waits is legitimate (a fix may lock A earlier or use a conditional update).
//
// The mirror for B (`keepConfirmedRaw` reads B's phone_raw_verified_at without a row lock) is
// reachable only through B's own call, whose row the line owner's save holds (`lockCall`) from
// before it reads B; the one interleaving the server allows is pinned here (PIN).
import { asc, eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { ManualClock } from "../../src/adapters/clock/manual.js";
import { SequentialIdGenerator } from "../../src/adapters/ids/sequential.js";
import type { Database } from "../../src/db/client.js";
import { auditEvents, calls } from "../../src/db/schema.js";
import {
	type SaveDetailsResult,
	saveConfirmedCallerDetails,
	saveUnverifiedCallerDetails,
} from "../../src/services/contacts.js";
import {
	type ASpec,
	B_RAW,
	callFrom,
	contactOfCall,
	contactRow,
	LINE,
	lineOwnerCall,
	type PhoneRow,
	phoneOf,
	SAVES,
	type Save,
	save,
	setUpA,
} from "../integration/services/w2_hr1_support.js";
import {
	createScratchPg,
	errorCode,
	pgServiceDeps,
	type ScratchPg,
} from "./support.js";
import {
	grantRuntime,
	lockWaiters,
	onePollTick,
	watch,
} from "./w2_r3b_pg_support.js";

// Never printed.
const ADMIN = process.env.PG_TEST_ADMIN_URL as string;

/** A's own unverified raw number (synthetic, never part of a card). */
const OWN_RAW = "6475550199";
const CASE_1: ASpec = {
	raw: "none",
	raw_confirmed: false,
	e164_confirmed: true,
};
const CASE_5: ASpec = {
	raw: "other",
	raw_confirmed: true,
	e164_confirmed: true,
};

const scratches: ScratchPg[] = [];
afterEach(async () => {
	for (const s of scratches.splice(0)) await s.drop();
});

async function freshScratch(): Promise<ScratchPg> {
	const s = await createScratchPg(ADMIN);
	scratches.push(s);
	await grantRuntime(s);
	return s;
}

/** Same clock reading for every save, distinct id ranges per save. */
const depsOn = (db: Database, at: Date, after: number) => ({
	...pgServiceDeps(db, {}),
	clock: new ManualClock(at),
	ids: new SequentialIdGenerator(after),
});

/** Resolves once every save is waiting for a lock or settled (the holder excluded). */
async function untilHeldOrDone(
	scratch: ScratchPg,
	saves: { done: () => boolean }[],
	holderPid: number,
): Promise<void> {
	for (;;) {
		const waiting = (await lockWaiters(scratch)).filter((p) => p !== holderPid);
		const done = saves.filter((s) => s.done()).length;
		if (waiting.length + done >= saves.length) return;
		await onePollTick();
	}
}

/** What a run leaves: both contacts' phone columns, both saves' results, the audit rows. */
interface EndState {
	a: PhoneRow;
	b: PhoneRow | null;
	saves: (SaveDetailsResult | undefined | string)[];
	audits: string[];
}

async function auditsOf(db: Database): Promise<string[]> {
	const rows = await db
		.select({
			action: auditEvents.action,
			entity: auditEvents.entityId,
			data: auditEvents.data,
		})
		.from(auditEvents)
		.orderBy(asc(auditEvents.id));
	return rows.map((r) => JSON.stringify(r)).sort();
}

const outcome = (o: PromiseSettledResult<SaveDetailsResult | undefined>) =>
	o.status === "fulfilled"
		? o.value
		: `failed: ${errorCode(o.reason) ?? "no code"}`;

type Order = "the move first" | "A's own save first" | "concurrent";

/** One run of the F1 scenario on its own scratch database. */
async function raceRun(how: Save, order: Order): Promise<EndState> {
	const scratch = await freshScratch();
	const setup = scratch.connect("runtime", 1);
	const c1 = scratch.connect("runtime", 1);
	const c2 = scratch.connect("runtime", 1);
	const holder = await scratch.client("owner");
	let holding = false;
	try {
		const d = pgServiceDeps(setup.db, {});
		const a = await setUpA(d, "f1", CASE_1);
		const [aCall] = await setup.db
			.select({ id: calls.id })
			.from(calls)
			.where(eq(calls.contactId, a.id));
		if (aCall === undefined) throw new Error("no call of A");
		const bCall = await callFrom(d, "pc-hr1r1-f1-b", LINE);
		const at = d.clock.now();
		const move = () =>
			save(how)(depsOn(c1.db, at, 0x100000), bCall, { phone_e164: LINE });
		const own = () =>
			saveUnverifiedCallerDetails(depsOn(c2.db, at, 0x200000), aCall.id, {
				phone_raw: OWN_RAW,
			});
		let settled: PromiseSettledResult<SaveDetailsResult | undefined>[];
		if (order === "the move first") {
			const [m] = await Promise.allSettled([move()]);
			const [o] = await Promise.allSettled([own()]);
			settled = [m as never, o as never];
		} else if (order === "A's own save first") {
			const [o] = await Promise.allSettled([own()]);
			const [m] = await Promise.allSettled([move()]);
			settled = [m as never, o as never];
		} else {
			await holder.query("begin");
			holding = true;
			const pid = (await holder.query("select pg_backend_pid() as pid")).rows[0]
				?.pid as number;
			await holder.query("select id from contacts where id = $1 for update", [
				a.id,
			]);
			const m = watch(move());
			await untilHeldOrDone(scratch, [m], pid);
			const o = watch(own());
			await untilHeldOrDone(scratch, [m, o], pid);
			await holder.query("commit");
			holding = false;
			settled = await Promise.allSettled([m.promise, o.promise]);
		}
		const b = await contactOfCall(setup.db, bCall).catch(() => undefined);
		return {
			a: phoneOf(await contactRow(setup.db, a.id)),
			b: b === undefined ? null : phoneOf(b),
			saves: settled.map(outcome),
			audits: await auditsOf(setup.db),
		};
	} finally {
		if (holding) await holder.query("rollback").catch(() => {});
		await holder.end().catch(() => {});
		await c1.close();
		await c2.close();
		await setup.close();
	}
}

describe("H1R-1 on PostgreSQL: an unverified save on A's own call racing the line-owner move", () => {
	for (const how of SAVES) {
		test(`F1 PIN the line owner's ${how} save and A's own unverified save, one after the other in either order: A holds N as its confirmed raw number, the unverified number is not on A`, async () => {
			const first = await raceRun(how, "the move first");
			const second = await raceRun(how, "A's own save first");
			for (const [label, s] of [
				["the move first", first],
				["A's own save first", second],
			] as const) {
				expect.soft(s.a.raw, `${label}: A's raw number`).toBe(LINE);
				expect.soft(s.a.raw_at, `${label}: confirmed`).not.toBeNull();
				expect
					.soft(
						s.saves.every((r) => typeof r === "object"),
						label,
					)
					.toBe(true);
			}
		});

		test(`F1 the line owner's ${how} save and A's own unverified save at once, ordered by A's held row: the end state is one of the two sequential ones (A keeps N confirmed; both saves succeed)`, async () => {
			const sequential = [
				await raceRun(how, "the move first"),
				await raceRun(how, "A's own save first"),
			];
			const concurrent = await raceRun(how, "concurrent");
			expect
				.soft(
					concurrent.saves.map((r) => (typeof r === "string" ? r : "saved")),
					"both saves settle and succeed",
				)
				.toEqual(["saved", "saved"]);
			expect.soft(concurrent.a.raw, "A's raw number").toBe(LINE);
			expect
				.soft(concurrent.a.raw_at, "A's raw number keeps N's confirmation")
				.toBe(sequential[0]?.a.raw_at);
			expect(
				sequential,
				"the concurrent end state is one of the sequential ones",
			).toContainEqual(concurrent);
		});
	}
});

/** B's own call saves N in case 5 while a second save on the same call confirms B's own raw. */
async function mirrorRun(order: "N first" | "B's raw first" | "concurrent") {
	const scratch = await freshScratch();
	const setup = scratch.connect("runtime", 1);
	const c1 = scratch.connect("runtime", 1);
	const c2 = scratch.connect("runtime", 1);
	const holder = await scratch.client("owner");
	let holding = false;
	try {
		const d = pgServiceDeps(setup.db, {});
		const a = await setUpA(d, "f1m", CASE_5);
		const b = await lineOwnerCall(d, "f1m", false);
		// B exists before the race (its name only), so both saves resolve it.
		await saveConfirmedCallerDetails(d, b.call_id, { full_name: "Bea Lima" });
		const at = d.clock.now();
		const saveN = () =>
			saveConfirmedCallerDetails(depsOn(c1.db, at, 0x100000), b.call_id, {
				phone_e164: LINE,
			});
		const saveOwn = () =>
			saveConfirmedCallerDetails(depsOn(c2.db, at, 0x200000), b.call_id, {
				phone_raw: B_RAW,
			});
		let settled: PromiseSettledResult<SaveDetailsResult>[];
		if (order === "N first")
			settled = [
				...(await Promise.allSettled([saveN()])),
				...(await Promise.allSettled([saveOwn()])),
			];
		else if (order === "B's raw first") {
			const [o] = await Promise.allSettled([saveOwn()]);
			const [n] = await Promise.allSettled([saveN()]);
			settled = [n as never, o as never];
		} else {
			await holder.query("begin");
			holding = true;
			const pid = (await holder.query("select pg_backend_pid() as pid")).rows[0]
				?.pid as number;
			await holder.query("select id from contacts where id = $1 for update", [
				a.id,
			]);
			const n = watch(saveN());
			await untilHeldOrDone(scratch, [n], pid);
			const o = watch(saveOwn());
			await untilHeldOrDone(scratch, [n, o], pid);
			await holder.query("commit");
			holding = false;
			settled = await Promise.allSettled([n.promise, o.promise]);
		}
		return {
			a: phoneOf(await contactRow(setup.db, a.id)),
			b: phoneOf(await contactOfCall(setup.db, b.call_id)),
			saves: settled.map(outcome),
			audits: await auditsOf(setup.db),
		};
	} finally {
		if (holding) await holder.query("rollback").catch(() => {});
		await holder.end().catch(() => {});
		await c1.close();
		await c2.close();
		await setup.close();
	}
}

describe("H1R-1, the mirror for B (keepConfirmedRaw's read of B)", () => {
	test("F1 PIN case 5: B's own call saves N while a second save on the same call confirms B's own raw number; the call lock orders them, and the end state is a sequential one with B's confirmed raw number kept", async () => {
		const sequential = [
			await mirrorRun("N first"),
			await mirrorRun("B's raw first"),
		];
		for (const s of sequential)
			expect.soft(s.b.raw, "B's confirmed raw number (sequential)").toBe(B_RAW);
		const concurrent = await mirrorRun("concurrent");
		expect
			.soft(concurrent.saves.map((r) => (typeof r === "string" ? r : "saved")))
			.toEqual(["saved", "saved"]);
		expect.soft(concurrent.b.raw, "B's confirmed raw number").toBe(B_RAW);
		expect.soft(concurrent.b.raw_at).not.toBeNull();
		expect(sequential).toContainEqual(concurrent);
	});
});
