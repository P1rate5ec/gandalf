// N11 (wave 1, Task 4): pins the spoken-claims guard's attribution window at its edge.
// A caller's figure is echoable when at most three filler words sit between the
// attribution phrase and the figure; a fourth puts it outside the window. Lives outside
// the guard's own test files, which stay untouched (K-11).
import { expect, test } from "vitest";
import {
	FactLedger,
	guardSpokenClaims,
} from "../../src/domain/safety/index.js";

const ledger = () => {
	const l = new FactLedger();
	l.addFromCallerText("I can pay $900 for it");
	return l;
};

test("three filler words between attribution and the caller's figure are allowed", () => {
	expect(
		guardSpokenClaims("You said about roughly maybe $900.", ledger()),
	).toEqual({ ok: true });
	expect(guardSpokenClaims("You offered about $900.", ledger())).toEqual({
		ok: true,
	});
});

test("a fourth filler word puts the figure outside the attribution window", () => {
	expect(
		guardSpokenClaims("You said about roughly maybe only $900.", ledger()),
	).toEqual({
		ok: false,
		violations: [
			{ kind: "unattributed_caller_amount", raw: "$900", amount_cents: 90_000 },
		],
	});
	expect(
		guardSpokenClaims("You offered about roughly maybe just $900.", ledger())
			.ok,
	).toBe(false);
});
