// OP-22 (re-review ER-8): a later spool attempt supersedes an earlier one only if it holds the
// earlier's turns, allowing for redaction. A later attempt that holds fewer or different turns
// never causes the earlier one's words to be marked applied and removed unseen: both are applied
// and every turn is stored exactly once. Adopted from the reviewer's probe er_outage.test.ts
// (ER-O3: a hand-made attempt 2 with no turns removed attempt 1's turns). A later attempt that
// holds the earlier's turns with a card redacted and a withdrawn phone still supersedes it (pin).
import { afterEach, describe, expect, test } from "vitest";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { CARD_REDACTION_MARK } from "../../../src/domain/safety/index.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { createTestDeps, START, type TestDeps } from "./support.js";
import {
	callByProviderId,
	linesOf,
	spoolDir,
	storedPairs,
} from "./w2_13r_support.js";
import {
	cardDigitsInDatabase,
	FIRST_GROUP,
	ONES,
	rowsHolding,
} from "./w2_13r2_support.js";

let deps: TestDeps | undefined;
let tmp: ReturnType<typeof spoolDir> | undefined;
afterEach(async () => {
	await deps?.close();
	deps = undefined;
	tmp?.remove();
	tmp = undefined;
});

const NAME_TURN = { role: "caller" as const, text: "Zorbo here" };
const NEED_TURN = { role: "caller" as const, text: "the roof leaks" };

function rec(over: Partial<SpoolRecord>): SpoolRecord {
	return {
		spool_id: "00000000-0000-4000-8000-0000000000d1",
		recorded_at: START.toISOString(),
		call: {
			provider: "testvoice",
			provider_call_id: "pc-sup",
			from_e164: null,
			to_e164: null,
		},
		captured: { name: "Zorbo Testcaller" },
		turns: [NAME_TURN, NEED_TURN],
		reason: "database_unavailable",
		...over,
	};
}

/** Both lines in a real spool file, replayed three times; every turn of both, stored once. */
async function expectBothApplied(
	earlier: SpoolRecord,
	later: SpoolRecord,
): Promise<void> {
	tmp = spoolDir("w2-13r3-op22-");
	const d = await createTestDeps();
	deps = d;
	const spool = new FileLeadSpool(tmp.dir);
	await spool.append(earlier);
	await spool.append(later);
	for (let run = 0; run < 3; run++)
		expect((await replaySpool(spool, d)).failed).toEqual([]);
	const call = await callByProviderId(d.db, "pc-sup");
	const stored = await storedPairs(d.db, call.id);
	const expected = [
		...new Set(
			[...earlier.turns, ...later.turns].map((t) => `${t.role}: ${t.text}`),
		),
	];
	for (const turn of expected)
		expect(
			stored.filter((s) => s === turn),
			`stored exactly once: ${turn}`,
		).toHaveLength(1);
	expect([...stored].sort()).toEqual([...expected].sort());
	expect(linesOf(tmp.file), "both lines applied and removed").toEqual([]);
}

describe("OP-22 (ER-8): a later attempt supersedes only when it holds the earlier's turns", () => {
	test("OP-22a attempt 2 holds no turns: attempt 1's words are applied too, each turn once", async () => {
		await expectBothApplied(
			rec({ attempt: 1 }),
			rec({ attempt: 2, captured: {}, turns: [] }),
		);
	});

	test("OP-22b attempt 2 holds fewer turns: the one it lacks is still stored, each turn once", async () => {
		await expectBothApplied(
			rec({ attempt: 1 }),
			rec({ attempt: 2, turns: [NAME_TURN] }),
		);
	});

	test("OP-22c attempt 2 holds different turns: attempt 1's and attempt 2's are all stored, each once", async () => {
		await expectBothApplied(
			rec({ attempt: 1 }),
			rec({
				attempt: 2,
				turns: [{ role: "caller", text: "and the gutter too" }],
			}),
		);
	});

	test("OP-22d regression pin: attempt 2 holds attempt 1's turns with the card redacted and the phone withdrawn: it supersedes, and the withdrawn digits reach no store", async () => {
		tmp = spoolDir("w2-13r3-op22d-");
		const d = await createTestDeps();
		deps = d;
		const twelve = [FIRST_GROUP, ONES, ONES].join(" ");
		const earlier = rec({
			attempt: 1,
			captured: { name: "Zorbo Testcaller", phone: twelve.replace(/ /g, "") },
			turns: [NAME_TURN, { role: "caller", text: twelve }],
		});
		const later = rec({
			attempt: 2,
			captured: { name: "Zorbo Testcaller" },
			turns: [
				NAME_TURN,
				{ role: "caller", text: CARD_REDACTION_MARK },
				{ role: "caller", text: CARD_REDACTION_MARK },
			],
		});
		const spool = new FileLeadSpool(tmp.dir);
		await spool.append(earlier);
		await spool.append(later);
		const report = await replaySpool(spool, d);
		expect(report.failed).toEqual([]);
		expect(linesOf(tmp.file), "one run applies and removes both").toEqual([]);
		expect(await cardDigitsInDatabase(d.db)).toEqual([]);
		expect(await rowsHolding(d.db, "Zorbo here")).toHaveLength(1);
		for (let run = 0; run < 2; run++) await replaySpool(spool, d);
		expect(await cardDigitsInDatabase(d.db)).toEqual([]);
	});
});
