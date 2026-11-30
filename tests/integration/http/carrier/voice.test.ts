import { afterEach, describe, expect, test } from "vitest";
import type { BrainEvent } from "../../../../src/http/carrier/brain.js";
import { BrainError } from "../../../../src/http/carrier/brain.js";
import { until } from "../../../support/until.js";
import {
	CALLER,
	type Carrier,
	end,
	LINE,
	OFFICE,
	say,
	startCarrier,
} from "./fake_carrier.js";

let c: Carrier;
afterEach(async () => {
	await c?.close();
});

const GREETING = "Hello, this is the automated assistant.";
async function talking(options: Parameters<typeof startCarrier>[0] = {}) {
	c = await startCarrier(options);
	c.brain.turns.push([say(GREETING, "g"), end("g")]);
	const { socket } = await c.call();
	await until(() => socket.finished() === 1);
	// Long enough for the greeting to have been played.
	await c.timer.advance(5_000);
	return socket;
}

/** Waits for the socket to be gone, moving the server's clock a little at a time meanwhile. */
async function ends(socket: {
	state: { code: number | undefined };
}): Promise<void> {
	while (socket.state.code === undefined) {
		await c.timer.advance(100);
		await new Promise((done) => setTimeout(done, 20));
	}
}

/** Waits until the server has read everything this socket sent so far. */
async function arrived(socket: { send(value: unknown): void }): Promise<void> {
	const before = c.logs("relay_error").length;
	socket.send({ type: "error", description: "a marker" });
	await until(() => c.logs("relay_error").length > before);
}

describe("answering", () => {
	test("a signed ring gets the relay document; the greeting is the brain's and is spoken", async () => {
		c = await startCarrier();
		c.brain.turns.push([
			say("Hello.", "g"),
			say("How can I help?", "g"),
			end("g"),
		]);
		const { answer, socket } = await c.call();
		expect(answer.status).toBe(200);
		expect(answer.body).toContain(
			'<ConversationRelay url="wss://phone.example.test/twilio/relay"',
		);
		expect(answer.body).not.toContain("welcomeGreeting");
		await until(() => socket.finished() === 1);
		expect(socket.spoken()).toBe("Hello. How can I help?");
		expect(c.brain.of("start")).toEqual([
			[
				"start",
				{
					provider: "twilio",
					provider_call_id: "CA1",
					from_e164: CALLER,
					to_e164: LINE,
				},
			],
		]);
	});
	test.each(["anonymous", "+266696687", ""])(
		"a withheld number (%s) reaches the brain as none",
		async (from) => {
			c = await startCarrier();
			const answer = await c.ring("CA1", from);
			await c.relay({ ticket: c.ticketIn(answer.body) });
			await until(() => c.brain.of("start").length === 1);
			expect(c.brain.of("start")[0]?.[1]).toMatchObject({ from_e164: null });
		},
	);
	test("refused: no signature, a wrong one, another account, another number, a bad body, voice off", async () => {
		c = await startCarrier();
		const fields = { CallSid: "CA1", From: CALLER, To: LINE };
		expect((await c.post("/twilio/voice", fields, null)).status).toBe(403);
		expect((await c.post("/twilio/voice", fields, "AAAA")).status).toBe(403);
		expect(
			(await c.post("/twilio/voice", { ...fields, AccountSid: "ACother" }))
				.status,
		).toBe(403);
		expect((await c.ring("CA1", CALLER, "+14165550199")).status).toBe(403);
		const raw = await fetch(`http://127.0.0.1:${c.port}/twilio/voice`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{}",
		});
		expect(raw.status).toBe(403);
		expect(c.brain.log).toEqual([]);
		await c.close();
		c = await startCarrier({ settings: { voice: false } });
		expect((await c.ring()).status).toBe(404);
		const socket = await c.relay();
		expect(socket.state.open).toBe(false);
	});
	test("asked twice before its socket: the same answer; once it has talked, a replay is refused", async () => {
		c = await startCarrier();
		const first = await c.ring();
		const second = await c.ring();
		expect(second.body).toBe(first.body);
		await c.relay({ ticket: c.ticketIn(first.body) });
		await until(() => c.brain.of("start").length === 1);
		expect((await c.ring()).status).toBe(409);
	});
	test("more calls than the configured number: the fallback, and the lead is kept", async () => {
		c = await startCarrier({ settings: { max_calls: 1 } });
		await c.ring("CA1");
		const second = await c.ring("CA2");
		expect(second.body).toContain("<Say>");
		expect(c.spooled.map((r) => r.reason)).toEqual(["too_many_calls"]);
	});
});

describe("the relay's socket", () => {
	test("refused at the upgrade: no signature or a wrong one", async () => {
		c = await startCarrier();
		for (const signature of [null, "AAAA"]) {
			const s = await c.relay({ signature });
			expect(s.state.open).toBe(false);
		}
		expect(c.logs("upgrade_refused").length).toBe(2);
	});
	test("refused at setup: a wrong ticket, another account, an unknown call, a stale ticket", async () => {
		c = await startCarrier();
		const answer = await c.ring();
		const ticket = c.ticketIn(answer.body);
		for (const o of [
			{ ticket: "wrong" },
			{ ticket, account: "ACother" },
			{ ticket, sid: "CA9" },
		]) {
			const s = await c.relay(o);
			await ends(s);
			expect(s.state.code).toBe(1008);
		}
		await c.timer.advance(61_000);
		const late = await c.relay({ ticket });
		await ends(late);
		expect(c.brain.of("start")).toEqual([]);
	});
	test("a second socket for a call that has one is refused, and the first goes on", async () => {
		c = await startCarrier();
		const answer = await c.ring();
		const ticket = c.ticketIn(answer.body);
		const first = await c.relay({ ticket });
		await until(() => c.brain.of("start").length === 1);
		const second = await c.relay({ ticket });
		await ends(second);
		expect(second.state.code).toBe(1008);
		expect(first.state.code).toBeUndefined();
		expect(c.brain.of("start").length).toBe(1);
	});
	test("a call that ended before its socket came takes no socket, its ticket unspent", async () => {
		c = await startCarrier();
		const answer = await c.ring();
		await c.post("/twilio/status", {
			CallSid: "CA1",
			From: CALLER,
			To: LINE,
			CallStatus: "no-answer",
		});
		const late = await c.relay({ ticket: c.ticketIn(answer.body) });
		await until(() => late.state.code !== undefined || c.brain.log.length > 0);
		expect(late.state.code).toBe(1008);
		expect(c.brain.of("start")).toEqual([]);
	});
	test("a socket that never says which call it is, talks first, sends rubbish or sets up twice is closed", async () => {
		c = await startCarrier();
		const quiet = await c.relay({ setup: false });
		await ends(quiet);
		for (const text of [
			'{"type":"prompt","voicePrompt":"x","last":true}',
			"x",
		]) {
			const s = await c.relay({ setup: false });
			s.send(text);
			await ends(s);
			expect(s.state.code).toBe(1008);
		}
		const { socket } = await c.call();
		await until(() => c.brain.of("start").length === 1);
		socket.send({
			type: "setup",
			sessionId: "VX1",
			accountSid: "x",
			callSid: "CA1",
		});
		await ends(socket);
	});
	test("an oversized message closes the socket and reaches no brain", async () => {
		const socket = await talking();
		socket.prompt("x".repeat(70_000));
		await ends(socket);
		expect(socket.state.code).toBe(1009);
		expect(c.brain.of("input")).toEqual([]);
		await until(() => c.brain.of("end").length === 1);
		expect(c.brain.of("end")).toEqual([["end", "provider_failure"]]);
	});
});

describe("talking", () => {
	test("a finished prompt is one input and carries the report of what was heard; a partial is none", async () => {
		const socket = await talking();
		c.brain.turns.push([say("We can come Tuesday.", "t2"), end("t2")]);
		socket.prompt("I need", false);
		socket.prompt("I need a new deck");
		await until(() => socket.finished() === 2);
		expect(c.brain.of("input")).toEqual([
			[
				"input",
				{ kind: "speech", text: "I need a new deck" },
				{ turn_id: "g", text: GREETING, was_interrupted: false },
			],
		]);
		expect(socket.spoken()).toContain("We can come Tuesday.");
	});
	test("barge-in: the rest of the turn is read but not spoken, and the prefix heard is reported", async () => {
		const socket = await talking();
		let release: () => void = () => undefined;
		const gate = new Promise<void>((done) => {
			release = done;
		});
		let read = false;
		c.brain.turns.push(async function* (): AsyncGenerator<BrainEvent> {
			yield say("That will be two hundred dollars.", "t2");
			await gate;
			yield say("Shall I book it?", "t2");
			read = true;
			yield end("t2");
		});
		socket.prompt("how much");
		await until(() => socket.spoken().includes("dollars"));
		socket.interrupt("That will be two hun");
		await arrived(socket);
		release();
		await until(() => read);
		c.brain.turns.push([end("t3")]);
		socket.prompt("wait");
		await until(() => c.brain.of("input").length === 2);
		expect(socket.spoken()).not.toContain("book");
		expect(c.brain.of("input")[1]).toEqual([
			"input",
			{ kind: "speech", text: "wait" },
			{ turn_id: "t2", text: "That will be two", was_interrupted: true },
		]);
	});
	test("an answer given sooner than any voice could have spoken the turn reports it as not heard", async () => {
		const socket = await talking();
		c.brain.turns.push([
			say("Your visit is Tuesday at nine. Is that right?", "t2"),
			end("t2"),
		]);
		c.brain.turns.push([end("t3")]);
		socket.prompt("Tuesday");
		await until(() => socket.finished() === 2);
		await c.timer.advance(300);
		socket.prompt("yes");
		await until(() => c.brain.of("input").length === 2);
		expect(c.brain.of("input")[1]?.[2]).toEqual({
			turn_id: "t2",
			text: "",
			was_interrupted: true,
		});
	});
	test("words said while a turn is running wait for it, in order", async () => {
		const socket = await talking();
		let release: () => void = () => undefined;
		const gate = new Promise<void>((done) => {
			release = done;
		});
		c.brain.turns.push(async function* (): AsyncGenerator<BrainEvent> {
			await gate;
			yield say("One.", "t2");
			yield end("t2");
		});
		c.brain.turns.push([say("Two.", "t3"), end("t3")], [end("t4")]);
		socket.prompt("first");
		socket.prompt("second");
		socket.prompt("third");
		await arrived(socket);
		expect(c.brain.of("input").length).toBe(1);
		release();
		await until(() => c.brain.of("input").length === 3);
		expect(
			c.brain.of("input").map((e) => (e[1] as { text: string }).text),
		).toEqual(["first", "second", "third"]);
		// Said before its answer could be heard.
		expect(c.brain.of("input")[1]?.[2]).toMatchObject({
			turn_id: "t2",
			text: "",
			was_interrupted: true,
		});
	});
	test("a brain still busy with the last turn is asked again", async () => {
		const socket = await talking();
		c.brain.turns.push(new BrainError("busy", "409"), [
			say("Yes.", "t2"),
			end("t2"),
		]);
		socket.prompt("hello");
		await until(() => c.brain.of("input").length === 1);
		while (c.brain.of("input").length < 2) {
			await c.timer.advance(100);
			await new Promise((done) => setTimeout(done, 5));
		}

		await until(() => c.brain.of("input").length === 2);
		await until(() => socket.finished() === 2);
		expect(socket.state.code).toBeUndefined();
	});
	test("keypad: collected keys go as one input at the asked length or at #, loose keys after a pause", async () => {
		const socket = await talking();
		c.brain.turns.push([
			say("Press 1 for yes.", "t2"),
			{ type: "action", action: { kind: "collect_dtmf", max_digits: 1 } },
			end("t2"),
		]);
		c.brain.turns.push(
			[say("Thanks.", "t3"), end("t3")],
			[end("t4")],
			[end("t5")],
		);
		socket.prompt("book it");
		await until(() => socket.finished() === 2);
		await c.timer.advance(5_000);
		socket.key("1");
		await until(() => c.brain.of("input").length === 2);
		expect(c.brain.of("input")[1]?.[1]).toEqual({ kind: "dtmf", digits: "1" });
		expect(c.brain.of("input")[1]?.[2]).toMatchObject({
			turn_id: "t2",
			was_interrupted: false,
		});
		await until(() => socket.finished() === 3);
		socket.key("4");
		socket.key("2");
		await arrived(socket);
		await c.timer.advance(1_500);
		await until(() => c.brain.of("input").length === 3);
		expect(c.brain.of("input")[2]?.[1]).toEqual({ kind: "dtmf", digits: "42" });
		socket.key("7");
		socket.key("#");
		await until(() => c.brain.of("input").length === 4);
		expect(c.brain.of("input")[3]?.[1]).toEqual({ kind: "dtmf", digits: "7#" });
	});
	test("silence after a reply has been played is an input of its own", async () => {
		const socket = await talking({ settings: { silence_ms: 8_000 } });
		c.brain.turns.push([say("Are you still there?", "t2"), end("t2")]);
		await c.timer.advance(8_500);
		await until(() => c.brain.of("input").length === 1);
		expect(c.brain.of("input")[0]?.[1]).toEqual({ kind: "silence" });
		await until(() => socket.finished() === 2);
	});
});

describe("ending", () => {
	test("the caller hangs up: the last report, then the end, once, whatever arrives after", async () => {
		const socket = await talking();
		socket.ws.close(1000);
		await until(() => c.brain.of("end").length === 1);
		await c.post("/twilio/status", {
			CallSid: "CA1",
			From: CALLER,
			To: LINE,
			CallStatus: "completed",
		});
		expect(c.brain.log.slice(-2)).toEqual([
			["spoken", { turn_id: "g", text: GREETING, was_interrupted: false }],
			["end", "caller_hangup"],
		]);
		const after = await c.post("/twilio/after", {
			CallSid: "CA1",
			From: CALLER,
			To: LINE,
			SessionStatus: "completed",
		});
		expect(after.status).toBe(409);
		expect(c.spooled).toEqual([]);
	});
	test("the assistant hangs up after its words had time to be played", async () => {
		const socket = await talking();
		c.brain.turns.push([
			say("Thank you, goodbye.", "t2"),
			{ type: "action", action: { kind: "hangup" } },
			end("t2"),
		]);
		socket.prompt("bye");
		await until(() => socket.finished() === 2);
		expect(socket.got.some((m) => m.type === "end")).toBe(false);
		await c.timer.advance(5_000);
		await until(() => socket.got.some((m) => m.type === "end"));
		socket.ws.close(1000);
		await until(() => c.brain.of("end").length === 1);
		expect(c.brain.of("end")).toEqual([["end", "assistant_hangup"]]);
		const after = await c.post("/twilio/after", {
			CallSid: "CA1",
			SessionStatus: "ended",
		});
		expect(after.body).toContain("<Hangup/>");
	});
	test("a call that rang and never talked is kept as a missed call", async () => {
		c = await startCarrier();
		await c.ring();
		for (let i = 0; i < 2; i++)
			await c.post("/twilio/status", {
				CallSid: "CA1",
				From: CALLER,
				To: LINE,
				CallStatus: "no-answer",
			});
		expect(c.spooled.map((r) => [r.reason, r.call.from_e164])).toEqual([
			["never_connected", CALLER],
		]);
	});
	// L4 (review of 2026-11-24): the carrier's callbacks may never come.
	test("a call whose last callbacks were lost gives its place back", async () => {
		c = await startCarrier({ settings: { max_calls: 1 } });
		const { socket } = await c.call("CA1");
		await until(() => c.brain.of("start").length === 1);
		socket.ws.close(1000);
		await until(() => c.brain.of("end").length === 1);
		// Its action request may still be on the way.
		expect((await c.ring("CA2")).body).toContain("<Say>");
		await c.timer.advance(130_000);
		expect((await c.ring("CA3")).body).toContain("<ConversationRelay");
		expect(c.logs("call_swept")).toHaveLength(1);
		expect(c.brain.of("end")).toHaveLength(1);
	});
	test("a call still being talked on is never swept", async () => {
		c = await startCarrier({ settings: { max_calls: 1 } });
		const { socket } = await c.call("CA1");
		await until(() => c.brain.of("start").length === 1);
		// Longer than a quiet call is kept, while the carrier keeps talking: after each ping
		// interval, wait until the server has read a frame from it (any frame resets the
		// server's silence count), never for a fixed real-time pause.
		for (let i = 0; i < 8; i++) {
			await c.timer.advance(20_000);
			await arrived(socket);
		}
		expect((await c.ring("CA2")).body).toContain("<Say>");
		expect(socket.state.code).toBeUndefined();
	});
	test("one that rang, never talked and was never reported is a missed call all the same", async () => {
		c = await startCarrier();
		await c.ring("CA1");
		await c.timer.advance(61_000);
		await c.ring("CA2");
		await until(() => c.spooled.length === 1);
		expect(c.spooled.map((r) => [r.reason, r.call.from_e164])).toEqual([
			["never_connected", CALLER],
		]);
		await c.post("/twilio/status", {
			CallSid: "CA1",
			From: CALLER,
			To: LINE,
			CallStatus: "no-answer",
		});
		expect(c.spooled).toHaveLength(1);
	});
	test("stopping the server ends live calls at the brain", async () => {
		await talking();
		await c.close();
		expect(c.brain.of("end")).toEqual([["end", "provider_failure"]]);
	});
});

describe("transfer", () => {
	const transferTurn = (target: string): BrainEvent[] => [
		say("One moment.", "t2"),
		{ type: "action", action: { kind: "transfer", target_e164: target } },
		end("t2"),
	];
	async function handed() {
		const socket = await talking();
		c.brain.turns.push(transferTurn(OFFICE));
		socket.prompt("a person please");
		await until(() => socket.finished() === 2);
		await c.timer.advance(5_000);
		await until(() => socket.got.some((m) => m.type === "end"));
		socket.ws.close(1000);
		await until(() => socket.state.code !== undefined);
		const dial = await c.post("/twilio/after", {
			CallSid: "CA1",
			SessionStatus: "ended",
			HandoffData: "voicemail", // what the request carries decides nothing
		});
		return { socket, dial };
	}
	test("the configured number is dialled, and only it; taken up: connected, then ended", async () => {
		const { dial } = await handed();
		expect(dial.body).toContain(`>${OFFICE}</Number>`);
		expect(c.brain.of("end")).toEqual([]);
		await c.post("/twilio/dial-answered", {
			CallSid: "CA2",
			ParentCallSid: "CA1",
			CallStatus: "in-progress",
		});
		expect(c.brain.of("transfer")).toEqual([["transfer", "connected"]]);
		expect(c.brain.of("end")).toEqual([["end", "transferred"]]);
		const result = await c.post("/twilio/dial-result", {
			CallSid: "CA1",
			DialCallStatus: "completed",
		});
		expect(result.body).toContain("<Hangup/>");
		expect(c.brain.of("transfer").length).toBe(1);
		// A replay of either request changes nothing.
		expect(
			(
				await c.post("/twilio/dial-result", {
					CallSid: "CA1",
					DialCallStatus: "no-answer",
				})
			).status,
		).toBe(409);
		expect((await c.post("/twilio/after", { CallSid: "CA1" })).status).toBe(
			409,
		);
	});
	test("not taken up: the receptionist takes the call back on a new socket, with a new ticket", async () => {
		await handed();
		c.brain.turns.push([
			say("They did not answer. I can take a message.", "t3"),
			end("t3"),
		]);
		const back = await c.post("/twilio/dial-result", {
			CallSid: "CA1",
			DialCallStatus: "no-answer",
		});
		expect(back.body).toContain("<ConversationRelay");
		const socket = await c.relay({ ticket: c.ticketIn(back.body) });
		await until(() => socket.finished() === 1);
		expect(c.brain.of("transfer")).toEqual([["transfer", "failed"]]);
		expect(c.brain.of("start").length).toBe(1);
		expect(socket.spoken()).toContain("take a message");
		c.brain.turns.push([end("t4")]);
		await c.timer.advance(8_000);
		socket.prompt("ok");
		await until(() => c.brain.of("input").length === 2);
	});
	test("a number that is not the configured one is never dialled: the transfer failed", async () => {
		const socket = await talking();
		c.brain.turns.push(transferTurn("+19005550100"));
		c.brain.turns.push([say("I can take a message.", "t3"), end("t3")]);
		socket.prompt("a person please");
		await until(() => c.brain.of("transfer").length === 1);
		expect(c.brain.of("transfer")).toEqual([["transfer", "failed"]]);
		await until(() => socket.spoken().includes("take a message"));
		expect(socket.got.some((m) => m.type === "end")).toBe(false);
	});
	test("the caller hangs up while it rings: ended once", async () => {
		await handed();
		await c.post("/twilio/status", {
			CallSid: "CA1",
			From: CALLER,
			To: LINE,
			CallStatus: "completed",
		});
		expect(c.brain.of("end")).toEqual([["end", "caller_hangup"]]);
	});
});

describe("the lead is never lost", () => {
	test("the brain is down when it rings: the fixed message, and the caller is spooled", async () => {
		c = await startCarrier();
		c.brain.up = false;
		const answer = await c.ring();
		expect(answer.body).toContain("someone will call you back");
		expect(answer.body).toContain("<Hangup/>");
		expect(answer.body).not.toContain("<Record");
		expect(c.spooled).toMatchObject([
			{
				reason: "brain_unreachable",
				call: {
					provider: "twilio",
					provider_call_id: "CA1",
					from_e164: CALLER,
				},
			},
		]);
	});
	test("a withheld number is not told that its number is known", async () => {
		c = await startCarrier();
		c.brain.up = false;
		const answer = await c.ring("CA1", "anonymous");
		expect(answer.body).not.toContain("your number");
	});
	test("voicemail on: it records, and the recording's id and length are kept once", async () => {
		c = await startCarrier({ settings: { voicemail: true } });
		c.brain.up = false;
		expect((await c.ring()).body).toContain("<Record");
		for (let i = 0; i < 2; i++)
			await c.post("/twilio/recording", {
				CallSid: "CA1",
				RecordingSid: "RE1",
				RecordingStatus: "completed",
				RecordingDuration: "23",
				RecordingUrl: "https://api.example.test/RE1",
			});
		await c.post("/twilio/recording", {
			CallSid: "CA1",
			RecordingSid: "RE2",
			RecordingStatus: "completed",
			RecordingDuration: "0",
		});
		expect(c.spooled.map((r) => r.reason)).toEqual([
			"brain_unreachable",
			"voicemail",
		]);
		expect(c.spooled[1]?.captured.need_summary).toBe(
			"Voicemail left, 23 seconds (recording RE1)",
		);
		expect(JSON.stringify(c.spooled)).not.toContain("https://");
	});
	test("the brain fails in the middle: the words so far are spooled without card numbers, and the caller hears the message", async () => {
		const socket = await talking();
		const card = ["4111", "1111", "1111", "1111"].join(" ");
		c.brain.turns.push(new BrainError("unreachable", "no_answer"));
		socket.prompt(`my number is ${card}`);
		await until(() => socket.got.some((m) => m.type === "end"));
		expect(c.spooled.length).toBe(1);
		expect(c.spooled[0]?.turns.map((t) => t.role)).toEqual([
			"assistant",
			"caller",
		]);
		expect(JSON.stringify(c.spooled)).not.toContain("1111 1111");
		socket.ws.close(1000);
		const after = await c.post("/twilio/after", { CallSid: "CA1" });
		expect(after.body).toContain("someone will call you back");
		await until(() => c.brain.of("end").length === 1);
		expect(c.brain.of("end")).toEqual([["end", "provider_failure"]]);
	});
	test("a card said over two turns before the brain fails is spooled without either half, nor its read-back", async () => {
		const socket = await talking();
		const half = ["4111", "1111"].join(" ");
		c.brain.turns.push([say("t2", `You said ${half}?`), end("t2")]);
		socket.prompt(`my card is ${half}`);
		await until(() => socket.finished() === 2);
		c.brain.turns.push(new BrainError("unreachable", "no_answer"));
		socket.prompt(["1111", "1111"].join(" "));
		await until(() => socket.got.some((m) => m.type === "end"));
		expect(c.spooled.length).toBe(1);
		expect(c.spooled[0]?.turns.length).toBeGreaterThanOrEqual(4);
		expect(JSON.stringify(c.spooled[0]?.turns)).not.toMatch(/\d{4}/);
	});
	test("the relay breaks while the caller is on the line: the message and the spool", async () => {
		const socket = await talking();
		socket.ws.close(4000);
		await until(() => c.brain.of("end").length === 1);
		const after = await c.post("/twilio/after", {
			CallSid: "CA1",
			From: CALLER,
			To: LINE,
			SessionStatus: "failed",
			ErrorCode: "64105",
		});
		expect(after.body).toContain("<Say>");
		expect(c.spooled.map((r) => r.reason)).toEqual(["relay_failed"]);
	});
	test("a call this process does not know (it restarted) is kept once and told", async () => {
		c = await startCarrier();
		const fields = {
			CallSid: "CA7",
			From: CALLER,
			To: LINE,
			SessionStatus: "failed",
		};
		expect((await c.post("/twilio/after", fields)).body).toContain("<Say>");
		expect((await c.post("/twilio/after", fields)).status).toBe(409);
		expect(c.spooled).toMatchObject([
			{ reason: "unknown_call", call: { from_e164: CALLER } },
		]);
	});
	test("a spool that cannot be written still answers the caller and is logged", async () => {
		c = await startCarrier({
			deps: {
				spool: {
					append: async () => {
						throw new Error("disk");
					},
					readPending: async () => ({ records: [], corrupt_lines: [] }),
					markReplayed: async () => undefined,
				},
			},
		});
		c.brain.up = false;
		expect((await c.ring()).body).toContain("<Say>");
		expect(c.logs("lead_spool_failed").length).toBe(1);
	});
	test("a brain that already knew the call is not talked to as if it were new", async () => {
		c = await startCarrier();
		c.brain.resumed = true;
		const { socket } = await c.call();
		await until(() => socket.got.some((m) => m.type === "end"));
		expect(c.spooled.length).toBe(1);
	});
});

test("no log line holds a number, a word of the call or a ticket", async () => {
	const socket = await talking();
	c.brain.turns.push(new BrainError("unreachable", "no_answer"));
	socket.prompt("my secret words");
	await until(() => socket.got.some((m) => m.type === "end"));
	const all = JSON.stringify(c.logged);
	for (const secret of [CALLER, LINE, "secret words", "ticket"])
		expect(all).not.toContain(secret);
});
