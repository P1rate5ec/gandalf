/**
 * After hours the transfer is refused by code, whatever the model asks; an emergency is the one
 * exception. Unknown hours change nothing (the business may be open).
 */
import { afterEach, describe, expect, test } from "vitest";
import { CallHarness } from "./harness.js";

const TARGET = "+14165550177";
const config = (hours?: unknown) => ({
	locale: { timezone: "America/Toronto" },
	handoff: { transfer_target_e164: TARGET },
	...(hours === undefined ? {} : { hours }),
});
const MONDAY = { weekly: [{ day: 1, open: "08:00", close: "17:00" }] };
const OPEN = new Date("2030-01-07T15:00:00Z");
const CLOSED = new Date("2030-01-08T03:00:00Z");

let h: CallHarness | undefined;
afterEach(async () => {
	await h?.deps.close();
	h = undefined;
});

async function transfer(now: Date, hours?: unknown, reason = "caller_request") {
	h = await CallHarness.open({ config: config(hours) });
	h.deps.clock.set(now);
	return h.tool("transfer_to_human", { reason });
}

describe("transfer_to_human by hours", () => {
	test("open: the transfer goes ahead", async () => {
		expect(await transfer(OPEN, MONDAY)).toMatchObject({
			status: "ok",
			code: "transferring",
		});
	});

	test("closed: refused by code, a callback is offered, no transfer effect", async () => {
		for (const reason of ["caller_request", "urgent", "dissatisfied"]) {
			const result = await transfer(CLOSED, MONDAY, reason);
			expect(result).toMatchObject({
				status: "unavailable",
				code: "after_hours",
				effects: [{ type: "caller_asked_for_human" }],
			});
			expect(result.speak).toContain("closed right now");
			expect(result.speak).toContain("call you back");
			expect(JSON.stringify(result)).not.toContain(TARGET);
			await h?.deps.close();
		}
		h = undefined;
	});

	test("closed but the call is an emergency: the transfer goes ahead", async () => {
		h = await CallHarness.open({ config: config(MONDAY) });
		h.deps.clock.set(CLOSED);
		await h.tool("report_urgent_situation", { summary: "Gas smell." });
		expect(
			await h.tool("transfer_to_human", { reason: "urgent" }),
		).toMatchObject({ status: "ok", code: "transferring" });
	});

	test("unknown hours: as before", async () => {
		expect(await transfer(CLOSED)).toMatchObject({
			status: "ok",
			code: "transferring",
		});
	});
});
