import type { AddressInfo } from "node:net";
import { afterEach, expect, test } from "vitest";
import { ScriptedLlmClient, say } from "../../../src/adapters/llm/scripted.js";
import { buildPhoneApp } from "../../../src/http/phone/app.js";
import { getCallRecord } from "../../../src/services/call_record.js";
import { liveRequestsOf } from "../../../src/services/live_requests.js";
import {
	BRAIN_TOKEN,
	createBrainFixture,
	parseNdjson,
} from "../http/brain_support.js";
import { type Harness, harness, type Json } from "../phone_api/support.js";

/*
 * D-165: a call made on the test phone (the browser page's server, which talks to the brain as a
 * voice transport does) is watched on the owner's phone and gets his line at its next turn.
 */

const HOST = "127.0.0.1:4310";
const POST = {
	host: HOST,
	origin: `http://${HOST}`,
	"content-type": "application/json",
};

const open: { close(): Promise<unknown> }[] = [];
let h: Harness;
afterEach(async () => {
	for (const o of open.splice(0).reverse()) await o.close();
	await h?.close();
});

test("the owner watches a test phone call and his line reaches it", async () => {
	h = await harness();
	const fx = await createBrainFixture({ services: h.deps });
	open.push(fx);
	const brain = fx.build({
		llm: new ScriptedLlmClient([
			{ events: say("Sure, where is the house?") },
			{ events: say("Thanks, noted.") },
		]),
		live_requests: liveRequestsOf(h.deps),
	});
	await brain.listen({ host: "127.0.0.1", port: 0 });
	const port = (brain.server.address() as AddressInfo).port;
	const phone = buildPhoneApp({
		host: HOST,
		brain_url: `http://127.0.0.1:${port}`,
		brain_token: BRAIN_TOKEN,
		caller_id: "+14165550123",
		business_name: "Birchline Builders",
		timezone: "America/Toronto",
		model: "test-model",
		record: (id) => getCallRecord(h.deps, id),
	});
	open.push(phone);
	const started = await phone.inject({
		method: "POST",
		url: "/api/calls",
		headers: POST,
		payload: {},
	});
	const id = String(parseNdjson(started.body)[0]?.call_id);
	const speak = async (text: string) =>
		parseNdjson(
			(
				await phone.inject({
					method: "POST",
					url: `/api/calls/${id}/input`,
					headers: POST,
					payload: { kind: "speech", text },
				})
			).body,
		)
			.filter((l) => l.type === "say")
			.map((l) => String(l.text));

	expect(await speak("My roof is leaking a bit, not an emergency.")).toEqual([
		"Sure, where is the house?",
	]);
	const live = await h.get("/live");
	expect(live.body.calls.map((c: Json) => c.id)).toEqual([id]);
	expect(
		(await h.post(`/live/${id}/say`, { text: "Bobby is nearby today." }))
			.status,
	).toBe(200);
	expect(await speak("On Elm Street.")).toEqual([
		"I have a message from the team: Bobby is nearby today.",
		"Thanks, noted.",
	]);
	const view = await h.get(`/live/${id}`);
	expect(view.body.requests[0].state).toBe("said");
	// The assistant's turn is stored whole: the owner's line, then the model's words.
	expect(
		view.body.turns.some((t: Json) =>
			String(t.text).startsWith(
				"I have a message from the team: Bobby is nearby today.",
			),
		),
	).toBe(true);
});
