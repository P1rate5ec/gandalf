// Task 13b Part F (review focus d): a real call cannot claim to be simulated. The HTTP start
// path takes `provider` from the transport and always opens a real (not simulated) call, so a
// call that names the simulator's, the seed's or the chat's provider still counts toward the
// caps and is still capped.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { auditEvents, calls } from "../../../src/db/schema.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import {
	type BrainFixture,
	createBrainFixture,
	startCall,
} from "./brain_support.js";

const GREETING_CAPPED = [
	"You're speaking with an automated AI assistant.",
	"Thanks for calling.",
	"I can take a message so the team can call you back.",
	"Could I have your name, please?",
];

let fixture: BrainFixture | undefined;
let services: TestDeps | undefined;
afterEach(async () => {
	await fixture?.close();
	await services?.close();
	fixture = undefined;
	services = undefined;
});

describe("the HTTP start path cannot opt a call out of the caps (Task 13b Part F)", () => {
	test.each(["sim", "demo", "chat"])(
		"three calls with provider %s from one number: the third is capped",
		async (provider) => {
			services = await createTestDeps({
				limits: { max_calls_per_number_per_day: 2 },
			});
			fixture = await createBrainFixture({ services });
			const { app, deps } = fixture;
			await startCall(app, `${provider}-1`, { provider });
			await startCall(app, `${provider}-2`, { provider });
			const third = await startCall(app, `${provider}-3`, { provider });
			expect(third.res.statusCode).toBe(200);
			expect(
				third.lines.filter((l) => l.type === "say").map((l) => l.text),
			).toEqual(GREETING_CAPPED);
			const rows = await deps.db
				.select()
				.from(calls)
				.where(eq(calls.provider, provider));
			expect(rows).toHaveLength(3);
			for (const row of rows) expect(row.isSimulated).toBe(false);
			const capped = await deps.db
				.select()
				.from(auditEvents)
				.where(eq(auditEvents.action, "spend_cap_reached"));
			expect(capped.map((a) => a.data)).toEqual([
				{ cap: "per_number", calls_from_number: 2, calls_total: 2 },
			]);
		},
	);
});
