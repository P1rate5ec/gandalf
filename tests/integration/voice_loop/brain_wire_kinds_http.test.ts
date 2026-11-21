// Review VLR-5: the three things the brain can send that no other voice test passed through the
// transport client from a REAL brain app (buildBrainApp on loopback): its `error` line, a
// `voicemail` action and a `session_lost` summary. wire.ts is the client's own copy of the
// contract; this is where the copy meets what the brain really writes for these.
//
// How each is provoked:
// - the error line: `src/services/calls.js` is mocked as a pass-through and armed to throw once
//   in `appendTurn` for an assistant row, so the turn fails after it has spoken (as
//   tests/integration/http/brain_spoken_failures.test.ts does);
// - the voicemail action: NO code in the brain emits one today (`{ kind: "voicemail" }` exists
//   only in src/receptionist/types.ts). So the brain's own NDJSON writer is wrapped, and when
//   armed it is handed `voicemail` where the receptionist asked for `hangup`: the routes, the
//   writer and the client are real, the action's kind is substituted. This proves the client
//   reads the line the writer would write; it does not prove the brain ever sends it;
// - the lost session: a second app on the same database ends a call the first one started.
import { afterEach, describe, expect, test, vi } from "vitest";
import { ScriptedLlmClient, say } from "../../../src/adapters/llm/scripted.js";
import type * as NdjsonModule from "../../../src/http/brain/ndjson.js";
import type * as CallsModule from "../../../src/services/calls.js";
import { BrainStreamFailed } from "../../../src/voice_loop/robot_caller.js";
import {
	listen as hear,
	newHeard,
} from "../../../src/voice_loop/turn_listener.js";
import {
	type BrainFixture,
	createBrainFixture,
} from "../http/brain_support.js";
import { createTestDeps } from "../services/support.js";
import { modelFor } from "./scripted_brain.js";
import { CA, clientAt, drain, listenOn, rejection, turnOf } from "./support.js";

const inject = vi.hoisted(() => ({ assistantAppend: 0, voicemail: false }));
vi.mock("../../../src/services/calls.js", async (importActual) => {
	const actual = await importActual<typeof CallsModule>();
	return {
		...actual,
		appendTurn: async (...args: Parameters<typeof actual.appendTurn>) => {
			if (inject.assistantAppend > 0 && args[2].role === "assistant") {
				inject.assistantAppend -= 1;
				throw new Error("injected appendTurn failure");
			}
			return actual.appendTurn(...args);
		},
	};
});
vi.mock("../../../src/http/brain/ndjson.js", async (importActual) => {
	const actual = await importActual<typeof NdjsonModule>();
	const asVoicemail = (value: unknown): unknown => {
		const event = value as { type?: string; action?: { kind?: string } };
		return inject.voicemail &&
			event?.type === "action" &&
			event.action?.kind === "hangup"
			? { type: "action", action: { kind: "voicemail" } }
			: value;
	};
	return {
		...actual,
		ndjsonStream: (
			...[head, events, hooks]: Parameters<typeof actual.ndjsonStream>
		) =>
			actual.ndjsonStream(
				head,
				{
					next: async () => {
						const step = await events.next();
						return step.done === true
							? step
							: { done: false, value: asVoicemail(step.value) };
					},
					return: (value?: unknown) =>
						events.return?.(value) ??
						Promise.resolve({ done: true, value: undefined }),
				},
				hooks,
			),
	};
});

let fx: BrainFixture | undefined;
afterEach(async () => {
	inject.assistantAppend = 0;
	inject.voicemail = false;
	await fx?.close();
	fx = undefined;
});

async function greetedCall(llm: ScriptedLlmClient) {
	fx = await createBrainFixture({ llm, services: await createTestDeps(CA) });
	const client = clientAt(await listenOn(fx.app));
	const started = await client.startCall({
		provider: "robot",
		provider_call_id: "wire-kinds",
	});
	const greeting = turnOf(await drain(started.events));
	await client.spoken(started.call_id, {
		turn_id: greeting.id,
		text: greeting.text,
		was_interrupted: false,
	});
	return { fx, client, id: started.call_id };
}

describe("kinds of line the brain writes that the client must read (a real brain app)", () => {
	test("a turn that fails after it has spoken ends with the brain's error line, which the client reads and the listener turns into a failed turn, not a contract error", async () => {
		const { client, id } = await greetedCall(
			new ScriptedLlmClient([
				{ events: say("Sure thing.") },
				{ events: say("Okay.") },
			]),
		);
		inject.assistantAppend = 1;
		const events = await drain(
			await client.input(id, { kind: "speech", text: "I need a quote." }),
		);
		expect(inject.assistantAppend).toBe(0);
		expect(events.map((e) => e.type)).toEqual(["say", "error"]);
		expect(events.at(-1)).toEqual({ type: "error", code: "internal_error" });

		// The same through the listener: a failed turn, typed, with the listed code.
		inject.assistantAppend = 1;
		const heard = newHeard();
		const failure = await rejection(
			hear(await client.input(id, { kind: "speech", text: "Hello?" }), heard, {
				now: () => 0,
				sent: 0,
				carried_report: false,
				onEvent: () => {},
			}),
		);
		expect(failure).toBeInstanceOf(BrainStreamFailed);
		expect((failure as BrainStreamFailed).code).toBe("internal_error");
		expect(heard.turn?.says).toEqual(["Okay."]);
	});

	test("a voicemail action written by the brain's NDJSON writer is read as one, before the turn's end (the kind is substituted: no brain code emits it today)", async () => {
		const { client, id } = await greetedCall(modelFor("silence"));
		await drain(
			await client.input(id, {
				kind: "speech",
				text: "I need a quote for repainting my house.",
			}),
		);
		inject.voicemail = true;
		// Silence until the receptionist closes the call (it asks for a hang-up when it does).
		let closing: Awaited<ReturnType<typeof drain>> = [];
		for (let i = 0; i < 5 && !closing.some((e) => e.type === "action"); i++) {
			const last = turnOf(closing);
			if (last.id !== "")
				await client.spoken(id, {
					turn_id: last.id,
					text: last.text,
					was_interrupted: false,
				});
			closing = await drain(await client.input(id, { kind: "silence" }));
		}
		expect(closing.filter((e) => e.type === "action")).toEqual([
			{ type: "action", action: { kind: "voicemail" } },
		]);
		expect(closing.at(-1)?.type).toBe("turn_end");
		// Inside the brain it was a hang-up all along, and its summary says so.
		const summary = await client.end(id, "voicemail");
		expect(summary.end_reason).toBe("assistant_hangup");
	});

	test("a call ended on an app that no longer holds its session answers a summary with session_lost", async () => {
		const { fx: f, client, id } = await greetedCall(new ScriptedLlmClient([]));
		const second = clientAt(await listenOn(f.build()));
		const summary = await second.end(id, "provider_failure");
		expect(summary).toMatchObject({
			call_id: id,
			end_reason: "provider_failure",
			session_lost: true,
		});
		// The app that still holds the session answers without the flag.
		const { id: other } = await (async () => {
			const started = await client.startCall({
				provider: "robot",
				provider_call_id: "wire-kinds-2",
			});
			await drain(started.events);
			return { id: started.call_id };
		})();
		expect(await client.end(other, "caller_hangup")).not.toHaveProperty(
			"session_lost",
		);
	});
});
