// P6b-1 fix round 1, BLOCKER (invariant 7, never lose the lead). bf972a3 made transfer_to_human
// answer `transfer_in_progress` while the call's latest `transfer_requested` row says
// `transferring` and no `transfer_failed` row followed it. That row commits inside the tool, before
// the carrier gets the transfer action. When the turn is cut (the caller talks over the handoff
// line, or the turn is cut while its row is written), settleCutTurn drops the transfer action and
// restores awaitingTransfer, so the transfer never reaches the carrier; today nothing records
// that, and every later transfer_to_human on the call is answered "I'm already connecting you"
// with nothing transferring.
//
// Pinned here: after a cut transfer, a later transfer_to_human on the same call transfers (the
// carrier gets the transfer action) or ends in the controlled fallback (a callback offer or
// task); it is never answered in-progress for a transfer the carrier was never handed. Guard (passes
// today, must keep passing): two transfer_to_human calls in ONE model response give one transfer.
// Fictional data only: 555-01xx numbers.
import { afterEach, describe, expect, it } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import { tasks } from "../../../src/db/schema.js";
import type { OutputEvent } from "../../../src/receptionist/types.js";
import {
	actions,
	auditOf,
	collect,
	type Harness,
	openSession,
	said,
	tools,
} from "./support.js";

const TARGET = "+14165550188";
const CONFIG = { handoff: { transfer_target_e164: TARGET } };
const HANDOFF_LINE = "I'll connect you with someone now.";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

/** Plenty of plain model answers after the scripted tool steps, so no turn runs out of script. */
const fillers = Array.from({ length: 6 }, () => ({ events: say("Okay.") }));

function transferCall(id: string) {
	return tools({
		id,
		name: "transfer_to_human",
		args: { reason: "caller_request" },
	});
}

/** The codes transfer_to_human returned, in order (the registry's tool_executed audit rows). */
async function transferCodes(harness: Harness): Promise<unknown[]> {
	return (await auditOf(harness.db))
		.filter(
			(a) =>
				a.action === "tool_executed" &&
				(a.data as { tool_name?: unknown }).tool_name === "transfer_to_human",
		)
		.map((a) => (a.data as { code?: unknown }).code);
}

type CutWhere = "over the handoff line" | "while its row is written";

/**
 * Runs one caller turn whose model asks for a transfer, and cuts it: either the caller talks over
 * the handoff line (the abort lands as that sentence goes out), or the abort lands at the next id
 * the session draws after that sentence (the assistant turn row's id, inside persistTurn).
 */
async function cutTransferTurn(
	harness: Harness,
	where: CutWhere,
): Promise<OutputEvent[]> {
	const controller = new AbortController();
	let armed = false;
	if (where === "while its row is written") {
		const ids = harness.services.ids;
		const uuid = ids.uuid.bind(ids);
		ids.uuid = () => {
			if (armed && !controller.signal.aborted) controller.abort();
			return uuid();
		};
	}
	const out: OutputEvent[] = [];
	for await (const event of harness.session.handleInput(
		{ kind: "speech", text: "can I talk to a person please" },
		controller.signal,
	)) {
		out.push(event);
		if (event.type === "say" && event.text === HANDOFF_LINE) {
			if (where === "over the handoff line") controller.abort();
			else armed = true;
		}
	}
	return out;
}

describe("a transfer whose turn was cut never blocks the next transfer request", () => {
	for (const where of [
		"over the handoff line",
		"while its row is written",
	] as const) {
		it(`cut ${where}: a later transfer_to_human on the call transfers or ends in the fallback, never 'already connecting'`, async () => {
			h = await openSession({
				config: CONFIG,
				steps: [transferCall("t-first"), transferCall("t-again"), ...fillers],
			});
			await collect(h.session.greet());

			const cut = await cutTransferTurn(h, where);
			// Setup check: the cut turn handed the carrier nothing (BR-1), the tool did run.
			expect(actions(cut), "the cut turn's actions").not.toContain("transfer");
			expect(await transferCodes(h)).toEqual(["transferring"]);

			const later = await collect(
				h.session.handleInput({
					kind: "speech",
					text: "hello? I still want to talk to someone",
				}),
			);
			const codes = await transferCodes(h);
			expect(codes, "the later transfer_to_human's code").toHaveLength(2);
			// The transfer the carrier was never handed is not "in progress".
			expect(codes[1]).not.toBe("transfer_in_progress");
			expect(said(later).join(" ")).not.toMatch(/already connecting/i);

			const transferred = later.filter(
				(e) => e.type === "action" && e.action.kind === "transfer",
			);
			if (transferred.length > 0) {
				expect(transferred).toEqual([
					{ type: "action", action: { kind: "transfer", target_e164: TARGET } },
				]);
			} else {
				// The controlled fallback: the caller is offered a callback, or one is queued.
				const callbacks = (await h.db.select().from(tasks)).filter(
					(t) => t.kind === "callback",
				);
				const offered = /call you back/i.test(said(later).join(" "));
				expect(
					callbacks.length > 0 || offered,
					"no transfer: a callback is offered or queued",
				).toBe(true);
			}
		});
	}
});

describe("guard: one model response asking twice gives one transfer", () => {
	it("two transfer_to_human calls in ONE model response: one transfer action, one transferring request", async () => {
		h = await openSession({
			config: CONFIG,
			steps: [
				tools(
					{
						id: "t-one",
						name: "transfer_to_human",
						args: { reason: "caller_request" },
					},
					{
						id: "t-two",
						name: "transfer_to_human",
						args: { reason: "caller_request" },
					},
				),
				...fillers,
			],
		});
		await collect(h.session.greet());
		const events = await collect(
			h.session.handleInput({ kind: "speech", text: "a person please" }),
		);
		expect(
			events.filter((e) => e.type === "action" && e.action.kind === "transfer"),
		).toEqual([
			{ type: "action", action: { kind: "transfer", target_e164: TARGET } },
		]);
		const transferring = (await auditOf(h.db)).filter(
			(a) =>
				a.action === "transfer_requested" &&
				(a.data as { outcome?: unknown }).outcome === "transferring",
		);
		expect(transferring).toHaveLength(1);
		expect(said(events).filter((s) => s === HANDOFF_LINE)).toHaveLength(1);
	});
});
