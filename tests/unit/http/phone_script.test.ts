import { describe, expect, test } from "vitest";
import { openPhone } from "./phone_harness.js";

/** A turn being said: two sentences streamed, the first one half played. */
async function speaking(finished: boolean) {
	const p = await openPhone();
	await p.dial();
	p.willHear("I need a deck");
	p.sound(10);
	p.quiet(30);
	await p.until(() => p.inputs().length === 1);
	await p.until(() => p.streams.length === 2);
	const before = p.nodes.length;
	p.streams[1]?.push(
		{ type: "say", turn_id: "turn-2", text: "We build decks and fences." },
		{ type: "say", turn_id: "turn-2", text: "Is that right?" },
		...(finished
			? [{ type: "turn_end", turn_id: "turn-2", expect: "open", metrics: null }]
			: []),
	);
	if (finished) p.streams[1]?.end();
	await p.until(() => p.nodes.length === before + 1);
	await p.until(() => p.state() === "speaking");
	p.clock.now += 1; // one of the two seconds of its sound
	return p;
}

describe("cutting in", () => {
	test("the voice stops at the first sound, and the words heard go with the new ones", async () => {
		const p = await speaking(false);
		expect(p.clock.suspended).toBe(false);
		p.willHear("Actually, are you open?");
		p.sound(12);
		expect(p.clock.suspended).toBe(true); // before any recognition
		p.quiet(30);
		await p.until(() => p.inputs().length === 2);
		const [, next] = p.inputs();
		expect(next?.body).toEqual({
			kind: "speech",
			text: "Actually, are you open?",
			interrupt: true,
			spoken: {
				turn_id: "turn-2",
				text: "We build",
				was_interrupted: true,
			},
		});
	});

	test("the new words do not wait for the turn still being produced", async () => {
		const p = await openPhone();
		await p.dial();
		p.willHear("I need a deck");
		p.sound(10);
		p.quiet(30);
		await p.until(() => p.inputs().length === 1);
		p.willHear("and a fence");
		p.sound(10);
		p.quiet(30);
		await p.until(() => p.inputs().length === 2);
		expect(p.inputs()[1]?.body.interrupt).toBe(true);
		expect(p.inputs()[1]?.body.spoken).toBeUndefined();
	});

	test("a noise, or a backchannel with more to come, lets the voice go on and sends nothing", async () => {
		for (const text of ["", "Mm-hm.", "Okay."]) {
			const p = await speaking(true);
			p.willHear(text);
			p.sound(12);
			p.quiet(30);
			await p.until(() => !p.clock.suspended);
			await p.tick(20);
			expect(p.inputs()).toHaveLength(1);
		}
	});

	test("the same word over the last sentence of a finished turn is an answer, and is sent", async () => {
		const p = await speaking(true);
		p.clock.now += 1;
		const at = p.nodes.length;
		p.nodes[at - 1]?.onended();
		await p.until(() => p.nodes.length === at + 1);
		p.willHear("Okay.");
		p.sound(12);
		p.quiet(30);
		await p.until(() => p.inputs().length === 2);
		expect(p.inputs()[1]?.body.spoken.text).toContain(
			"We build decks and fences.",
		);
	});

	test("a sentence counts as heard whole only when its sound was played to the end", async () => {
		const p = await speaking(true);
		p.clock.now += 0.99;
		p.willHear("no");
		p.sound(12);
		p.quiet(30);
		await p.until(() => p.inputs().length === 2);
		expect(p.inputs()[1]?.body.spoken.text).toBe("We build decks and");
	});

	test("hanging up mid-sentence reports what was heard, then ends", async () => {
		const p = await speaking(false);
		p.$("hang").onclick();
		await p.until(() => p.sent.some((s) => s.path === "/end"));
		const paths = p.sent.map((s) => s.path);
		expect(paths.slice(-2)).toEqual(["/spoken", "/end"]);
		expect(p.sent.at(-2)?.body).toEqual({
			turn_id: "turn-2",
			text: "We build",
			was_interrupted: true,
		});
	});
});

describe("the expect hint", () => {
	test.each([
		["open", 24, true],
		["digits", 24, false],
		["digits", 52, true],
		["spelled", 52, false],
		["spelled", 60, true],
		["address", 45, false],
		["address", 50, true],
	])(
		"after %s, %i quiet frames end the turn: %s",
		async (hint, quiet, ends) => {
			const p = await openPhone();
			p.$("orb").onclick();
			await p.until(() => p.streams.length === 1);
			await p.play(0, "turn-1", ["What is it?"], hint);
			p.willHear("four one six");
			p.sound(10);
			p.quiet(quiet);
			await p.tick(30);
			expect(p.inputs().length === 1).toBe(ends);
		},
	);
});
