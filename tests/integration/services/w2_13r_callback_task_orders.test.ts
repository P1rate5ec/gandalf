// Rebuild of task 13c (D-024, D-053), OP-10 (finding F1). The owner task "A request did not go
// through on the call" (written by the registry when a confirmed commit does not go through,
// src/tools/registry.ts, `kind: "callback"`, `match: "kind_and_title"`) is never overwritten by
// a later callback task written with the default match (kind only). The four writers, each driven
// through its real code:
//   1. request_callback (the public tool, through the registry);
//   2. callbackIfCaptured (src/receptionist/model_turn.ts), on a real session core of the call;
//   3. saveFallbackCapture (src/receptionist/fallback_flow.ts), on a real session core whose
//      fallback machine took a name;
//   4. replaySpool (src/services/spool_replay.ts), a record for the same call.
// After any order of the follow-up and a writer, the owner sees both: the follow-up task with its
// title and its body (the tool and the outcome), and the writer's own task with its own title and
// body. Every order of each pair is pinned, plus a writer called again after the follow-up (an
// update of its own task) and all five writes in one call. Today the follow-up written first is
// overwritten (title and body) by the next default-match write (OP-10a, OP-10d); the reverse orders
// (OP-10b) and a writer repeated after the follow-up (OP-10c) pass today and are regression pins
// (OP-10c only because the writer's own row is found first: the kind-only lookup has no order).
// Since D-027 (EC-3) the replay writer cannot write before the follow-up (OP-10b drops it); its
// repeat after the follow-up is proven by a real sequence instead (OP-10c, replay).
// Tasks are found by title, not kind: the fix may give the follow-up a kind of its own.
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { ScriptedLlmClient } from "../../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { calls } from "../../../src/db/schema.js";
import { parseEmergencyLexicon } from "../../../src/domain/safety/index.js";
import { saveFallbackCapture } from "../../../src/receptionist/fallback_flow.js";
import { callbackIfCaptured } from "../../../src/receptionist/model_turn.js";
import { SessionCore } from "../../../src/receptionist/session_core.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import { OUTCOME } from "../../../src/tools/outcome_lines.js";
import { requestCallbackTool } from "../../../src/tools/public/request_callback.js";
import { CallHarness } from "../tools/harness.js";
import {
	FOLLOW_UP_TITLE,
	probeRegistry,
	proposeHeard,
} from "./action_commit_support.js";
import { START } from "./support.js";
import { ListingSpool, NAME, PHONE, tasksOfCall } from "./w2_13r_support.js";

type Writer = "request_callback" | "model_turn" | "fallback" | "replay";
const WRITERS: readonly Writer[] = [
	"request_callback",
	"model_turn",
	"fallback",
	"replay",
];
/** The writers that can write before the follow-up on a live call (D-027, EC-3; see OP-10b). */
const LIVE_WRITERS: readonly Writer[] = WRITERS.filter((w) => w !== "replay");

/** The title and a body fragment each writer's own task carries. */
const OWN: Record<Writer, { title: string; body: string }> = {
	request_callback: {
		title: "Callback requested",
		body: "Fix the porch light",
	},
	model_turn: {
		title: "Callback: call closed (limit reached)",
		body: "The call was closed before the caller's need was fully handled.",
	},
	fallback: {
		title: "Callback requested (assistant fallback)",
		body: "Details were taken by the fallback script",
	},
	replay: {
		title: "Callback (recovered from outage)",
		body: "Captured during an outage",
	},
};

let opened: CallHarness[] = [];
afterEach(async () => {
	for (const harness of opened) await harness.deps.close();
	opened = [];
});

async function open(): Promise<CallHarness> {
	const harness = await CallHarness.open({
		registry: probeRegistry({ mode: "non_ok" }, [requestCallbackTool]),
	});
	opened.push(harness);
	return harness;
}

/** A real session core bound to the harness's call (the call row the harness started). */
function coreFor(h: CallHarness): SessionCore {
	const lexicon = parseEmergencyLexicon(
		readFileSync(
			new URL("../../../references/emergency_lexicon.yaml", import.meta.url),
			"utf8",
		),
	);
	if (!lexicon.ok) throw new Error(lexicon.error.message);
	const core = new SessionCore(
		{
			services: h.deps,
			llm: new ScriptedLlmClient([]),
			registry: h.registry,
			lexicon: lexicon.value,
			spool: new ListingSpool([]),
			monotonic_ms: () => 0,
			llm_timeout_ms: 2_000,
			reply_judge: new ScriptedReplyJudge([]),
			reply_judge_timeout_ms: 1_500,
		},
		{
			provider: "sim",
			provider_call_id: "call-1",
			from_e164: h.from,
			to_e164: null,
			is_simulated: true,
		},
	);
	core.callId = h.callId;
	core.substantiveSpeech = true;
	return core;
}

/** The registry's follow-up: a heard proposal the caller agrees to whose commit does not go through. */
async function followUp(h: CallHarness): Promise<void> {
	const id = await proposeHeard(h, "probe_commit", {});
	const result = await h.confirm(id);
	expect(result.speak).toBe(OUTCOME.not_completed);
}

async function write(h: CallHarness, writer: Writer): Promise<void> {
	switch (writer) {
		case "request_callback": {
			const result = await h.tool("request_callback", {
				reason: OWN.request_callback.body,
				preferred_time_text: "after five",
			});
			expect(result.status).toBe("ok");
			return;
		}
		case "model_turn":
			await callbackIfCaptured(coreFor(h), "limit reached", true);
			return;
		case "fallback": {
			const core = coreFor(h);
			core.mode = "fallback";
			core.llmFailureKind = "unavailable";
			core.fallback.handle({ kind: "speech", text: `my name is ${NAME}` });
			await saveFallbackCapture(core);
			return;
		}
		case "replay": {
			const record: SpoolRecord = {
				spool_id: "00000000-0000-4000-8000-00000000b101",
				recorded_at: START.toISOString(),
				call: {
					provider: "sim",
					provider_call_id: "call-1",
					from_e164: PHONE,
					to_e164: null,
				},
				captured: { name: NAME },
				turns: [{ role: "caller", text: "please call me back" }],
				reason: "database_unavailable",
				simulated: true,
			};
			const report = await replaySpool(new ListingSpool([record]), h.deps);
			expect(report.failed).toEqual([]);
			return;
		}
	}
}

/** Both tasks are there, each with its own title and body. */
async function expectBoth(
	h: CallHarness,
	writers: readonly Writer[],
): Promise<void> {
	const all = await tasksOfCall(h.deps.db, h.callId);
	const follow = all.filter((t) => t.title === FOLLOW_UP_TITLE);
	expect(
		follow,
		`the follow-up survives: ${JSON.stringify(all.map((t) => t.title))}`,
	).toHaveLength(1);
	expect(follow[0]?.body).toContain("Tool: probe_commit");
	expect(follow[0]?.body).toContain("Outcome: error/probe_failed");
	for (const writer of writers) {
		const own = all.filter((t) => t.title === OWN[writer].title);
		expect(own, `${writer}'s own task`).toHaveLength(1);
		expect(own[0]?.body).toContain(OWN[writer].body);
	}
}

describe("OP-10 (F1): the follow-up task is never overwritten by a default-match callback write", () => {
	test.each(WRITERS)(
		"OP-10a: the follow-up first, then %s: both tasks, each with its details",
		async (writer) => {
			const h = await open();
			await followUp(h);
			await write(h, writer);
			await expectBoth(h, [writer]);
		},
	);

	// D-027 (EC-3): a proposal on an ended call is refused, and the replay writer ends the call it
	// imports, so "the replay writer first, then the follow-up" cannot happen in any real sequence
	// (the follow-up is written only when a confirmed commit fails on a live call). That order is
	// dropped for the replay writer; the order that can happen is proven below (OP-10c, replay).
	test.each(LIVE_WRITERS)(
		"OP-10b (regression pin): %s first, then the follow-up: both tasks, each with its details",
		async (writer) => {
			const h = await open();
			await write(h, writer);
			await followUp(h);
			await expectBoth(h, [writer]);
		},
	);

	test.each(LIVE_WRITERS)(
		"OP-10c (regression pin): %s, then the follow-up, then the same writer again: it updates its own task, never the follow-up",
		async (writer) => {
			const h = await open();
			await write(h, writer);
			await followUp(h);
			await write(h, writer);
			await expectBoth(h, [writer]);
		},
	);

	// The replay writer's repeat, by a sequence that can really happen: the follow-up is written on
	// the live call before the outage; then two sessions of that call each spool a record with a
	// spool_id of its own (the brain restarted during the outage and the call resumed spooled);
	// replay imports both, so the replay writer writes twice (the second write updates its own
	// task) and ends the call. Neither task overwrites the other.
	test("OP-10c (regression pin): replay, the real sequence: the follow-up on the live call, then two spooled sessions of the call imported: the replay writer updates its own task, never the follow-up", async () => {
		const h = await open();
		await followUp(h);
		const [before] = await h.deps.db
			.select()
			.from(calls)
			.where(eq(calls.id, h.callId));
		expect(
			before?.endedAt,
			"the follow-up was written on a live call",
		).toBeNull();
		const session = (n: number, text: string): SpoolRecord => ({
			spool_id: `00000000-0000-4000-8000-00000000b10${n}`,
			recorded_at: START.toISOString(),
			call: {
				provider: "sim",
				provider_call_id: "call-1",
				from_e164: PHONE,
				to_e164: null,
			},
			captured: { name: NAME },
			turns: [{ role: "caller", text }],
			reason: "database_unavailable",
			simulated: true,
		});
		const report = await replaySpool(
			new ListingSpool([
				session(1, "please call me back"),
				session(2, "it is about the porch light"),
			]),
			h.deps,
		);
		expect(report.failed).toEqual([]);
		expect(report.imported, "the replay writer wrote twice").toBe(2);
		const [after] = await h.deps.db
			.select()
			.from(calls)
			.where(eq(calls.id, h.callId));
		expect(after?.endedAt, "the replay ended the call").not.toBeNull();
		await expectBoth(h, ["replay"]);
	});

	test("OP-10d: all five writes in one call, the follow-up first: every task is there with its details", async () => {
		const h = await open();
		await followUp(h);
		for (const writer of WRITERS) await write(h, writer);
		await expectBoth(h, WRITERS);
	});
});
