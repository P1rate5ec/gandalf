// The assistant's page decides nothing, and the unanswered page only proposes.

import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
	calls,
	factProposals,
	toolInvocations,
	unansweredQuestions,
} from "../../../src/db/schema.js";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import {
	getApproval,
	proposeApproval,
} from "../../../src/services/owner/agent_approvals.js";
import { createRun } from "../../../src/services/owner/agent_runs.js";
import { createTask } from "../../../src/services/owner/agent_tasks.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { buildFixtureLogin, GOOD_AUTH, OWN_ORIGIN } from "./support.js";
import { watchWords } from "./words_watch.js";

const watch = watchWords(5);

let deps: TestDeps;
let app: FastifyInstance;
beforeEach(async () => {
	deps = await createTestDeps({ topics: { services: { answer: "Decks." } } });
	app = buildAdminApp({
		services: deps,
		login: await buildFixtureLogin(),
		owner_port: 4567,
	});
	watch(app);
	await app.ready();
});
afterEach(async () => {
	await app.close();
	await deps.close();
});
const headers = { authorization: GOOD_AUTH };
const get = (url: string) => app.inject({ method: "GET", url, headers });
const post = (
	url: string,
	body: Record<string, string>,
	site = "same-origin",
) =>
	app.inject({
		method: "POST",
		url,
		headers: {
			...headers,
			...OWN_ORIGIN,
			"sec-fetch-site": site,
			"content-type": "application/x-www-form-urlencoded",
		},
		payload: new URLSearchParams(body).toString(),
	});

test("the assistant page shows tasks, runs and what waits, and has no control and no exact payload", async () => {
	const task_id = await createTask(deps, {
		request: "book <b>a visit</b>",
		source: "voice",
		runner_id: "r1",
	});
	const { run } = await createRun(deps, {
		task_id,
		title: "The booker",
		brief: "b",
		messages: [],
	});
	const made = await proposeApproval(deps, {
		task_id,
		run_id: run.id,
		tool_call_id: "c1",
		action: "book_appointment",
		payload_text: '{"secret_detail":"kept"}',
		summary: "book a visit tomorrow",
	});
	if (!made.ok) throw new Error("no approval");
	const page = await get("/assistant");
	expect(page.statusCode).toBe(200);
	for (const text of ["book a visit tomorrow", "The booker", "&lt;b&gt;"])
		expect(page.body).toContain(text);
	expect(page.body).not.toContain("secret_detail");
	expect(page.body).not.toMatch(/<form|<button|<input/);
	const open = await get("/assistant/open");
	expect(open.headers.location).toBe("http://127.0.0.1:4567/");
	// No address here answers it.
	for (const url of [
		"/assistant",
		"/assistant/open",
		`/assistant/approvals/${made.value.approval_id}`,
	])
		expect((await post(url, { decision: "approve" })).statusCode).toBe(404);
	expect(await getApproval(deps, made.value.approval_id)).toMatchObject({
		state: "open",
	});
	expect(
		(await app.inject({ method: "GET", url: "/assistant" })).statusCode,
	).toBe(401);
});

test("a place or a job a caller named is shown as they named it (R-3)", async () => {
	const at = deps.clock.now();
	await deps.db.insert(unansweredQuestions).values(
		(["area", "service", "product", "fact"] as const).map((kind) => ({
			id: deps.ids.uuid(),
			kind,
			dedupeKey: `north_side ${kind}`,
			label: "north_side",
			firstAt: at,
			lastAt: at,
		})),
	);
	const page = (await get("/unanswered")).body;
	expect(
		page.match(/<b><span class="said">north_side<\/span><\/b>/g),
	).toHaveLength(3);
	expect(page).toContain("<b>North side</b>");
});

test("a proposed answer keeps the name and the parts it was proposed with (R-2)", async () => {
	for (const [path, valueJson] of [
		["topics.my_app", '{"answer":"Only my_app."}'],
		["deposits", '{"my_app":{"new_york":["a_b"]}}'],
	] as const)
		await deps.db.insert(factProposals).values({
			id: deps.ids.uuid(),
			path,
			valueJson,
			words: "as said",
			source: "assistant",
			createdAt: deps.clock.now(),
		} as typeof factProposals.$inferInsert);
	const page = (await get("/unanswered")).body;
	expect(page).toContain('Your answer about <span class="said">my_app</span>');
	expect(page).toContain('<span class="said">Only my_app.</span>');
	expect(page).toContain('<span class="said">my_app: new_york a_b</span>');
});

test("a question is found, linked to its call, and an answer is only proposed", async () => {
	const [call] = await deps.db
		.insert(calls)
		.values({
			direction: "inbound",
			provider: "simulator",
			providerCallId: "p1",
			startedAt: deps.clock.now(),
		})
		.returning({ id: calls.id });
	const call_id = String(call?.id);
	await deps.db.insert(toolInvocations).values({
		callId: call_id,
		toolCallId: "t1",
		toolName: "get_business_info",
		args: { topic: "financing" },
		result: { status: "unknown" },
		status: "ok",
		createdAt: deps.clock.now(),
	});
	expect((await get("/unanswered")).body).not.toContain("financing");
	expect((await post("/unanswered/look", {}, "cross-site")).statusCode).toBe(
		403,
	);
	expect((await post("/unanswered/look", {})).statusCode).toBe(303);
	const page = (await get("/unanswered")).body;
	expect(page).toContain("financing");
	expect(page).toContain(`/calls/${call_id}`);
	const id = /name="unanswered_id" value="([^"]+)"/.exec(page)?.[1] ?? "";
	const form = { unanswered_id: id, topic: "financing", answer: "We do not." };
	expect(
		(await post("/unanswered/propose", form, "cross-site")).statusCode,
	).toBe(403);
	expect(
		(await post("/unanswered/propose", { ...form, topic: "limits.x" }))
			.statusCode,
	).toBe(422);
	expect(
		(await post("/unanswered/propose", { ...form, answer: " " })).statusCode,
	).toBe(422);
	expect(await deps.db.select().from(factProposals)).toEqual([]);
	expect((await post("/unanswered/propose", form)).statusCode).toBe(303);
	expect(await deps.db.select().from(factProposals)).toMatchObject([
		{
			path: "topics.financing",
			state: "proposed",
			source: "inspection_ui",
			words: "We do not.",
		},
	]);
	expect((await get("/unanswered")).body).toContain(
		'Your answer about <span class="said">financing</span>',
	);
	const proposal = (await get("/unanswered")).body;
	expect(proposal).toContain('<span class="said">We do not.</span>');
	expect(proposal).not.toContain("approved_by");
	expect(deps.config.topics.financing).toBeUndefined();
});
