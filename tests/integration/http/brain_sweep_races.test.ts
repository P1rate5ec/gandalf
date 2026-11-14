// Wave 2 task 13, coordinator's addition H: the idle sweep never closes a live call's action,
// including a call whose turn is in progress (its model call held at a gate) and a call being
// started at that moment (its spend-cap check held at a gate). Orphan closing runs in the same
// sweep and does close a dead call's action, so each proof also shows the sweep did its work.
// Gates are promises released by the test, never wall-clock waits.
import { afterEach, describe, expect, test, vi } from "vitest";
import type {
	LlmClient,
	LlmEvent,
	LlmRequest,
} from "../../../src/adapters/llm/port.js";
import { ScriptedLlmClient, say } from "../../../src/adapters/llm/scripted.js";
import {
	AGED_MS,
	actionOf,
	actionsOf,
	brainOn,
	callRow,
	FOLLOW_UP_TITLE,
	orphanCall,
	post,
	SAVE,
	tasksOf,
} from "./brain_restart_support.js";
import type { BrainFixture } from "./brain_support.js";
import { startCall } from "./brain_support.js";

/** A promise the test opens by hand, plus one that says the gated code reached it. */
function gate() {
	let open: () => void = () => {};
	let arrived: () => void = () => {};
	const opened = new Promise<void>((r) => {
		open = r;
	});
	const reached = new Promise<void>((r) => {
		arrived = r;
	});
	return { open, opened, arrived, reached };
}

const spend = vi.hoisted(() => ({
	hold: undefined as { arrived: () => void; opened: Promise<void> } | undefined,
}));
vi.mock("../../../src/services/spend_caps.js", async (importOriginal) => {
	const real =
		await importOriginal<
			typeof import("../../../src/services/spend_caps.js")
		>();
	return {
		...real,
		checkSpendCaps: async (...args: Parameters<typeof real.checkSpendCaps>) => {
			const hold = spend.hold;
			if (hold !== undefined) {
				spend.hold = undefined;
				hold.arrived();
				await hold.opened;
			}
			return real.checkSpendCaps(...args);
		},
	};
});

/** The model, with call number `at` (0-based) held until the gate opens. */
class GatedLlm implements LlmClient {
	private calls = 0;
	constructor(
		private readonly inner: ScriptedLlmClient,
		private readonly at: number,
		private readonly g: ReturnType<typeof gate>,
	) {}
	stream(request: LlmRequest, signal: AbortSignal): AsyncIterable<LlmEvent> {
		const n = this.calls++;
		if (n !== this.at) return this.inner.stream(request, signal);
		return this.held(request, signal);
	}
	private async *held(request: LlmRequest, signal: AbortSignal) {
		this.g.arrived();
		await this.g.opened;
		yield* this.inner.stream(request, signal);
	}
}

let fx: BrainFixture | undefined;
afterEach(async () => {
	await fx?.close();
	fx = undefined;
	spend.hold = undefined;
});

/** Y's booking was closed by the sweep, with its follow-up task. */
async function expectOrphanClosed(f: BrainFixture, y: string) {
	expect((await actionOf(f.deps, y, "book_appointment")).status).toBe(
		"expired",
	);
	expect((await tasksOf(f.deps, y)).map((t) => t.title)).toEqual([
		FOLLOW_UP_TITLE,
	]);
}

describe("H: the sweep never closes a live call's action", () => {
	test("a turn in progress: X's pending details stay proposed while the sweep closes orphan Y", async () => {
		const g = gate();
		// The greeting is spoken by code; model call 0 proposes, call 1 is the held turn.
		const inner = new ScriptedLlmClient([
			SAVE,
			{ events: say("Take your time.") },
		]);
		fx = await brainOn([], { llm: new GatedLlm(inner, 1, g) });
		const f = fx;
		const { callId: x } = await startCall(f.app, "pc-x");
		// The details are proposed (their read-back is not yet reported heard).
		const first = await post(f.app, `/v1/calls/${x}/input`, {
			kind: "speech",
			text: "I'm Ana Testfake, 416 555 0123.",
		});
		expect(first.statusCode).toBe(200);
		expect((await actionOf(f.deps, x, "save_caller_details")).status).toBe(
			"proposed",
		);
		const y = (await orphanCall(f.deps, "orphan-y")).callId;
		// X's next turn is now in progress: its model call is held at the gate.
		const turn = post(f.app, `/v1/calls/${x}/input`, {
			kind: "speech",
			text: "Hmm, one second.",
		});
		await g.reached;
		f.deps.clock.advance(AGED_MS); // ruling S: Y is quiet past idle_session_ms
		await f.app.brain.sweepIdle();
		// The sweep left X's action and call alone, and it did run (Y closed).
		expect((await actionOf(f.deps, x, "save_caller_details")).status).toBe(
			"proposed",
		);
		expect(await tasksOf(f.deps, x)).toEqual([]);
		await expectOrphanClosed(f, y);
		g.open();
		expect((await turn).statusCode).toBe(200);
		expect((await actionOf(f.deps, x, "save_caller_details")).status).toBe(
			"proposed",
		);
		expect((await callRow(f.deps, x))?.endedAt).toBeNull();
		expect(f.app.brain.activeCalls()).toBe(1);
	});

	test("a call being started: the sweep leaves its open row alone, and its later proposal survives the next sweep", async () => {
		fx = await brainOn([SAVE]);
		const f = fx;
		const y = (await orphanCall(f.deps, "orphan-y")).callId;
		const g = gate();
		spend.hold = { arrived: g.arrived, opened: g.opened };
		const starting = startCall(f.app, "pc-new");
		await g.reached; // the new call's row exists; the call is not yet registered live
		const opening = (await actionsOf(f.deps, y)).length; // Y has one action
		expect(opening).toBe(1);
		f.deps.clock.advance(AGED_MS); // ruling S: Y is quiet past idle_session_ms
		await f.app.brain.sweepIdle();
		await expectOrphanClosed(f, y);
		g.open();
		const { callId, res } = await starting;
		expect(res.statusCode).toBe(200);
		expect((await callRow(f.deps, callId))?.endedAt).toBeNull();
		expect(await tasksOf(f.deps, callId)).toEqual([]);
		// The started call works: its proposal is live and the next sweep leaves it.
		await post(f.app, `/v1/calls/${callId}/input`, {
			kind: "speech",
			text: "I'm Ana Testfake, 416 555 0123.",
		});
		expect((await actionOf(f.deps, callId, "save_caller_details")).status).toBe(
			"proposed",
		);
		await f.app.brain.sweepIdle();
		expect((await actionOf(f.deps, callId, "save_caller_details")).status).toBe(
			"proposed",
		);
		expect(await tasksOf(f.deps, callId)).toEqual([]);
	});
});
