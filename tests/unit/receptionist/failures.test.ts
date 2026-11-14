import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import {
	type LlmClient,
	LlmError,
	type LlmEvent,
} from "../../../src/adapters/llm/port.js";
import { say } from "../../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import { contacts, tasks } from "../../../src/db/schema.js";
import { expectPresent } from "../../support/narrow.js";
import {
	actions,
	auditOf,
	CALLER,
	collect,
	type Harness,
	openSession,
	said,
} from "./support.js";

const CA = { locale: { default_country: "CA" } };

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

describe("model failure (R-13)", () => {
	it("one failure is retried and the call continues normally", async () => {
		h = await openSession({
			steps: [{ error: "rate_limit" }, { events: say("Happy to help.") }],
		});
		await collect(h.session.greet());
		const events = await collect(
			h.session.handleInput({ kind: "speech", text: "hi" }),
		);
		expect(said(events)).toEqual(["Happy to help."]);
		expect((await auditOf(h.db)).map((a) => a.action)).not.toContain(
			"llm_fallback_entered",
		);
	});

	it("timeout, retry, timeout: fallback mode collects name and keyed-in number and creates a callback task", async () => {
		h = await openSession({
			config: CA,
			from: null,
			steps: [{ error: "timeout" }, { error: "timeout" }],
		});
		await collect(h.session.greet());
		const first = await collect(
			h.session.handleInput({ kind: "speech", text: "I need a roof repair" }),
		);
		expect(said(first)).toEqual([
			"I'm sorry, I'm having some trouble on my end, but I can still take a message.",
			"Could I have your name, please?",
		]);
		const fallbackAudit = (await auditOf(h.db)).find(
			(a) => a.action === "llm_fallback_entered",
		);
		expect(fallbackAudit?.data).toMatchObject({ error_kind: "timeout" });
		const second = await collect(
			h.session.handleInput({ kind: "speech", text: "My name is Ana Lima." }),
		);
		expect(said(second)[0]).toMatch(/best number/);
		expect(actions(second)).toEqual(["collect_dtmf"]);
		const third = await collect(
			h.session.handleInput({ kind: "dtmf", digits: "4165550199#" }),
		);
		expect(said(third)[0]).toBe(
			"I have 4 1 6, 5 5 5, 0 1 9 9. Is that right? Say yes or press 1, or say no or press 2.",
		);
		const fourth = await collect(
			h.session.handleInput({ kind: "dtmf", digits: "1" }),
		);
		expect(said(fourth)).toEqual([
			"Thank you. Someone from the team will call you back. Goodbye.",
		]);
		expect(actions(fourth)).toEqual(["hangup"]);
		expect(h.scripted.requests).toHaveLength(2);
		const [contact] = await h.db.select().from(contacts);
		expect(contact?.phoneE164).toBe("+14165550199");
		expect(expectPresent(contact).phoneVerifiedAt).not.toBeNull();
		expect(contact?.fullName).toBe("Ana Lima");
		expect(contact?.nameVerifiedAt).toBeNull();
		const callback = await h.db
			.select()
			.from(tasks)
			.where(eq(tasks.kind, "callback"));
		expect(callback).toHaveLength(1);
		const summary = await h.session.end("caller_hangup");
		expect(summary.end_reason).toBe("assistant_hangup");
	});

	it("a real timeout aborts the stream, is retried once, then falls back", async () => {
		h = await openSession({
			llm_timeout_ms: 20,
			steps: [
				{
					delay_ms: 500,
					// biome-ignore lint/suspicious/noThenProperty: the scripted step shape is fixed by the adapter
					then: { events: say("too late") },
				},
				{
					delay_ms: 500,
					// biome-ignore lint/suspicious/noThenProperty: the scripted step shape is fixed by the adapter
					then: { events: say("too late") },
				},
			],
		});
		await collect(h.session.greet());
		const events = await collect(
			h.session.handleInput({ kind: "speech", text: "hi" }),
		);
		expect(said(events).join(" ")).not.toContain("too late");
		expect(said(events)[0]).toMatch(/trouble on my end/);
		expect(h.scripted.requests).toHaveLength(2);
	});

	it("offers the caller ID in fallback and accepts yes", async () => {
		h = await openSession({
			config: CA,
			steps: [{ error: "unavailable" }, { error: "unavailable" }],
		});
		await collect(h.session.greet());
		await collect(
			h.session.handleInput({ kind: "speech", text: "hello there friend" }),
		);
		const name = await collect(
			h.session.handleInput({ kind: "speech", text: "Ana" }),
		);
		expect(said(name)[0]).toMatch(/number you're calling from/);
		const yes = await collect(
			h.session.handleInput({ kind: "speech", text: "yes" }),
		);
		expect(actions(yes)).toEqual(["hangup"]);
		const [contact] = await h.db.select().from(contacts);
		expect(contact?.phoneE164).toBe(CALLER);
	});

	it("a failure after partial speech goes straight to fallback without a retry", async () => {
		let callsMade = 0;
		const partial: LlmClient = {
			stream(): AsyncIterable<LlmEvent> {
				callsMade++;
				return (async function* () {
					yield { type: "text_delta", text: "We can help with that. And " };
					throw new LlmError("unavailable", "dropped");
				})();
			},
		};
		h = await openSession({});
		// A session on the same services with a model that drops mid-sentence.
		const { createCallSession } = await import(
			"../../../src/receptionist/call_session.js"
		);
		const { createPublicToolRegistry } = await import(
			"../../../src/tools/public/index.js"
		);
		const { loadLexicon, MemorySpool } = await import("./support.js");
		const s = createCallSession(
			{
				services: h.services,
				llm: partial,
				registry: createPublicToolRegistry(),
				lexicon: loadLexicon(),
				spool: new MemorySpool(),
				monotonic_ms: () => 0,
				llm_timeout_ms: 1000,
				reply_judge: new ScriptedReplyJudge([]),
				reply_judge_timeout_ms: 1_500,
			},
			{
				provider: "sim",
				provider_call_id: "partial-2",
				from_e164: null,
				to_e164: null,
				is_simulated: true,
			},
		);
		await collect(s.greet());
		const events = await collect(s.handleInput({ kind: "speech", text: "hi" }));
		expect(callsMade).toBe(1);
		expect(said(events)).toEqual([
			"We can help with that.",
			"I'm sorry, I'm having some trouble on my end, but I can still take a message.",
			"Could I have your name, please?",
		]);
	});
});

describe("database failure (R-13)", () => {
	it("mid-call outage: spool mode keeps collecting, writes one spool record, end() resolves", async () => {
		h = await openSession({
			steps: [{ events: say("Sure. What's your name?") }],
		});
		await collect(h.session.greet());
		await collect(
			h.session.handleInput({
				kind: "speech",
				text: "I want a quote, card 4111 1111 1111 1111",
			}),
		);
		h.outage.goDown();
		const down = await collect(
			h.session.handleInput({ kind: "speech", text: "Ana Lima" }),
		);
		expect(said(down)).toEqual([
			"I'm sorry, I'm having trouble with our system right now, but the team will call you back.",
			"Could I have your name, please?",
		]);
		await collect(h.session.handleInput({ kind: "speech", text: "Ana Lima" }));
		const done = await collect(
			h.session.handleInput({ kind: "dtmf", digits: "1" }),
		);
		expect(actions(done)).toEqual(["hangup"]);
		expect(h.spool.records).toHaveLength(1);
		const summary = await h.session.end("caller_hangup");
		expect(summary.call_id).toBe(h.session.callId);
		expect(h.spool.records).toHaveLength(1);
		const [record] = h.spool.records;
		expect(record?.captured).toEqual({ name: "Ana Lima", phone: CALLER });
		expect(record?.call.provider_call_id).toBe("call-1");
		expect(record?.reason).toBe("database_unavailable");
		expect(JSON.stringify(record)).not.toContain("4111");
		expect(record?.turns.some((t) => t.text.includes("I want a quote"))).toBe(
			true,
		);
	});

	it("database down from the start: disclosure first, then spool capture; end() still resolves", async () => {
		h = await openSession({});
		h.outage.goDown();
		const greet = said(await collect(h.session.greet()));
		expect(greet[0]).toBe("You're speaking with an automated AI assistant.");
		expect(greet[1]).toMatch(/trouble with our system/);
		const summary = await h.session.end("caller_hangup");
		expect(summary.end_reason).toBe("caller_hangup");
		expect(h.spool.records).toHaveLength(1);
	});

	it("outage only at end(): end() resolves and spools the call", async () => {
		h = await openSession({ steps: [{ events: say("Okay.") }] });
		await collect(h.session.greet());
		await collect(
			h.session.handleInput({ kind: "speech", text: "deck repair please" }),
		);
		h.outage.goDown();
		await expect(h.session.end("caller_hangup")).resolves.toMatchObject({
			end_reason: "caller_hangup",
		});
		expect(h.spool.records).toHaveLength(1);
	});
});
