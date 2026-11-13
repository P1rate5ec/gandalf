// Task 3c (CLAUDE.md invariant 7) over HTTP: a call whose greeting fails for a reason
// other than a database outage is answered and spoken to, never a 500 and silence.
import { afterEach, describe, expect, test, vi } from "vitest";
import { LINES } from "../../../src/receptionist/lines.js";
import type * as CallsModule from "../../../src/services/calls.js";
import { startCall } from "../../../src/services/calls.js";
import {
	AUTH,
	type BrainFixture,
	createBrainFixture,
	parseNdjson,
	startCall as startBrainCall,
} from "./brain_support.js";

// A pass-through by default; the test injects a one-time failure.
vi.mock("../../../src/services/calls.js", async (importActual) => {
	const actual = await importActual<typeof CallsModule>();
	return { ...actual, startCall: vi.fn(actual.startCall) };
});

const DISCLOSURE = "You're speaking with an automated AI assistant.";

let fx: BrainFixture | undefined;
afterEach(async () => {
	vi.mocked(startCall).mockReset();
	await fx?.close();
	fx = undefined;
});

describe("a greeting failure over HTTP (invariant 7, Task 3c)", () => {
	test("POST /v1/calls answers 200 and speaks when startCall fails for a non-outage reason", async () => {
		fx = await createBrainFixture();
		vi.mocked(startCall).mockRejectedValueOnce(
			new Error("relation exploded for +14165550101"),
		);
		const started = await startBrainCall(fx.app);
		expect(started.res.statusCode).toBe(200);
		expect(started.lines[0]).toMatchObject({ type: "call" });
		expect(
			started.lines.filter((l) => l.type === "say").map((l) => l.text),
		).toEqual([DISCLOSURE, LINES.spool_apology, LINES.fallback_ask_name]);
		expect(started.callId).not.toBe("");
		const input = await fx.app.inject({
			method: "POST",
			url: `/v1/calls/${started.callId}/input`,
			headers: AUTH,
			payload: { kind: "speech", text: "Ana Lima" },
		});
		expect(input.statusCode).toBe(200);
		expect(parseNdjson(input.body).at(-1)?.type).toBe("turn_end");
	});
});
