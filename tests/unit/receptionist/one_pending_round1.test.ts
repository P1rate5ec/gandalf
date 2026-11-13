// Wave 2 task 9, fix round 1 after review (brief sections I to L).
// I. A tool name the model made up never reaches an audit raw: a tool call refused after a
//    proposal is audited by name only when the name is a registered tool, otherwise by length.
// J. A stale proposal result (a reused tool-call id whose stored needs_confirmation result names
//    an action that is no longer the call's proposed one) is not read out, proposes nothing,
//    is refused to the model with proposal_not_open, and the loop carries on.
// K. emitPrompt fails closed when `text` does not start with `content`: no promptFor, no wait.
// L. A withdrawal clears readBackTurnId as well as readBackSpokenAt.
// Every personal value here is synthetic.
import { asc, eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import type { LlmRequest } from "../../../src/adapters/llm/port.js";
import { ScriptedLlmClient, say } from "../../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import { auditEvents } from "../../../src/db/schema.js";
import { SessionCore } from "../../../src/receptionist/session_core.js";
import { applySpokenReport } from "../../../src/receptionist/spoken_report.js";
import type { OutputEvent } from "../../../src/receptionist/types.js";
import { createPublicToolRegistry } from "../../../src/tools/public/index.js";
import {
	actionRow,
	audits,
	NAME_SENTENCE,
	type ProposingCall,
	proposedRows,
	proposingCall,
	report,
	saveDetails,
	WRAPPER,
} from "./one_pending_support.js";
import {
	auditOf,
	CALLER,
	collect,
	confirmLatest,
	type Harness,
	loadLexicon,
	MemorySpool,
	said,
	tools,
	turnIdOf,
} from "./support.js";

let pc: ProposingCall | undefined;
afterEach(async () => {
	await pc?.h.close();
	pc = undefined;
});

/** A made-up tool name carrying a synthetic person's name and number. */
const FREE_TEXT_NAME = "Zed Fakeperson 000 555 0199";
/** A synthetic person's name in snake_case: a valid-looking name, but no registered tool. */
const SNAKE_NAME = "zed_fakeperson";

const count = async (h: Harness, action: string) =>
	(await audits(h, action)).length;

/** The content of the newest tool message with this tool-use id in a model request. */
function toolMessageById(request: LlmRequest | undefined, id: string): unknown {
	const found = (request?.messages ?? []).filter(
		(m) => m.role === "tool" && m.tool_call_id === id,
	);
	const last = found.at(-1);
	if (last === undefined || last.role !== "tool")
		throw new Error(`no tool message for ${id} in the request`);
	return JSON.parse(last.content);
}

async function input(h: Harness, text: string): Promise<OutputEvent[]> {
	return collect(h.session.handleInput({ kind: "speech", text }));
}

describe("I. a refused tool call's made-up name never reaches an audit", () => {
	test("a free-text tool name after a proposal is audited by length only; its history entry is unchanged", async () => {
		pc = await proposingCall([
			tools(
				{
					id: "s1",
					name: "save_caller_details",
					args: { full_name: "Ana Lima", phone: "416 555 0101" },
				},
				{ id: "x1", name: FREE_TEXT_NAME, args: {} },
			),
			{ events: say("Okay.") },
		]);
		const { h } = pc;
		const all = JSON.stringify(await auditOf(h.db));
		expect(all).not.toContain(FREE_TEXT_NAME);
		expect(all).not.toContain("Fakeperson");
		expect(all).not.toContain("555 0199");
		const [refused] = await audits(h, "tool_call_refused");
		expect(refused?.data).toEqual({
			attempted_name_length: FREE_TEXT_NAME.length,
			code: "one_proposal_per_turn",
		});
		expect(refused?.data).not.toHaveProperty("tool_name");
		await input(h, "Hello?");
		expect(toolMessageById(h.scripted.requests[1], "x1")).toEqual({
			status: "refused",
			code: "one_proposal_per_turn",
		});
	});

	test("a snake_case name that is not a registered tool is audited by length, not by name", async () => {
		pc = await proposingCall([
			tools(
				{
					id: "s1",
					name: "save_caller_details",
					args: { full_name: "Ana Lima", phone: "416 555 0101" },
				},
				{ id: "x1", name: SNAKE_NAME, args: {} },
			),
		]);
		const { h } = pc;
		expect(JSON.stringify(await auditOf(h.db))).not.toContain(SNAKE_NAME);
		const [refused] = await audits(h, "tool_call_refused");
		expect(refused?.data).toEqual({
			attempted_name_length: SNAKE_NAME.length,
			code: "one_proposal_per_turn",
		});
	});

	test("a registered tool after a proposal is audited by its name and no length", async () => {
		pc = await proposingCall([
			tools(
				{
					id: "s1",
					name: "save_caller_details",
					args: { full_name: "Ana Lima", phone: "416 555 0101" },
				},
				{ id: "l1", name: "create_lead", args: {} },
			),
		]);
		const [refused] = await audits(pc.h, "tool_call_refused");
		expect(refused?.data).toEqual({
			tool_name: "create_lead",
			code: "one_proposal_per_turn",
		});
		expect(refused?.data).not.toHaveProperty("attempted_name_length");
	});
});

/** The entity of every reply_awaited audit, oldest first (J.6). */
async function awaitedEntities(h: Harness) {
	return (
		await h.db
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.action, "reply_awaited"))
			.orderBy(asc(auditEvents.id))
	).map((a) => ({ entity_type: a.entityType, entity_id: a.entityId }));
}

describe("J. a stale proposal result is not read out", () => {
	const OTHER = { full_name: "Bo Testfake", phone: "416 555 0177" };
	const reuse = tools(
		{
			id: "s1",
			name: "save_caller_details",
			args: { full_name: "Ana Lima", phone: "416 555 0101" },
		},
		{ id: "g1", name: "get_business_info", args: { topic: "hours" } },
	);

	/** Turn 3 reuses s1; checks what J requires of it. `requestsBefore` is the count before turn 3. */
	async function expectStaleRefused(
		h: Harness,
		staleContent: string,
		requestsBefore: number,
		/** Task 11: the read-back of the call's still-open action, repeated by code at the end. */
		openContent?: string,
		/** Task 13 (J.6): that open action's id, the entity of the one new reply_awaited. */
		openId?: string,
	) {
		const awaitedBefore = await count(h, "reply_awaited");
		const refusedBefore = await count(h, "tool_call_refused");
		const events = await input(h, "And what are your hours?");
		const all = said(events).join(" ");
		const repeated =
			openContent === undefined ? "" : ` ${openContent} ${WRAPPER}`;
		expect(all.endsWith(repeated)).toBe(true);
		const text = all.slice(0, all.length - repeated.length);
		// The old read-back and its question are not said.
		expect(text).not.toContain(NAME_SENTENCE);
		expect(text).not.toContain(staleContent);
		expect(text).not.toContain(WRAPPER);
		// Nothing was proposed: the later tool call ran and a further model round followed.
		expect(h.scripted.requests).toHaveLength(requestsBefore + 2);
		const next = h.scripted.requests[requestsBefore + 1];
		expect(toolMessageById(next, "s1")).toEqual({
			status: "refused",
			code: "proposal_not_open",
		});
		expect(toolMessageById(next, "g1")).toMatchObject({ status: "unknown" });
		expect(text).toContain("Anything else?");
		const refused = (await audits(h, "tool_call_refused")).slice(refusedBefore);
		expect(refused.map((r) => r.data)).toEqual([
			{ tool_name: "save_caller_details", code: "proposal_not_open" },
		]);
		// A full report of that turn makes nothing awaited, except the open action that code
		// repeated (task 11), never the stale one.
		expect(await report(h, turnIdOf(events), all, false)).toEqual({
			ok: true,
		});
		const awaited = (await audits(h, "reply_awaited")).slice(awaitedBefore);
		expect(awaited).toHaveLength(openContent === undefined ? 0 : 1);
		// J.6: the one wait is on the open action, never the stale one.
		if (openContent !== undefined)
			expect((await awaitedEntities(h)).slice(awaitedBefore)).toEqual([
				{ entity_type: "pending_action", entity_id: openId },
			]);
	}

	test("a reused id whose action was superseded: not read out, nothing proposed, proposal_not_open", async () => {
		pc = await proposingCall([
			saveDetails("s1"),
			tools({ id: "s2", name: "save_caller_details", args: OTHER }),
			reuse,
			{ events: say("Anything else?") },
		]);
		const { h, actionId, content } = pc;
		await input(h, "Sorry, it's Bo Testfake, 416 555 0177.");
		expect((await actionRow(h, actionId)).status).toBe("superseded"); // precondition
		const [open] = await proposedRows(h);
		expect(open?.id).toBeDefined();
		await expectStaleRefused(h, content, 2, open?.readBack, open?.id);
		// The newer proposal is untouched and is still the only one.
		expect((await proposedRows(h)).map((r) => r.id)).toEqual([open?.id]);
		expect((await actionRow(h, actionId)).status).toBe("superseded");
	});

	test("a reused id whose action was confirmed: not read out, nothing proposed, proposal_not_open", async () => {
		pc = await proposingCall([
			saveDetails("s1"),
			confirmLatest("c1"),
			{ events: say("Saved.") },
			reuse,
			{ events: say("Anything else?") },
		]);
		const { h, turnId, emitted, actionId, content } = pc;
		await report(h, turnId, emitted, false);
		await input(h, "Yes, that's right.");
		const resolved = await actionRow(h, actionId);
		expect(resolved.status).not.toBe("proposed"); // precondition: resolved
		await expectStaleRefused(h, content, 3);
		expect(await proposedRows(h)).toHaveLength(0);
		expect((await actionRow(h, actionId)).status).toBe(resolved.status);
	});

	test("control: a reused id whose action is still the call's proposed one is read out as the prompt", async () => {
		pc = await proposingCall([
			saveDetails("s1"),
			tools(
				{
					id: "s1",
					name: "save_caller_details",
					args: { full_name: "Ana Lima", phone: "416 555 0101" },
				},
				{ id: "g1", name: "get_business_info", args: { topic: "hours" } },
			),
		]);
		const { h, actionId, content } = pc;
		const events = await input(h, "Could you say that again?");
		const text = said(events).join(" ");
		expect(text).toBe(`${content} ${WRAPPER}`);
		expect(h.scripted.requests).toHaveLength(2); // the proposal ended the turn
		expect(await report(h, turnIdOf(events), text, false)).toEqual({
			ok: true,
		});
		const awaited = await audits(h, "reply_awaited");
		expect(awaited).toHaveLength(1);
		expect(await awaitedEntities(h)).toEqual([
			{ entity_type: "pending_action", entity_id: actionId },
		]);
		expect((await actionRow(h, actionId)).status).toBe("proposed");
		expect((await audits(h, "tool_call_refused")).map((r) => r.data)).toEqual([
			{ tool_name: "get_business_info", code: "one_proposal_per_turn" },
		]);
	});
});

/** A second core on the harness's database and call (the seam for emitPrompt's own input). */
function coreOn(h: Harness, callId: string): SessionCore {
	const core = new SessionCore(
		{
			services: h.services,
			llm: new ScriptedLlmClient([]),
			registry: createPublicToolRegistry(),
			lexicon: loadLexicon(),
			spool: new MemorySpool(),
			monotonic_ms: () => 0,
			llm_timeout_ms: 1_000,
			reply_judge: new ScriptedReplyJudge([]),
			reply_judge_timeout_ms: 1_000,
		},
		{
			provider: "sim",
			provider_call_id: "round1-core",
			from_e164: CALLER,
			to_e164: null,
			is_simulated: true,
		},
	);
	core.callId = callId;
	return core;
}

async function drain(events: AsyncIterable<OutputEvent>): Promise<string[]> {
	const out: string[] = [];
	for await (const event of events)
		if (event.type === "say") out.push(event.text);
	return out;
}

describe("K. emitPrompt checks its own input", () => {
	test("text that does not start with content: the sentences are said, promptFor is unset, a full report sets no wait", async () => {
		pc = await proposingCall([saveDetails()]);
		const { h, actionId, content } = pc;
		const core = coreOn(h, h.session.callId);
		const turn = core.beginTurn();
		const text = `Just to be sure. ${content} ${WRAPPER}`;
		const sentences = await drain(
			core.emitPrompt(turn, {
				action_id: actionId,
				content,
				text,
				source: "tool",
			}),
		);
		expect(sentences.join(" ")).toBe(text);
		expect(turn.texts.join(" ")).toBe(text);
		expect(turn.promptFor).toBeUndefined();
		await core.persistTurn(turn);
		expect(core.promptTurn).toBeUndefined();
		expect(
			await applySpokenReport(core, turn.id, { text, was_interrupted: false }),
		).toEqual({ ok: true });
		// The read-back was heard (it is inside the words), but nothing is awaited.
		expect((await actionRow(h, actionId)).readBackSpokenAt).not.toBeNull();
		expect(core.awaitingReplyFor).toBeUndefined();
		expect(await count(h, "reply_awaited")).toBe(0);
	});

	test("control: text that starts with content sets promptFor and a full report sets the wait", async () => {
		pc = await proposingCall([saveDetails()]);
		const { h, actionId, content } = pc;
		const core = coreOn(h, h.session.callId);
		const turn = core.beginTurn();
		const text = `${content} ${WRAPPER}`;
		await drain(
			core.emitPrompt(turn, {
				action_id: actionId,
				content,
				text,
				source: "tool",
			}),
		);
		expect(turn.promptFor?.action_id).toBe(actionId);
		await core.persistTurn(turn);
		await applySpokenReport(core, turn.id, { text, was_interrupted: false });
		expect(core.awaitingReplyFor).toBe(actionId);
		expect(await count(h, "reply_awaited")).toBe(1);
	});
});

describe("L. a withdrawal clears the hearing's turn too", () => {
	test("after a withdrawal the row's readBackTurnId is null as well as readBackSpokenAt", async () => {
		pc = await proposingCall([saveDetails()]);
		const { h, turnId, emitted, actionId } = pc;
		await report(h, turnId, emitted, false);
		const heard = await actionRow(h, actionId);
		expect(heard.readBackSpokenAt).not.toBeNull(); // precondition
		expect(heard.readBackTurnId).not.toBeNull();
		await report(h, turnId, NAME_SENTENCE, true);
		expect(await count(h, "read_back_spoken_withdrawn")).toBe(1);
		const row = await actionRow(h, actionId);
		expect(row.readBackSpokenAt).toBeNull();
		expect(row.readBackTurnId).toBeNull();
	});
});
