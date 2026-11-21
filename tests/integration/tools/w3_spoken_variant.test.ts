// Wave 3 task 3a (plan, "Spoken lines", Variants): `spokenVariant` picks the main line on the
// first use and the next variant on each repeat, from this call's own tool history and from
// nothing else. No stored record of a customer can change the words.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	claimInvocation,
	completeInvocation,
} from "../../../src/services/tool_invocations.js";
import { spokenVariant } from "../../../src/tools/spoken_variant.js";
import { CallHarness } from "./harness.js";

const LINES = ["main", "second", "last"] as const;
const TOOL = "cancel_appointment";

let h: CallHarness;
let serial = 0;
beforeEach(async () => {
	h = await CallHarness.open();
	serial = 0;
});
afterEach(async () => {
	await h.deps.close();
});

/** One stored invocation of `tool_name`; `done: false` leaves it in flight (no result yet). */
async function invocation(
	call: CallHarness,
	tool_name: string,
	done: boolean | "refused" | "error" = true,
): Promise<void> {
	serial++;
	const claim = await claimInvocation(call.deps, {
		call_id: call.callId,
		tool_call_id: `v-${serial}`,
		tool_name,
		args: {},
	});
	if (!claim.claimed) throw new Error("invocation: not claimed");
	if (done === false) return;
	const status = done === true ? "ok" : done;
	await completeInvocation(call.deps, claim.id, {
		status,
		result: { status },
	});
}

const variant = async (
	call: CallHarness = h,
	lines: readonly string[] = LINES,
) => spokenVariant(await call.ctx(), TOOL, lines);

describe("W3 3a: spokenVariant", () => {
	// Kills: an off-by-one start (the first use speaking a variant).
	test("the first use speaks the main line", async () => {
		expect(await variant()).toBe("main");
	});

	// Kills: a count that stops at one variant, and an index past the end of the list.
	test("each repeat speaks the next line and stays on the last", async () => {
		const heard: string[] = [];
		for (let n = 0; n < 5; n++) {
			heard.push(await variant());
			await invocation(h, TOOL);
		}
		expect(heard).toEqual(["main", "second", "last", "last", "last"]);
	});

	// Kills: the invocation in flight counted as an earlier use (the first request would already
	// speak the variant, since the registry claims the row before the tool runs).
	test("the invocation in flight is not counted", async () => {
		await invocation(h, TOOL, false);
		expect(await variant()).toBe("main");
		await invocation(h, TOOL, true);
		await invocation(h, TOOL, false);
		expect(await variant()).toBe("second");
	});

	// Kills: only successful invocations counted (a refused or failed earlier call was still heard).
	test("an earlier invocation that holds any result counts, whatever its status", async () => {
		await invocation(h, TOOL, "refused");
		await invocation(h, TOOL, "error");
		expect(await variant()).toBe("last");
	});

	// Kills: a count over every tool of the call.
	test("another tool's invocations are not counted", async () => {
		await invocation(h, "reschedule_appointment");
		await invocation(h, "get_business_info");
		expect(await variant()).toBe("main");
	});

	// Kills: a count over the caller's earlier calls (a stored record deciding the words).
	test("another call's invocations are not counted", async () => {
		await invocation(h, TOOL);
		await invocation(h, TOOL);
		const later = await h.otherCall("call-2", h.from);
		expect(await variant(later)).toBe("main");
		expect(await variant(h)).toBe("last");
	});

	// Kills: an out-of-range read on a list with no variant.
	test("a list of one line always speaks it", async () => {
		await invocation(h, TOOL);
		await invocation(h, TOOL);
		expect(await variant(h, ["only"])).toBe("only");
	});
});
