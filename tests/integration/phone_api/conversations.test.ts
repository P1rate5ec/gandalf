// The phone's past chats (lane phoneroutes, D-177): the list behind the drawer's Recent and one
// chat's turns (FL-301, FL-302). Read only, behind the paired device's token.
import { afterEach, expect, test } from "vitest";
import {
	createTask,
	setTaskState,
} from "../../../src/services/owner/agent_tasks.js";
import { TEST_CARD } from "../services/support.js";
import { type Harness, harness, type Json } from "./support.js";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

const MINUTE = 60_000;

async function asked(
	p: Harness,
	request: string,
	options: {
		conversation_id?: string;
		source?: "owner_phone" | "assistant_page" | "recurring";
		answer?: string;
	} = {},
): Promise<string> {
	p.deps.clock.advance(MINUTE);
	const id = await createTask(p.deps, {
		request,
		source: options.source ?? "owner_phone",
		runner_id: "test",
		...(options.conversation_id === undefined
			? {}
			: { conversation_id: options.conversation_id }),
	});
	if (options.answer !== undefined) {
		p.deps.clock.advance(MINUTE);
		await setTaskState(p.deps, id, "done", { final_text: options.answer });
	}
	return id;
}

test("FL-301: the phone's chats are listed newest activity first, in pages, with a one-line title", async () => {
	h = await harness();
	expect((await h.get("/ask/conversations")).body).toEqual({
		conversations: [],
		next_before: null,
	});
	const first = await asked(h, "What does\nmy day   look like?", {
		answer: "Two visits.",
	});
	const second = await asked(h, `Who owes me money? ${"x".repeat(200)}`, {
		answer: "Nobody.",
	});
	const third = await asked(h, "Any new leads?");
	// A chat on the computer's page and a routine's run are not the phone's chats.
	await asked(h, "Typed on the computer", { source: "assistant_page" });
	await asked(h, "A routine's run", { source: "recurring" });
	// The first chat goes on: it is now the newest.
	await asked(h, "And tomorrow?", {
		conversation_id: first,
		answer: "One visit.",
	});

	const all = (await h.get("/ask/conversations")).body;
	expect(all.next_before).toBeNull();
	expect(all.conversations.map((c: Json) => c.id)).toEqual([
		first,
		third,
		second,
	]);
	expect(all.conversations[0]).toEqual({
		id: first,
		title: "What does my day look like?",
		last_at: h.deps.clock.now().toISOString(),
		turns: 2,
		state: "done",
	});
	expect(all.conversations[1]).toMatchObject({ turns: 1, state: "running" });
	expect(all.conversations[2].title).toHaveLength(80);
	expect(all.conversations[2].title.endsWith("…")).toBe(true);

	const page1 = (await h.get("/ask/conversations?limit=2")).body;
	expect(page1.conversations.map((c: Json) => c.id)).toEqual([first, third]);
	expect(page1.next_before).toEqual(expect.any(String));
	const page2 = (
		await h.get(
			`/ask/conversations?limit=2&before=${encodeURIComponent(page1.next_before)}`,
		)
	).body;
	expect(page2.conversations.map((c: Json) => c.id)).toEqual([second]);
	expect(page2.next_before).toBeNull();

	for (const bad of ["limit=0", "limit=51", "before=yesterday", "other=1"])
		expect((await h.get(`/ask/conversations?${bad}`)).status).toBe(400);
});

test("FL-301: chats with the same last activity are paged without a gap or a repeat", async () => {
	h = await harness();
	const ids: string[] = [];
	for (let i = 0; i < 5; i++)
		ids.push(
			await createTask(h.deps, {
				request: `Question ${i}`,
				source: "owner_phone",
				runner_id: "test",
			}),
		);
	const seen: string[] = [];
	let before: string | null = null;
	for (let page = 0; page < 5; page++) {
		const res: Json = (
			await h.get(
				`/ask/conversations?limit=2${before === null ? "" : `&before=${encodeURIComponent(before)}`}`,
			)
		).body;
		seen.push(...res.conversations.map((c: Json) => c.id));
		before = res.next_before;
		if (before === null) break;
	}
	expect(seen).toHaveLength(5);
	expect([...seen].sort()).toEqual([...ids].sort());
});

test("FL-302: one chat's turns, oldest first, with the answer that came after the phone looked away", async () => {
	h = await harness();
	const first = await asked(h, "What does my day look like?", {
		answer: "Two visits.",
	});
	const second = await asked(h, "And tomorrow?", { conversation_id: first });
	const open = (await h.get(`/ask/conversations/${first}`)).body;
	expect(open).toEqual({
		conversation_id: first,
		turns: [
			{
				task_id: first,
				text: "What does my day look like?",
				asked_at: expect.stringMatching(/Z$/),
				state: "done",
				reply: "Two visits.",
				finished_at: expect.stringMatching(/Z$/),
			},
			{
				task_id: second,
				text: "And tomorrow?",
				asked_at: expect.stringMatching(/Z$/),
				state: "running",
				reply: null,
				finished_at: null,
			},
		],
		more: false,
	});
	// The computer finishes while the phone shows another chat: the answer is there on reopening.
	await setTaskState(h.deps, second, "done", { final_text: "One visit." });
	const again = (await h.get(`/ask/conversations/${first}`)).body;
	expect(again.turns[1]).toMatchObject({ state: "done", reply: "One visit." });
});

test("a chat the phone never asked in, an unknown one and a bad id are not found; a card number never leaves", async () => {
	h = await harness();
	const page = await asked(h, "Typed on the computer", {
		source: "assistant_page",
	});
	for (const id of [page, "00000000-0000-4000-8000-00000000dead", "nope"])
		expect(await h.get(`/ask/conversations/${id}`)).toMatchObject({
			status: 404,
			body: { error: "not_found" },
		});
	const card = await asked(h, `Charge ${TEST_CARD} for the deposit`, {
		answer: `I never keep ${TEST_CARD}.`,
	});
	const listed = JSON.stringify((await h.get("/ask/conversations")).body);
	const opened = JSON.stringify(
		(await h.get(`/ask/conversations/${card}`)).body,
	);
	expect(listed).not.toContain(TEST_CARD);
	expect(opened).not.toContain(TEST_CARD);
});

test("the chat routes need a paired phone", async () => {
	h = await harness();
	const id = await asked(h, "What needs me?");
	h.token = "not-a-token";
	for (const path of ["/ask/conversations", `/ask/conversations/${id}`])
		expect(await h.get(path)).toMatchObject({
			status: 401,
			body: { error: "unpaired" },
		});
});
