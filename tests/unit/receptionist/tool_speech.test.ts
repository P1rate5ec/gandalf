// Task 4 (K-02): a tool's words are spoken by the server (`speak`), the model is told what
// the caller already heard, and no `say` or `speak` field ever reaches the model.
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";
import { say } from "../../../src/adapters/llm/scripted.js";
import type { OutputEvent } from "../../../src/receptionist/types.js";
import { PUBLIC_TOOL_DEFINITIONS } from "../../../src/tools/public/index.js";
import {
	defineTool,
	type SessionEffect,
	ToolRegistry,
} from "../../../src/tools/registry.js";
import {
	auditActions,
	collect,
	type Harness,
	openSession,
	said,
	toolMessageOf,
	tools,
	turnIdOf,
} from "./support.js";

const HOURS = "We are open nine to five. Weekends are closed.";

/** A read-only test tool that returns a fixed `speak` (and optional effects). */
function registryWith(speak: string, effects?: SessionEffect[]): ToolRegistry {
	const testTool = defineTool({
		name: "test_tool",
		scope: "public",
		description: "A test tool that speaks a fixed line.",
		args: z.strictObject({}),
		tier: 0,
		async execute() {
			return {
				status: "ok",
				speak,
				...(effects !== undefined ? { effects } : {}),
			};
		},
	});
	return new ToolRegistry("public", [...PUBLIC_TOOL_DEFINITIONS, testTool]);
}

const callTestTool = tools({ id: "t1", name: "test_tool", args: {} });

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

async function firstTurn(harness: Harness): Promise<OutputEvent[]> {
	await collect(harness.session.greet());
	return collect(
		harness.session.handleInput({ kind: "speech", text: "When are you open?" }),
	);
}

describe("tool speech (K-02)", () => {
	test("a tool's speak is emitted by the server, sentence by sentence", async () => {
		h = await openSession({
			registry: registryWith(HOURS),
			steps: [callTestTool, { events: say("") }],
		});
		const events = await firstTurn(h);
		expect(said(events)).toEqual([
			"We are open nine to five.",
			"Weekends are closed.",
		]);
	});

	test("the model gets a note of what was spoken and never a say or speak field", async () => {
		h = await openSession({
			registry: registryWith(HOURS),
			steps: [callTestTool, { events: say("") }],
		});
		await firstTurn(h);
		const msg = JSON.parse(toolMessageOf(h.scripted.requests[1], "test_tool"));
		expect(msg.spoken_to_caller_by_system).toBe(HOURS);
		expect(msg).not.toHaveProperty("say");
		expect(msg).not.toHaveProperty("speak");
	});

	test("tool speak is not passed through the guard as a whole", async () => {
		// The test tool returns no data, so the ledger holds no amount at all.
		h = await openSession({
			registry: registryWith("That comes to $1,234.00."),
			steps: [callTestTool, { events: say("") }],
		});
		const events = await firstTurn(h);
		expect(said(events)).toContain("That comes to $1,234.00.");
		expect(await auditActions(h)).not.toContain("guard_blocked");
	});

	test("an interrupted report cuts a tool's spoken segment to the words heard", async () => {
		h = await openSession({
			registry: registryWith(HOURS),
			steps: [callTestTool, { events: say("") }, { events: say("Okay.") }],
		});
		const events = await firstTurn(h);
		await h.session.noteSpoken(turnIdOf(events), {
			text: "We are open nine to five.",
			was_interrupted: true,
		});
		await collect(h.session.handleInput({ kind: "speech", text: "Thanks." }));
		const msg = JSON.parse(toolMessageOf(h.scripted.requests[2], "test_tool"));
		expect(msg.spoken_to_caller_by_system).toBe("We are open nine to five.");
		expect(msg.heard_in_full).toBe(false);
	});

	test("the emergency script is spoken through speak", async () => {
		h = await openSession({
			steps: [
				tools({
					id: "u1",
					name: "report_urgent_situation",
					args: { summary: "Caller reports a problem at the house" },
				}),
				{ events: say("") },
			],
		});
		await collect(h.session.greet());
		const events = await collect(
			h.session.handleInput({
				kind: "speech",
				text: "Something is wrong at my house, please help.",
			}),
		);
		const config = h.config;
		expect(said(events).join(" ")).toContain(config.emergency.script_text);
		// Spoken once: by the tool's speak, not also by a separate effect.
		expect(
			said(events).join(" ").split(config.emergency.script_text),
		).toHaveLength(2);
		expect(
			JSON.parse(
				toolMessageOf(h.scripted.requests[1], "report_urgent_situation"),
			).spoken_to_caller_by_system,
		).toBe(config.emergency.script_text);
	});

	test("a tool's speak is spoken before its effect is applied: an end_call result still says its words", async () => {
		h = await openSession({
			registry: registryWith("Thanks for calling. Goodbye.", [
				{ type: "end_call", reason: "conversation_complete" },
			]),
			steps: [callTestTool],
		});
		const events = await firstTurn(h);
		expect(said(events)).toEqual(["Thanks for calling.", "Goodbye."]);
		const lastSay = events.findLastIndex((e) => e.type === "say");
		const hangup = events.findIndex(
			(e) => e.type === "action" && e.action.kind === "hangup",
		);
		expect(hangup).toBeGreaterThan(lastSay);
		// The effect ended the turn: the model was not called again.
		expect(h.scripted.requests).toHaveLength(1);
		const summary = await h.session.end("caller_hangup");
		expect(summary.end_reason).toBe("assistant_hangup");
	});
});
