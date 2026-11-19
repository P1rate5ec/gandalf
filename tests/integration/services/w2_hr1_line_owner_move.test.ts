// HR-1 (High; personal data): the line-owner move never drops a confirmed number. The ruling is in
// w2_hr1_support.ts. Each test sets up contact A through the public save functions, then the line
// owner's call (from N) saves N for contact B, confirmed or unverified (the move is taken on
// ownership, not on confirmation), and checks A, B, the call row, the duplicate task, the release
// audit and that no task or audit payload holds a digit run of N or R. Embedded database.
// Today cases 2 (only N's E.164 confirmed), 4 and 5 fail; the labelled pins pass and must stay.
import { afterEach, describe, expect, test } from "vitest";
import { contacts } from "../../../src/db/schema.js";
import { createTestDeps, type TestDeps } from "./support.js";
import {
	auditRowsOf,
	callerIdOfCall,
	caseOf,
	comparable,
	contactOfCall,
	contactRow,
	duplicateTasksOf,
	expectedA,
	expectedB,
	expectNoConfirmedNumberLost,
	forbiddenDigitsInTasksAndAudit,
	LINE,
	lineOwnerCall,
	phoneOf,
	RELEASED,
	SAVES,
	SPECS,
	save,
	setUpA,
} from "./w2_hr1_support.js";

let deps: TestDeps | undefined;
afterEach(async () => {
	await deps?.close();
	deps = undefined;
});

for (const how of SAVES)
	describe(`HR-1: the line owner's ${how} save of the calling line's number`, () => {
		SPECS.forEach(([label, spec], i) => {
			for (const own_raw of [false, true]) {
				// B's own confirmed raw number is tried in cases 4 and 5 only (the move and no move).
				if (own_raw && caseOf(spec) < 4) continue;
				const ownLabel = own_raw
					? ", B already holds a confirmed raw number"
					: "";
				test(`HR-1 ${label}${ownLabel}: A keeps every confirmed number, B and the call row as ruled, no number in a task or audit payload`, async () => {
					const d = await createTestDeps();
					deps = d;
					const tag = `${how}-${i}-${own_raw ? "own" : "new"}`;
					const before = await setUpA(d, tag, spec);
					const b = await lineOwnerCall(d, tag, own_raw);
					const at = d.clock.now().toISOString();
					const result = await save(how)(d, b.call_id, { phone_e164: LINE });
					expect(result?.contact_id, "B is not A").not.toBe(before.id);
					const after = await contactRow(d.db, before.id);
					expect
						.soft(comparable(spec, phoneOf(after)), "contact A")
						.toEqual(comparable(spec, expectedA(spec, before)));
					expectNoConfirmedNumberLost(before, after);
					if (caseOf(spec) === 5)
						expect.soft(after, "A is not changed at all").toEqual(before);
					const bRow = await contactOfCall(d.db, b.call_id);
					expect
						.soft(phoneOf(bRow), "contact B")
						.toEqual(expectedB(spec, how, at, b.own_raw_at));
					expect
						.soft(
							await callerIdOfCall(d.db, b.call_id),
							"the call row keeps the line",
						)
						.toBe(LINE);
					expect
						.soft(
							(await duplicateTasksOf(d.db, b.call_id)).length,
							"the possible-duplicate task is raised, once",
						)
						.toBe(1);
					const released = await auditRowsOf(d.db, RELEASED);
					expect
						.soft(
							released.map((r) => r.entityId),
							"the release audit (none when the move does not happen)",
						)
						.toEqual(caseOf(spec) === 5 ? [] : [before.id]);
					expect
						.soft(
							await forbiddenDigitsInTasksAndAudit(d.db),
							"N or R in a task or audit payload",
						)
						.toEqual([]);
				});
			}
		});
	});

describe("HR-1: case 5 against the uniqueness of phone_e164", () => {
	test("HR-1 case 5, then a second line owner's call from N saves it confirmed too: both saves succeed, exactly one contact holds N as phone_e164 (A), A unchanged", async () => {
		const d = await createTestDeps();
		deps = d;
		const before = await setUpA(d, "unique", {
			raw: "other",
			raw_confirmed: true,
			e164_confirmed: true,
		});
		for (const n of [1, 2]) {
			const b = await lineOwnerCall(d, `unique-${n}`, false);
			await save("confirmed")(d, b.call_id, { phone_e164: LINE });
		}
		expect.soft(await contactRow(d.db, before.id), "A").toEqual(before);
		const holders = (await d.db.select().from(contacts)).filter(
			(c) => c.phoneE164 === LINE,
		);
		expect(holders.map((c) => c.id)).toEqual([before.id]);
	});
});
