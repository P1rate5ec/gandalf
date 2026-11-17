// OP-28b: regression pins for the superseding rule (spool_lines.ts `supersedes`, round 3 ER-8),
// mutations that survived the final review of round 3:
// - the exact match first: an earlier turn equal to a later one is matched to it before any
//   redaction check, so a more redacted later turn stays free for the earlier turn it redacts
//   (a greedy match in order, without the exact pass, answers "does not hold");
// - the exact match is exact: a later turn of the other role, or of other words, holds nothing;
// - the cap: past the comparison budget the answer is "does not hold" (both attempts are then
//   applied, each turn stored once), and below it the same shape is held.
import { describe, expect, test } from "vitest";
import type { SpoolRecord } from "../../../../src/adapters/spool/port.js";
import { supersedes } from "../../../../src/adapters/spool/spool_lines.js";
import { CARD_REDACTION_MARK } from "../../../../src/domain/safety/index.js";

const M = CARD_REDACTION_MARK;
type Turn = SpoolRecord["turns"][number];

function attempt(n: number, turns: Turn[]): SpoolRecord {
	return {
		spool_id: "00000000-0000-4000-8000-000000004281",
		recorded_at: "2030-01-07T15:00:00.000Z",
		call: {
			provider: "testvoice",
			provider_call_id: "pc-r4-sup",
			from_e164: null,
			to_e164: null,
		},
		captured: {},
		turns,
		reason: "database_unavailable",
		attempt: n,
	};
}

const caller = (text: string): Turn => ({ role: "caller", text });

/** Letters unique to k (below 676), so no later turn holds two earlier ones. */
const tag = (k: number) =>
	String.fromCharCode(97 + Math.floor(k / 26), 97 + (k % 26));

/** `count` earlier turns with a number, each held by a later turn in REVERSE order (worst case). */
function reversed(count: number): [SpoolRecord, SpoolRecord] {
	const earlier = Array.from({ length: count }, (_, k) =>
		caller(`item ${tag(k)} ${5000 + k}`),
	);
	const later = [...earlier]
		.reverse()
		.map((t) => caller(t.text.replace(/\d+$/, M)));
	return [attempt(1, earlier), attempt(2, later)];
}

describe("OP-28b: the superseding rule's exact match and cap", () => {
	test("OP-28b regression pin: exact matches are taken first, so a redacted later turn stays free for the turn it redacts", () => {
		const earlier = attempt(1, [
			caller("call me at 555 0101"),
			caller(`call me at ${M}`),
		]);
		const later = attempt(2, [
			caller(`call me at ${M}`),
			caller("call me at 555 0101"),
		]);
		expect(supersedes(later, earlier)).toBe(true);
	});

	test("OP-28b regression pin: a later turn of the other role, or of other words, holds nothing", () => {
		const earlier = attempt(1, [caller("the roof leaks")]);
		expect(
			supersedes(
				attempt(2, [{ role: "assistant", text: "the roof leaks" }]),
				earlier,
			),
		).toBe(false);
		expect(supersedes(attempt(2, [caller("the roof leaks!")]), earlier)).toBe(
			false,
		);
		expect(supersedes(attempt(2, [caller("the roof leaks")]), earlier)).toBe(
			true,
		);
	});

	test("OP-28b regression pin, the cap: 100 turns held in reverse order supersede; 250 (past the comparison budget) do not", () => {
		const [small1, small2] = reversed(100);
		expect(supersedes(small2, small1), "below the cap").toBe(true);
		const [big1, big2] = reversed(250);
		expect(supersedes(big2, big1), "past the cap: not held").toBe(false);
	});
});
