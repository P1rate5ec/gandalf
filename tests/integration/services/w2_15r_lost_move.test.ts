// Caller ID is not authority (2026-11-22). The public reschedule tool no longer
// proposes a move, so the lost-slot race on that tool cannot happen on a call.
// The appointment the caller already booked stays booked.
import { afterEach, describe, expect, test } from "vitest";
import { appointments } from "../../../src/db/schema.js";
import { CallHarness } from "../tools/harness.js";
import { SCHEDULING_CONFIG } from "./support.js";

const BOOKED = "2030-01-08T15:00:00.000Z";
const MOVE_TO = "2030-01-08T16:00:00.000Z";

let opened: CallHarness[] = [];
afterEach(async () => {
	for (const harness of opened) await harness.deps.close();
	opened = [];
});

describe("a caller cannot move an appointment from the call", () => {
	test("reschedule files a team task and leaves the booking where it is", async () => {
		const h = await CallHarness.open({ config: SCHEDULING_CONFIG });
		opened.push(h);
		await h.saveContact();
		const booked = await h.proposeAndConfirm("book_appointment", {
			starts_at: BOOKED,
			purpose: "deck estimate",
		});
		expect(booked.status).toBe("ok");
		const asked = await h.tool("reschedule_appointment", {
			appointment_id: "not-an-authority",
			new_starts_at: MOVE_TO,
		});
		expect(asked).toMatchObject({
			status: "ok",
			code: "passed_to_team",
		});
		const rows = await h.deps.db.select().from(appointments);
		expect(rows.filter((row) => row.status === "booked")).toHaveLength(1);
		expect(rows[0]?.startsAt.toISOString()).toBe(BOOKED);
	});
});
