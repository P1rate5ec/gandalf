// OP-32 (review GR-3, fixed with GR-2): card redaction is applied to every captured field at
// import: name, phone, email, address and need. A record carrying a full card in such a field
// stores no card digits in any table (contacts, job sites, tasks, audit), whether the record is
// the call's first import or a later attempt merged into a call that has no contact yet (a fix
// applied only when a call is replayed in one go is caught by the second). The rest of the record
// is still applied: the callback task is there.
// Today a full card goes unredacted into the task body (name, need, and the phone with a default
// country, as "Unparsed ..."), into the contact (phone without a default country, email) and into
// the job site (address).
import { afterEach, describe, expect, test } from "vitest";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { createTestDeps, START, type TestDeps } from "./support.js";
import { CARD, callByProviderId, ListingSpool } from "./w2_13r_support.js";
import { cardDigitsInDatabase } from "./w2_13r2_support.js";
import { CANADA, uuid } from "./w2_13r4_support.js";
import { tasksOf } from "./w2_13r5_support.js";

const DIGITS = () => CARD.replace(/\D/g, "");
type Captured = SpoolRecord["captured"];
/** Label, configuration, captured fields, and whether the merged attempt is a regression pin today. */
const FIELDS: [string, unknown, Captured, boolean][] = [
	["name", {}, { name: `Zorbo ${CARD}` }, true],
	["phone (shipped config)", {}, { phone: CARD }, false],
	["phone (a default country)", CANADA, { phone: CARD }, true],
	["email", {}, { email: `zorbo${DIGITS()}@example.com` }, false],
	["address", {}, { address: `${CARD} Roofline Road` }, false],
	["need", {}, { need_summary: `a new roof, my card is ${CARD}` }, true],
	[
		"every field at once",
		{},
		{
			name: `Zorbo ${CARD}`,
			phone: CARD,
			email: `zorbo${DIGITS()}@example.com`,
			address: `${CARD} Roofline Road`,
			need_summary: `a new roof, my card is ${CARD}`,
		},
		false,
	],
];

let deps: TestDeps | undefined;
afterEach(async () => {
	await deps?.close();
	deps = undefined;
});

function record(
	n: number,
	attempt: number,
	captured: Captured,
	turns: SpoolRecord["turns"],
): SpoolRecord {
	return {
		spool_id: uuid(0x5320 + n),
		attempt,
		recorded_at: START.toISOString(),
		call: {
			provider: "testvoice",
			provider_call_id: `pc-r5-fields-${n}`,
			from_e164: null,
			to_e164: null,
		},
		captured,
		turns,
		reason: "database_unavailable",
	};
}

async function replayed(d: TestDeps, r: SpoolRecord): Promise<void> {
	const report = await replaySpool(new ListingSpool([r]), d);
	expect(report.failed, "applied").toEqual([]);
}

describe("OP-32 (GR-3): every captured field is card-redacted at import", () => {
	FIELDS.forEach(([label, config, captured, mergePin], n) => {
		test(`OP-32 the first import, a full card in the captured ${label}: no card digit in any table; the callback task is there`, async () => {
			const d = await createTestDeps(config);
			deps = d;
			await replayed(
				d,
				record(n, 1, captured, [
					{ role: "caller", text: "please call me", row_id: uuid(0x5330 + n) },
				]),
			);
			expect.soft(await cardDigitsInDatabase(d.db)).toEqual([]);
			const call = await callByProviderId(d.db, `pc-r5-fields-${n}`);
			expect
				.soft(
					(await tasksOf(d.db)).filter(
						(t) => t.kind === "callback" && t.call_id === call.id,
					),
					"the callback task",
				)
				.toHaveLength(1);
		});

		test(`OP-32${mergePin ? " regression pin" : ""} a later attempt merged into the imported call (no contact yet), a full card in the captured ${label}: no card digit in any table`, async () => {
			const d = await createTestDeps(config);
			deps = d;
			const first = {
				role: "caller" as const,
				text: "please call me",
				row_id: uuid(0x5340 + n),
			};
			await replayed(d, record(n + 0x10, 1, {}, [first]));
			await replayed(
				d,
				record(n + 0x10, 2, captured, [
					first,
					{ role: "caller", text: "thanks", row_id: uuid(0x5350 + n) },
				]),
			);
			expect.soft(await cardDigitsInDatabase(d.db)).toEqual([]);
		});
	});
});
