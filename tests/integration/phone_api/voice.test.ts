// Lane pushvoice (D-158): hold-to-talk on the phone. The recording is heard through the voice port
// (a fake here); only the words come back, for the owner to check before he sends them as an ask.
import { afterEach, describe, expect, test } from "vitest";
import type {
	SpeechMediaType,
	VoiceAdapter,
} from "../../../src/adapters/voice/port.js";
import { VoiceAdapterError } from "../../../src/adapters/voice/port.js";
import { ownerAgentTasks } from "../../../src/db/schema.js";
import {
	HEAR_PER_10_MIN,
	MAX_SPOKEN,
	spokenText,
} from "../../../src/owner/phone_api/routes_pushvoice.js";
import { MAX_VOICE_BYTES } from "../../../src/owner/phone_api/voice_clip.js";
import { draftMessage } from "../../../src/services/owner/crm_acts.js";
import { m4aClip, wavClip } from "../../support/voice_clips.js";
import { TEST_CARD } from "../services/support.js";
import { CONTACT, type Harness, harness, seed } from "./support.js";

/** A voice that hears what it is told to, and notes what it was given. */
class FakeVoice implements VoiceAdapter {
	heard: { bytes: number; media_type: SpeechMediaType | undefined }[] = [];
	spoken: string[] = [];
	fail: VoiceAdapterError | undefined;
	constructor(public words: string) {}
	async transcribe(request: {
		audio: Uint8Array;
		media_type?: SpeechMediaType;
	}): Promise<string> {
		this.heard.push({
			bytes: request.audio.length,
			media_type: request.media_type,
		});
		if (this.fail !== undefined) throw this.fail;
		return this.words;
	}
	async synthesize(request: { text: string }): Promise<Uint8Array> {
		this.spoken.push(request.text);
		if (this.fail !== undefined) throw this.fail;
		return new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0]);
	}
}

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});
const on = (): Harness => {
	if (h === undefined) throw new Error("no harness");
	return h;
};

async function hear(
	bytes: Uint8Array,
	options: { field?: string; extra?: Record<string, string> } = {},
) {
	const form = new FormData();
	for (const [name, value] of Object.entries(options.extra ?? {}))
		form.append(name, value);
	form.append(
		options.field ?? "audio",
		new Blob([new Uint8Array(bytes)]),
		"clip",
	);
	const req = new Request("http://x/", { method: "POST", body: form });
	const res = await on().app.inject({
		method: "POST",
		url: "/m/v1/voice/hear",
		headers: {
			authorization: `Bearer ${on().token}`,
			"content-type": req.headers.get("content-type") ?? "",
		},
		payload: Buffer.from(await req.arrayBuffer()),
	});
	return { status: res.statusCode, body: res.json() };
}

describe("voice on the phone (contract: pushvoice)", () => {
	test("off on the computer: the phone is told so, and nothing is heard", async () => {
		h = await harness();
		expect((await on().get("/voice")).body).toEqual({
			hear: false,
			speak: false,
			max_seconds: 60,
			max_bytes: MAX_VOICE_BYTES,
			formats: ["audio/wav", "audio/mp4"],
		});
		const r = await hear(wavClip(2_000));
		expect(r.status).toBe(503);
		expect(r.body.error).toBe("voice_off");
	});

	test("a WAV from an iPhone and an M4A from Android are heard; only the words come back", async () => {
		const voice = new FakeVoice("  What's on   tomorrow? ");
		h = await harness({ voice });
		expect((await on().get("/voice")).body).toMatchObject({
			hear: true,
			speak: true,
		});
		const wav = await hear(wavClip(3_000));
		expect(wav).toEqual({
			status: 200,
			body: { text: "What's on tomorrow?", seconds: 3 },
		});
		const m4a = await hear(m4aClip(4_500));
		expect(m4a.body).toEqual({ text: "What's on tomorrow?", seconds: 4.5 });
		const v1 = await hear(m4aClip(1_000, 1));
		expect(v1.status).toBe(200);
		expect(voice.heard.map((x) => x.media_type)).toEqual([
			"audio/wav",
			"audio/mp4",
			"audio/mp4",
		]);
		// Hearing makes no task: the owner sends the words himself, after reading them.
		expect(await on().surface.tasks()).toEqual([]);
	});

	test("limits: too long, too short, not audio, too big, wrong fields", async () => {
		const voice = new FakeVoice("hello");
		h = await harness({ voice });
		expect((await hear(wavClip(61_000))).body.error).toBe("too_long");
		expect((await hear(m4aClip(75_000))).status).toBe(422);
		expect((await hear(wavClip(100))).body.error).toBe("too_short");
		const notAudio = await hear(
			new TextEncoder().encode("just some text, not a recording"),
		);
		expect(notAudio).toMatchObject({
			status: 415,
			body: { error: "not_audio" },
		});
		// An M4A whose length cannot be read is refused (fail closed).
		const headless = m4aClip(2_000).slice(0, 300);
		expect((await hear(headless)).status).toBe(415);
		const big = new Uint8Array(MAX_VOICE_BYTES + 10);
		big.set(wavClip(1_000).subarray(0, 44));
		expect((await hear(big)).status).toBe(413);
		expect((await hear(wavClip(1_000), { field: "photo" })).status).toBe(400);
		expect((await hear(wavClip(1_000), { extra: { note: "x" } })).status).toBe(
			400,
		);
		const json = await on().post("/voice/hear", { audio: "AAAA" });
		expect(json.status).toBe(400);
		expect(voice.heard).toHaveLength(0);
	});

	test("the voice failing is a clear error, never a guess", async () => {
		const voice = new FakeVoice("x");
		h = await harness({ voice });
		voice.fail = new VoiceAdapterError("unavailable");
		expect((await hear(wavClip(1_000))).body.error).toBe("voice_failed");
		voice.fail = new VoiceAdapterError("bad_audio");
		expect((await hear(wavClip(1_000))).body.error).toBe("not_heard");
	});

	test(`at most ${HEAR_PER_10_MIN} recordings in ten minutes per phone`, async () => {
		h = await harness({ voice: new FakeVoice("x") });
		for (let i = 0; i < HEAR_PER_10_MIN; i += 1)
			expect((await hear(wavClip(500))).status).toBe(200);
		expect((await hear(wavClip(500))).body.error).toBe("busy");
	});

	test("a card number heard is taken out of the words", async () => {
		h = await harness({
			voice: new FakeVoice(`charge card ${TEST_CARD} please`),
		});
		const r = await hear(wavClip(1_000));
		expect(r.body.text).not.toContain(TEST_CARD);
		expect(r.body.text).toContain("[card number removed]");
	});

	test("no spoken approvals: a heard yes decides nothing, and sending it as an ask decides nothing", async () => {
		const voice = new FakeVoice("Yes, approve it. Send it.");
		h = await harness({ voice });
		await seed(on().deps);
		const drafted = await draftMessage(on().deps, {
			contact_id: CONTACT,
			channel: "sms",
			body: "We can come Tuesday.",
			idempotency_key: "k-voice",
		});
		expect(drafted.ok).toBe(true);
		const before = (await on().get("/approvals")).body.approvals;
		expect(before).toHaveLength(1);
		const calls: string[] = [];
		const spy = on().surface.voice;
		const heard = spy.heard.bind(spy);
		spy.heard = async (id, words) => {
			calls.push(words);
			return heard(id, words);
		};
		const r = await hear(wavClip(1_500));
		expect(r.body).toEqual({ text: "Yes, approve it. Send it.", seconds: 1.5 });
		expect(calls).toEqual([]);
		expect((await on().get("/approvals")).body.approvals).toEqual(before);
		// Sent as an ask, it is a request to the assistant (off here), never a decision.
		await on().post("/ask", { text: r.body.text });
		expect((await on().get("/approvals")).body.approvals).toEqual(before);
	});

	test("a finished answer is read aloud; nothing else is", async () => {
		const voice = new FakeVoice("x");
		h = await harness({ voice });
		const now = on().deps.clock.now();
		const DONE = "00000000-0000-4000-8000-00000000bb01";
		const RUNNING = "00000000-0000-4000-8000-00000000bb02";
		for (const [id, state, text] of [
			[DONE, "done", `Pat owes you money. Card ${TEST_CARD} was mentioned.`],
			[RUNNING, "running", null],
		] as const)
			await on().deps.db.insert(ownerAgentTasks).values({
				id,
				conversationId: id,
				source: "owner_phone",
				request: "Who owes me?",
				state,
				runnerId: "test",
				heartbeatAt: now,
				finalText: text,
				createdAt: now,
			});
		const res = await on().app.inject({
			method: "GET",
			url: `/m/v1/voice/reply/${DONE}`,
			headers: { authorization: `Bearer ${on().token}` },
		});
		expect(res.statusCode).toBe(200);
		expect(res.headers["content-type"]).toBe("audio/mpeg");
		expect(voice.spoken).toHaveLength(1);
		expect(voice.spoken[0]).not.toContain(TEST_CARD);
		expect((await on().get(`/voice/reply/${RUNNING}`)).status).toBe(409);
		expect((await on().get("/voice/reply/not-an-id")).status).toBe(404);
		expect(
			(await on().get("/voice/reply/00000000-0000-4000-8000-00000000bb09"))
				.status,
		).toBe(404);
	});

	test("a long answer is cut at a sentence and says the rest is on the screen", () => {
		const long = `${"This is a sentence. ".repeat(200)}`;
		const spoken = spokenText(long);
		expect(spoken.length).toBeLessThanOrEqual(MAX_SPOKEN + 40);
		expect(spoken.endsWith("The rest is on the screen.")).toBe(true);
		expect(spokenText("Short.")).toBe("Short.");
	});
});
