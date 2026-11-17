// Task 15 rebuild (D-027), EC-8 second half (carried from task 13c): when a session's end() fails,
// the brain does not delete the session in a way that loses what it captured. Today `finalize`
// deletes the live entry in `finally` even when end() rejects and remembers no tombstone, so a
// retried `/end` goes to `endWithoutSession` (the services), which knows nothing of a call held
// only in memory: with the database down it answers 503 and the capture is never spooled.
//
// The failure is injected at the session factory (the module's public export): the session the
// brain creates fails its first end() and behaves normally afterwards. The call runs in spool mode
// from the start (the database is down), so the caller's words exist only in the session.
import { afterEach, expect, test, vi } from "vitest";
import { ScriptedLlmClient } from "../../../src/adapters/llm/scripted.js";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import type * as CallSessionModule from "../../../src/receptionist/call_session.js";
import { createFailingTestDatabase } from "../../support/failing_db.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import {
	AUTH,
	type BrainFixture,
	createBrainFixture,
	startCall,
} from "./brain_support.js";

const failEnd = vi.hoisted(() => ({ times: 0 }));
vi.mock("../../../src/receptionist/call_session.js", async (importActual) => {
	const actual = await importActual<typeof CallSessionModule>();
	return {
		...actual,
		createCallSession: (
			...args: Parameters<typeof actual.createCallSession>
		) => {
			const session = actual.createCallSession(...args);
			const realEnd = session.end.bind(session);
			session.end = (reason) => {
				if (failEnd.times > 0) {
					failEnd.times -= 1;
					return Promise.reject(new Error("injected end failure"));
				}
				return realEnd(reason);
			};
			return session;
		},
	};
});

const NAME = "Zorbo Testcaller";

let fx: BrainFixture | undefined;
let base: TestDeps | undefined;
let failing: Awaited<ReturnType<typeof createFailingTestDatabase>> | undefined;
afterEach(async () => {
	failEnd.times = 0;
	failing?.goUp();
	await fx?.close();
	await base?.close();
	await failing?.close();
	fx = undefined;
	base = undefined;
	failing = undefined;
});

test("EC-8f: an end() that fails keeps the session: a retried /end ends it through the session and spools what it captured", async () => {
	failing = await createFailingTestDatabase();
	base = await createTestDeps();
	fx = await createBrainFixture({
		llm: new ScriptedLlmClient([]),
		services: { ...base, db: failing.db },
	});
	const app = fx.app;
	const post = (url: string, payload: object) =>
		app.inject({ method: "POST", url, headers: AUTH, payload });
	failing.goDown();
	const { callId, res } = await startCall(app, "end-fails-1");
	expect(res.statusCode).toBe(200); // spool mode: the brain issued the handle
	const said = await post(`/v1/calls/${callId}/input`, {
		kind: "speech",
		text: NAME,
	});
	expect(said.statusCode).toBe(200);
	failEnd.times = 1;
	const first = await post(`/v1/calls/${callId}/end`, {
		reason: "caller_hangup",
	});
	expect(first.statusCode).not.toBe(200); // setup guard: the injected failure reached /end
	const again = await post(`/v1/calls/${callId}/end`, {
		reason: "caller_hangup",
	});
	expect(again.statusCode).toBe(200);
	expect(again.json()).not.toHaveProperty("session_lost");
	const { records } = await new FileLeadSpool(fx.spoolDir).readPending();
	const callerWords = records.flatMap((r) =>
		r.turns.filter((t) => t.role === "caller").map((t) => t.text),
	);
	expect(callerWords).toContain(NAME);
});
