// Bobby, 2026-11-24: the agent must always answer, and stay the smart one. A failed model turn is
// answered by code and the model is asked again on the next one.
import { afterEach, expect, it } from "vitest";
import { say } from "../../../src/adapters/llm/scripted.js";
import {
	auditOf,
	collect,
	type Harness,
	openSession,
	said,
} from "./support.js";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});
const speech = (text: string) =>
	collect((h as Harness).session.handleInput({ kind: "speech", text }));
const fallbacks = async () =>
	(await auditOf((h as Harness).db)).filter(
		(a) => a.action === "llm_fallback_entered",
	);

it("a failed turn is answered, and the model has the next one", async () => {
	h = await openSession({
		model_failures_tolerated: 2,
		steps: [
			{ error: "timeout" },
			{ error: "unavailable" },
			{ events: say("We build decks.") },
		],
	});
	await collect(h.session.greet());
	expect(said(await speech("do you build decks"))).toEqual([
		"Sorry, I missed that. Could you say it again?",
	]);
	expect(said(await speech("do you build decks"))).toEqual(["We build decks."]);
	expect(await fallbacks()).toEqual([]);
	const messages = h.scripted.requests.at(-1)?.messages ?? [];
	for (const m of messages)
		if (m.role === "assistant") expect(m.text).not.toBe("");
});

it("a good turn resets the count; failures in a row beyond it fall back as before", async () => {
	const bad = [{ error: "timeout" as const }, { error: "timeout" as const }];
	h = await openSession({
		model_failures_tolerated: 1,
		steps: [...bad, { events: say("Hello.") }, ...bad, ...bad],
	});
	await collect(h.session.greet());
	for (const t of ["one", "two", "three"]) await speech(t);
	expect(await fallbacks()).toHaveLength(0);
	expect(said(await speech("four"))[0]).toContain("take a message");
	expect(await fallbacks()).toHaveLength(1);
});

it("without the option nothing changes: the first failed turn falls back", async () => {
	h = await openSession({
		steps: [{ error: "timeout" }, { error: "timeout" }],
	});
	await collect(h.session.greet());
	expect(said(await speech("hi"))[0]).toContain("take a message");
});
