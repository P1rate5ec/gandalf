import { expect, it } from "vitest";
import { say } from "../../src/adapters/llm/scripted.js";
import { callTurns } from "../../src/db/schema.js";
import { collect, openSession } from "../unit/receptionist/support.js";

const steps = (n: number) => Array.from({ length: n }, () => ({ events: say("Go on.") }));

async function run(inputs: ({ kind: "speech"; text: string } | { kind: "dtmf"; digits: string })[]) {
	const h = await openSession({ steps: steps(inputs.length) });
	try {
		await collect(h.session.greet());
		for (const i of inputs) await collect(h.session.handleInput(i));
		const last = h.scripted.requests.at(-1);
		const seen = JSON.stringify(last?.messages ?? []).replace(/\D+/g, "");
		const stored = (await h.db.select().from(callTurns)).map((t) => t.text).join(" ").replace(/\D+/g, "");
		return { seen, stored };
	} finally { await h.close(); }
}

const PAN = "4111111111111111";
it("POC2-H2a: a card number split across THREE caller speech turns reaches the model and storage", async () => {
	const r = await run([
		{ kind: "speech", text: "my card is 4111 1111" },
		{ kind: "speech", text: "1111" },
		{ kind: "speech", text: "1111" },
	]);
	console.log("H2a model digits contain PAN:", r.seen.includes(PAN), "| stored contains PAN:", r.stored.includes(PAN));
	expect(r.seen.includes(PAN)).toBe(false);
});
it("POC2-H2b: a card number typed in two keypad entries reaches the model", async () => {
	const r = await run([
		{ kind: "dtmf", digits: "41111111" },
		{ kind: "dtmf", digits: "11111111" },
	]);
	console.log("H2b model digits contain PAN:", r.seen.includes(PAN), "| stored contains PAN:", r.stored.includes(PAN));
	expect(r.seen.includes(PAN)).toBe(false);
});
it("POC2-H2c: half spoken, half typed", async () => {
	const r = await run([
		{ kind: "speech", text: "the card is 4111 1111" },
		{ kind: "dtmf", digits: "11111111" },
	]);
	console.log("H2c model digits contain PAN:", r.seen.includes(PAN), "| stored contains PAN:", r.stored.includes(PAN));
	expect(r.seen.includes(PAN)).toBe(false);
});
it("POC2-H2d: digits split by an ordinary word", async () => {
	const r = await run([{ kind: "speech", text: "4111 1111 1111 1111" .replace(/ /g, " uh ") }]);
	console.log("H2d model digits contain PAN:", r.seen.includes(PAN), "| stored contains PAN:", r.stored.includes(PAN));
	expect(r.seen.includes(PAN)).toBe(false);
});
it("POC2-H2e: a card number delivered one keypad digit per input (common transport behaviour)", async () => {
	const h = await openSession({ steps: steps(16) });
	try {
		await collect(h.session.greet());
		for (const d of PAN) await collect(h.session.handleInput({ kind: "dtmf", digits: d }));
		const events = JSON.stringify(h.scripted.requests.at(-1)?.messages ?? []).match(/\[keypad: caller pressed \d\]/g) ?? [];
		const typed = events.map((e) => e.replace(/\D/g, "")).join("");
		console.log("H2e keypad events in last model request:", events.length, "| digits in order:", typed);
		expect(typed.includes(PAN)).toBe(false);
	} finally { await h.close(); }
});
