// Fix round 1 of the lane HR-1 to HR-5, review mutation M10 (survived; it matters most): the
// line-owner move reads the other holder of the number with `FOR UPDATE` (phone_plan.ts,
// `findByPhone(tx, phone, true)`). PIN on a real PostgreSQL server, in the reviewer's P2 shape:
// contact A (holding N, stated and confirmed) is erased while the line owner's save of N waits on
// A's row. The erase's own UPDATE (blank the fields, set deleted_at, as the retention erase writes
// it) is held open in an owner session; the save starts and the gate waits until it waits for a
// lock or settled; then the erase commits. Ordered by locks only, never by time.
// The save succeeds; B takes N as its line number; the erased A stays blank (nothing is written
// back onto it); no release audit. Without the row lock the save reads A before the erase commits
// and writes N back onto the erased contact, with a release audit.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ManualClock } from "../../src/adapters/clock/manual.js";
import { SequentialIdGenerator } from "../../src/adapters/ids/sequential.js";
import { saveConfirmedCallerDetails } from "../../src/services/contacts.js";
import {
	auditRowsOf,
	callFrom,
	contactOfCall,
	contactRow,
	LINE,
	phoneOf,
	RELEASED,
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

let scratch: ScratchPg;
beforeEach(async () => {
	scratch = await createScratchPg(ADMIN);
	await grantRuntime(scratch);
});
afterEach(async () => {
	await scratch?.drop();
});

/** The erase's write on a contact, as retention erase blanks it. */
const ERASE =
	"update contacts set full_name = null, phone_e164 = null, phone_ownership = null, phone_raw = null, phone_verified_at = null, phone_raw_verified_at = null, name_verified_at = null, deleted_at = now() where id = $1";

describe("M10 PIN on PostgreSQL: the move locks the other holder's row", () => {
	test("PIN (M10) A erased while the line owner's save of N waits on A's row: the save succeeds, B takes N, the erased A stays blank, no release audit", async () => {
		const setup = scratch.connect("runtime", 1);
		const c1 = scratch.connect("runtime", 1);
		const holder = await scratch.client("owner");
		let holding = false;
		try {
			const d = pgServiceDeps(setup.db, {});
			const a = await setUpA(d, "m10", {
				raw: "none",
				raw_confirmed: false,
				e164_confirmed: true,
			});
			const bCall = await callFrom(d, "pc-hr1r1-m10-b", LINE);
			const at = d.clock.now();
			await holder.query("begin");
			holding = true;
			const pid = (await holder.query("select pg_backend_pid() as pid")).rows[0]
				?.pid as number;
			await holder.query(ERASE, [a.id]);
			const move = watch(
				saveConfirmedCallerDetails(
					{
						...pgServiceDeps(c1.db, {}),
						clock: new ManualClock(at),
						ids: new SequentialIdGenerator(0x100000),
					},
					bCall,
					{ phone_e164: LINE },
				),
			);
			for (;;) {
				const waiting = (await lockWaiters(scratch)).filter((p) => p !== pid);
				if (waiting.length > 0 || move.done()) break;
				await onePollTick();
			}
			await holder.query("commit");
			holding = false;
			const [r] = await Promise.allSettled([move.promise]);
			expect(
				r?.status === "fulfilled" ? "saved" : `failed: ${errorCode(r?.reason)}`,
				"the save succeeds",
			).toBe("saved");
			const erased = await contactRow(setup.db, a.id);
			expect
				.soft(
					{
						name: erased.fullName,
						...phoneOf(erased),
						deleted: erased.deletedAt !== null,
					},
					"the erased A stays blank",
				)
				.toEqual({
					name: null,
					e164: null,
					ownership: null,
					e164_at: null,
					raw: null,
					raw_at: null,
					deleted: true,
				});
			const b = await contactOfCall(setup.db, bCall);
			expect.soft(b.id, "B is not A").not.toBe(a.id);
			expect.soft(phoneOf(b), "B takes N as its line number").toEqual({
				e164: LINE,
				ownership: "caller_id",
				e164_at: at.toISOString(),
				raw: null,
				raw_at: null,
			});
			expect
				.soft(
					(await auditRowsOf(setup.db, RELEASED)).length,
					"no release audit",
				)
				.toBe(0);
		} finally {
			if (holding) await holder.query("rollback").catch(() => {});
			await holder.end().catch(() => {});
			await c1.close();
			await setup.close();
		}
	});
});
