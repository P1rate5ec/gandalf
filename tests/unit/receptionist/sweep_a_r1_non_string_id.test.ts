// Sweep A, fix round 1, ruling G4 (review finding SAR-4 and mutation M07, Low; the implementer's
// decision (a)). A tool-call id that is not a string is never converted and never throws: no
// trap or conversion of it runs; the id the history records is the empty string; the registry
// refuses the call `invalid_call`; the turn does not throw; the call stays in normal mode and the
// model's next answer is spoken (what the review observed; the implementation record's "the call
// goes to the fallback" is wrong and is corrected by the implementer). These hold today: every
// test is a PIN, each shown red under the mutation "the id is coerced with `String()`" in
// `toolCallOf` (src/receptionist/model_tool_call.ts).
import { afterEach, describe, expect, test } from "vitest";
import type { LlmEvent } from "../../../src/adapters/llm/port.js";
import { say } from "../../../src/adapters/llm/scripted.js";
import { toolInvocations } from "../../../src/db/schema.js";
import {
	hostileCases,
	resetTouched,
	touched,
} from "../../support/sweep_a_hostile_names.js";
import { coreOf } from "./confirmation_flow_support.js";
import { collect, type Harness, openSession } from "./support.js";
import { ANSWER, carries, entriesFor, speak } from "./sweep_a_r1_support.js";

const TOOL = "get_business_info";
const REFUSED = JSON.stringify({ status: "refused", code: "invalid_call" });

const IDS = hostileCases([
	"a Proxy whose every trap throws",
	"an object whose conversions all throw",
	"a symbol carrying caller text",
	"a number",
]);

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

function withId(id: unknown): LlmEvent {
	return {
		type: "tool_call",
		id: id as string,
		name: TOOL,
		arguments: { topic: "hours" },
	};
}

async function run(events: LlmEvent[]) {
	resetTouched();
	h = await openSession({ steps: [{ events }, { events: say(ANSWER) }] });
	await collect(h.session.greet());
	const out = await speak(h, "What are your hours?");
	return { harness: h, out };
}

describe("G4: a tool-call id that is not a string, alone in the round", () => {
	test.each(IDS)(
		"PIN id $label: no trap or conversion runs; the tool never runs; the turn does not throw; normal mode; the model's next answer is spoken",
		async ({ make }) => {
			const { harness, out } = await run([withId(make())]);
			expect(touched).toEqual([]);
			// No invocation is claimed: the call was refused before it could run.
			expect(await harness.db.select().from(toolInvocations)).toEqual([]);
			expect(out).toEqual({ threw: false, said: ANSWER });
			expect(harness.scripted.requests).toHaveLength(2);
			expect(coreOf(harness).mode).toBe("normal");
		},
	);

	test.each(IDS)(
		'PIN id $label: the history records the id as "" and the registry refused the call invalid_call',
		async ({ make }) => {
			const { harness } = await run([withId(make())]);
			const sent = harness.scripted.requests[1]?.messages ?? [];
			const { calls, results } = entriesFor(sent, "");
			expect(calls.map((c) => c.name)).toEqual([TOOL]);
			expect(
				results.map((r) => ({ name: r.name, content: r.content })),
			).toEqual([{ name: TOOL, content: REFUSED }]);
			expect(carries(JSON.stringify(sent))).toBe(false);
		},
	);
});

describe("G4: two tool-call ids that are not strings in one round", () => {
	test('PIN a Proxy id and a number id: no throw, both recorded as "", both refused invalid_call, the next answer is spoken', async () => {
		const [proxy, number] = hostileCases([
			"a Proxy whose every trap throws",
			"a number",
		]);
		const { harness, out } = await run([
			withId(proxy?.make()),
			withId(number?.make()),
		]);
		expect(touched).toEqual([]);
		expect(out).toEqual({ threw: false, said: ANSWER });
		expect(coreOf(harness).mode).toBe("normal");
		const sent = harness.scripted.requests[1]?.messages ?? [];
		const { calls, results } = entriesFor(sent, "");
		expect(calls).toHaveLength(2);
		expect(results.map((r) => r.content)).toEqual([REFUSED, REFUSED]);
	});
});
