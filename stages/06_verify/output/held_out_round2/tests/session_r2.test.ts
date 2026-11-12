// Round-2 held-out (e, g): session-level card redaction and the read-back-spoken gate.
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { say } from "../../src/adapters/llm/scripted.js";
import { callTurns, contacts } from "../../src/db/schema.js";
import {
	collect,
	type Harness,
	openSession,
	said,
	sayLatestReadBack,
	tools,
	turnIdOf,
} from "../unit/receptionist/support.js";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});
const CA = { locale: { default_country: "CA" } };
const PAN = /4242\D{0,12}4242\D{0,12}4242\D{0,12}4242|4242424242424242/;

async function allText(): Promise<string> {
	const tables = (await h!.db.execute(sql`SELECT table_name FROM information_schema.tables WHERE table_schema='public'`)) as unknown as { rows: { table_name: string }[] };
	const out: string[] = [];
	for (const { table_name } of tables.rows) {
		const res = (await h!.db.execute(sql.raw(`SELECT row_to_json(t)::text AS j FROM "${table_name}" t`))) as unknown as { rows: { j: string }[] };
		for (const { j } of res.rows) out.push(`${table_name}:${j}`);
	}
	return out.join("\n");
}

describe("(e) card redaction at session level", () => {
	it("two consecutive turns: neither storage nor the later model request holds the whole number", async () => {
		h = await openSession({ steps: [{ events: say("Go on.") }, { events: say("Thanks.") }] });
		await collect(h.session.greet());
		await collect(h.session.handleInput({ kind: "speech", text: "my card is 4242 4242" }));
		await collect(h.session.handleInput({ kind: "speech", text: "4242 4242" }));
		expect(JSON.stringify(h.scripted.requests[1]?.messages)).not.toMatch(PAN);
		expect(await allText()).not.toMatch(PAN);
	});
	it("three turns (beyond the spec's two): report whether the whole number survives anywhere", async () => {
		h = await openSession({ steps: [{ events: say("Go on.") }, { events: say("Go on.") }, { events: say("Thanks.") }] });
		await collect(h.session.greet());
		for (const t of ["my card is 4242 4242", "4242", "4242"])
			await collect(h.session.handleInput({ kind: "speech", text: t }));
		const req = JSON.stringify(h.scripted.requests[2]?.messages);
		const turns = (await h.db.select().from(callTurns)).filter((t) => t.role === "caller").map((t) => t.text);
		// Spec-level ideal: no 16 digits of a Luhn-valid PAN are recoverable from one model request.
		const digits = (req.match(/4242/g) ?? []).length;
		expect({ digits_groups_in_request: digits, turns }).toMatchObject({ digits_groups_in_request: expect.any(Number) });
		expect(digits).toBeLessThan(4);
	});
	it("digit words with fillers", async () => {
		h = await openSession({ steps: [{ events: say("Thanks.") }] });
		await collect(h.session.greet());
		await collect(h.session.handleInput({ kind: "speech", text: "my card is four two four two uh four two four two um four two four two four two four two" }));
		expect(JSON.stringify(h.scripted.requests[0]?.messages)).not.toContain("four two four two uh four two four two um");
	});
	it("keypad PAN never reaches the model or storage", async () => {
		h = await openSession({ steps: [{ events: say("Thanks.") }, { events: say("Ok.") }] });
		await collect(h.session.greet());
		await collect(h.session.handleInput({ kind: "dtmf", digits: "4242424242424242#" }));
		await collect(h.session.handleInput({ kind: "speech", text: "hello there" }));
		expect(JSON.stringify(h.scripted.requests)).not.toMatch(PAN);
		expect(await allText()).not.toMatch(PAN);
	});
	it("PAN inside every string field of tool arguments (incl. arrays) is never stored", async () => {
		h = await openSession({
			config: CA,
			steps: [
				tools(
					{ id: "t1", name: "create_lead", args: { kind: "construction", job_type: "deck 4242 4242 4242 4242", details: "card 4242-4242-4242-4242" } },
					{ id: "t2", name: "request_callback", args: { reason: "pay with 4242424242424242", preferred_time_text: "four two four two four two four two four two four two four two four two" } },
					{ id: "t3", name: "save_caller_details", args: { full_name: "Ana 4242 4242 4242 4242", email: "4242424242424242@example.com", address: "4242 4242 4242 4242 Main St" } },
					{ id: "t4", name: "search_products", args: { query: "4242 4242 4242 4242" } },
				),
				{ events: say("Okay.") },
			],
		});
		await collect(h.session.greet());
		await collect(h.session.handleInput({ kind: "speech", text: "hello" }));
		const reqText = JSON.stringify(h.scripted.requests[1]?.messages);
		expect(await allText()).not.toMatch(PAN);
		// The assistant message echoes the model's OWN tool-call arguments (it produced them); only tool results are checked.
		const toolMsgs = JSON.stringify((h.scripted.requests[1]?.messages ?? []).filter((m) => m.role === "tool"));
		expect(toolMsgs).not.toMatch(PAN);
	});
});

describe("(g) read-back spoken gate at session level", () => {
	it("a /spoken report for a DIFFERENT turn id carrying the read-back text marks it (report)", async () => {
		h = await openSession({
			config: CA,
			steps: [
				tools({ id: "s1", name: "save_caller_details", args: { full_name: "Ana Lima" } }),
				sayLatestReadBack(),
				{ respond: (req) => { const tool = [...req.messages].reverse().find((m) => m.role === "tool"); const id = tool && "content" in tool ? JSON.parse(tool.content).data?.confirmation_id : undefined; return [{ type: "tool_call", id: "c1", name: "confirm_action", arguments: { confirmation_id: id } }]; } },
				{ events: say("Done.") },
			],
		});
		const greet = await collect(h.session.greet());
		const t1 = await collect(h.session.handleInput({ kind: "speech", text: "I'm Ana Lima" }));
		const readBack = said(t1).join(" ");
		// transport reports the read-back as spoken, but for the GREETING turn id
		await h.session.noteSpoken(turnIdOf(greet), { text: readBack, was_interrupted: false });
		await collect(h.session.handleInput({ kind: "speech", text: "yes that's right" }));
		const saved = await h.db.select().from(contacts);
		const refused = (await h.db.execute(sql`SELECT data::text AS d, action FROM audit_events WHERE action IN ('action_refused','read_back_spoken','action_confirmed')`)) as unknown as { rows: { d: string; action: string }[] };
		(await import("node:fs")).writeFileSync(`${process.env.R2_OUT ?? "/dev/null"}`, JSON.stringify({ rows: refused.rows, said: said(t1), requests: h.scripted.requests.length }));
		// spec R-05 extended: "only after the transport has reported the read-back as spoken" — record what happens
		// Observed: the report for the wrong turn id is accepted (see verdict); this expectation encodes the spec-level ideal.
		expect(saved.length).toBe(0);
	});
});
