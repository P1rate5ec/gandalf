// Task 15 round 2. Two groups of regression pins for the dialogue loop after the end of a call.
//
// EC-15 (found while merging the kernel branch's model edge): a call that ends while the turn's
// first model attempt is in flight gets no retry, whatever that attempt returns: a model failure,
// an unusable response, an empty reply. No second model request, no fallback line, nothing
// emitted. The merge added the guard (`!core.ended` in the retry condition of `modelRounds`);
// nothing pinned it. A control shows the same failure IS retried while the call is open, so the
// pin is not vacuous. These pass today (regression pins).
//
// EC-16 (surviving mutations, the review's "two ended checks ... each of which covers for the
// other"): each check of `core.ended` in `modelRounds` gets a case where it is the only defence.
// - before each tool call: the call ends during the first of two tool calls of one model round;
//   the second never runs;
// - before each further model round: the call ends during the only tool call of a round; no
//   further model request is made;
// - after the model round returns (the pair): the call ends while the model answers; none of the
//   tool calls it returned runs.
// The check right after the model round returns is, for every input, equivalent to the check
// before the first tool call (both settle the same tool calls and end the turn the same way), so
// removing it ALONE changes no behaviour: an equivalent mutant (see the report). These pass today.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import {
	type LlmClient,
	LlmError,
	type LlmEvent,
	type LlmRequest,
	LlmUnusableResponse,
} from "../../../src/adapters/llm/port.js";
import { say } from "../../../src/adapters/llm/scripted.js";
import { auditEvents, callTurns, leads } from "../../../src/db/schema.js";
import { LINES } from "../../../src/receptionist/lines.js";
import type { OutputEvent } from "../../../src/receptionist/types.js";
import { until } from "../../support/until.js";
import { collect, type Harness, tools } from "./support.js";
import { background, gate } from "./w2_15r_support.js";
import { heldRegistry, openRound2Session } from "./w2_15r2_support.js";

const CA = { locale: { default_country: "CA" } };

let h: Harness | undefined;
let opens: (() => void)[] = [];
afterEach(async () => {
	for (const open of opens) open();
	opens = [];
	await h?.close();
	h = undefined;
});

type Outcome = "failure" | "unusable" | "empty";

/** A model whose first call is held at a gate and then ends as `outcome`; later calls speak. */
class FirstAttemptHeld implements LlmClient {
	readonly requests: LlmRequest[] = [];
	reached = false;
	constructor(
		private readonly outcome: Outcome,
		private readonly held: Promise<void>,
	) {}
	stream(request: LlmRequest): AsyncIterable<LlmEvent> {
		this.requests.push(structuredClone(request));
		const first = this.requests.length === 1;
		const self = this;
		return (async function* (): AsyncGenerator<LlmEvent> {
			if (!first) {
				yield* say("Second attempt.");
				return;
			}
			self.reached = true;
			await self.held;
			if (self.outcome === "failure")
				throw new LlmError("unavailable", "scripted unavailable failure");
			if (self.outcome === "unusable")
				throw new LlmUnusableResponse("stream_incomplete");
			yield { type: "done" };
		})();
	}
}

async function callIdOf(harness: Harness): Promise<string> {
	return harness.session.callId;
}

async function fallbackTrace(harness: Harness) {
	const callId = await callIdOf(harness);
	const audits = (
		await harness.db
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.callId, callId))
	).map((a) => a.action);
	const spoken = (
		await harness.db
			.select()
			.from(callTurns)
			.where(eq(callTurns.callId, callId))
	)
		.filter((t) => t.role === "assistant")
		.map((t) => t.text);
	return {
		fallbackAudit: audits.includes("llm_fallback_entered"),
		fallbackLine: spoken.some((t) => t.includes(LINES.llm_fallback_apology)),
	};
}

async function heldTurn(outcome: Outcome) {
	const g = gate();
	opens.push(g.open);
	const llm = new FirstAttemptHeld(outcome, g.wait);
	h = await openRound2Session({ config: CA, llm });
	await collect(h.session.greet());
	const turn = background(
		h.session.handleInput({ kind: "speech", text: "Do you build decks?" }),
	);
	await until(() => llm.reached || turn.done);
	if (!llm.reached) throw new Error("precondition: no model call in flight");
	return { harness: h, llm, turn, open: g.open };
}

describe("EC-15: a call that ends during the first model attempt gets no retry", () => {
	test.each(["failure", "unusable", "empty"] as const)(
		"EC-15 (regression pin): the first attempt ends as %s after the end: no second request, no fallback line, nothing emitted",
		async (outcome) => {
			const { harness, llm, turn, open } = await heldTurn(outcome);
			await harness.session.end("caller_hangup");
			open();
			await turn.finished;
			expect(turn.error).toBeUndefined();
			expect(llm.requests, "no second model request").toHaveLength(1);
			expect(turn.events, "nothing emitted after the end").toEqual([]);
			expect(await fallbackTrace(harness)).toEqual({
				fallbackAudit: false,
				fallbackLine: false,
			});
		},
	);

	test("EC-15 control: with the call still open, the same failed first attempt IS retried", async () => {
		const { llm, turn, open } = await heldTurn("failure");
		open();
		await turn.finished;
		expect(llm.requests).toHaveLength(2);
		expect(
			turn.events.filter((e: OutputEvent) => e.type === "say"),
		).not.toEqual([]);
	});
});

describe("EC-16: each ended check of the dialogue loop is the only defence somewhere", () => {
	async function leadRows(harness: Harness) {
		return harness.db
			.select()
			.from(leads)
			.where(eq(leads.callId, harness.session.callId));
	}

	test("EC-16a (regression pin): the call ends during the first of two tool calls of one round: the second tool call does not run", async () => {
		const held = heldRegistry("execute", "get_business_info");
		opens.push(held.release);
		h = await openRound2Session({
			config: CA,
			registry: held.registry,
			steps: [
				tools(
					{ id: "g1", name: "get_business_info", args: { topic: "hours" } },
					{
						id: "l1",
						name: "create_lead",
						args: { kind: "construction", job_type: "deck" },
					},
				),
				{ events: say("Anything else?") },
			],
		});
		await collect(h.session.greet());
		const turn = background(
			h.session.handleInput({ kind: "speech", text: "I need a deck fixed." }),
		);
		await until(() => held.reached() || turn.done);
		expect(held.reached(), "precondition: the first tool call is held").toBe(
			true,
		);
		await h.session.end("caller_hangup");
		held.release();
		await turn.finished;
		expect(held.executed, "only the first tool call ran").toEqual([
			"get_business_info",
		]);
		expect(await leadRows(h)).toEqual([]);
		expect(h.scripted.requests).toHaveLength(1);
		expect(turn.events).toEqual([]);
	});

	test("EC-16b (regression pin): the call ends during the only tool call of a round: no further model round is requested", async () => {
		const held = heldRegistry("execute", "get_business_info");
		opens.push(held.release);
		h = await openRound2Session({
			config: CA,
			registry: held.registry,
			steps: [
				tools({
					id: "g1",
					name: "get_business_info",
					args: { topic: "hours" },
				}),
				{ events: say("We are open nine to five.") },
			],
		});
		await collect(h.session.greet());
		const turn = background(
			h.session.handleInput({
				kind: "speech",
				text: "What are your hours?",
			}),
		);
		await until(() => held.reached() || turn.done);
		expect(held.reached()).toBe(true);
		await h.session.end("caller_hangup");
		held.release();
		await turn.finished;
		expect(h.scripted.requests, "no model round after the end").toHaveLength(1);
		expect(turn.events).toEqual([]);
	});

	test("EC-16c (regression pin): the call ends while the model answers: none of the tool calls it returned runs", async () => {
		const held = heldRegistry("execute");
		opens.push(held.release);
		const g = gate();
		opens.push(g.open);
		const llm = new HeldRound(g.wait);
		h = await openRound2Session({ config: CA, llm, registry: held.registry });
		await collect(h.session.greet());
		const turn = background(
			h.session.handleInput({ kind: "speech", text: "I need a deck fixed." }),
		);
		await until(() => llm.reached || turn.done);
		await h.session.end("caller_hangup");
		g.open();
		await turn.finished;
		expect(held.executed, "no tool call ran").toEqual([]);
		expect(await leadRows(h)).toEqual([]);
		expect(llm.requests).toHaveLength(1);
	});
});

/** A model whose first call is held, then returns two tool calls; later calls speak. */
class HeldRound implements LlmClient {
	readonly requests: LlmRequest[] = [];
	reached = false;
	constructor(private readonly held: Promise<void>) {}
	stream(request: LlmRequest): AsyncIterable<LlmEvent> {
		this.requests.push(structuredClone(request));
		const first = this.requests.length === 1;
		const self = this;
		return (async function* (): AsyncGenerator<LlmEvent> {
			if (!first) {
				yield* say("Anything else?");
				return;
			}
			self.reached = true;
			await self.held;
			yield {
				type: "tool_call",
				id: "g1",
				name: "get_business_info",
				arguments: { topic: "hours" },
			};
			yield {
				type: "tool_call",
				id: "l1",
				name: "create_lead",
				arguments: { kind: "construction", job_type: "deck" },
			};
			yield { type: "done" };
		})();
	}
}
