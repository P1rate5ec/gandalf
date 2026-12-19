// Lane pushvoice (D-158): the fixed words of a push, and how a recording's length is read.
import { describe, expect, it } from "vitest";
import {
	readClip,
	speechType,
} from "../../../src/owner/phone_api/voice_clip.js";
import {
	ALLOWED_BODIES,
	keyOf,
	type Signal,
	wordsFor,
} from "../../../src/owner/push/signals.js";
import { m4aClip, wavClip } from "../../support/voice_clips.js";

const s = (kind: Signal["kind"], urgent = false): Signal => ({
	key: keyOf(kind, `${kind}-1`),
	kind,
	urgent,
	open: true,
});

describe("the words of a push", () => {
	it("one thing by its kind, several by their count, urgent said first", () => {
		expect(wordsFor([s("approval")])).toEqual({
			title: "Gandalf",
			body: "Something is waiting for your OK.",
			urgent: false,
		});
		expect(wordsFor([s("alert", true)]).title).toBe("Gandalf: urgent");
		expect(wordsFor([s("approval"), s("question")]).body).toBe(
			"2 things need you.",
		);
		expect(wordsFor([s("approval"), s("alert", true)]).body).toBe(
			"Urgent: 2 things need you.",
		);
		for (const kind of [
			"alert",
			"approval",
			"question",
			"reminder",
			"answer",
			"brief",
			"payment",
		] as const)
			expect(
				ALLOWED_BODIES.some((re) => re.test(wordsFor([s(kind)]).body)),
			).toBe(true);
	});

	it("keys hold no id in the clear and fit the table's rule", () => {
		const key = keyOf(
			"approval",
			"message:00000000-0000-4000-8000-0000000000c1",
		);
		expect(key).toMatch(/^[a-z_]{1,20}:[A-Za-z0-9_-]{1,80}$/);
		expect(key).not.toContain("0000000000c1");
		expect(keyOf("approval", "x")).toBe(keyOf("approval", "x"));
	});
});

describe("a recording's length, read from the file", () => {
	it("WAV and M4A (both movie header versions)", () => {
		expect(readClip(wavClip(2_000))).toEqual({
			ok: true,
			clip: { media_type: "audio/wav", duration_ms: 2_000 },
		});
		expect(readClip(wavClip(1_500, 44_100))).toMatchObject({
			ok: true,
			clip: { duration_ms: 1_500 },
		});
		expect(readClip(m4aClip(12_000))).toEqual({
			ok: true,
			clip: { media_type: "audio/mp4", duration_ms: 12_000 },
		});
		expect(readClip(m4aClip(12_000, 1))).toMatchObject({
			ok: true,
			clip: { duration_ms: 12_000 },
		});
	});

	it("refuses what it cannot read, and too long or too short", () => {
		expect(readClip(new Uint8Array(0))).toEqual({
			ok: false,
			why: "not_audio",
		});
		expect(readClip(new TextEncoder().encode("RIFF....WAVEjunk"))).toEqual({
			ok: false,
			why: "not_audio",
		});
		const compressed = wavClip(1_000);
		compressed[20] = 2; // ADPCM: not read here
		expect(readClip(compressed)).toEqual({ ok: false, why: "not_audio" });
		const zeroRate = wavClip(1_000);
		new DataView(zeroRate.buffer).setUint32(28, 0, true);
		expect(readClip(zeroRate).ok).toBe(false);
		const lying = m4aClip(1_000);
		new DataView(lying.buffer).setUint32(0, 0xffffff); // a box longer than the file
		expect(readClip(lying)).toEqual({ ok: false, why: "not_audio" });
		expect(readClip(wavClip(61_000))).toEqual({ ok: false, why: "too_long" });
		expect(readClip(m4aClip(200))).toEqual({ ok: false, why: "too_short" });
	});

	it("what the computer's voice says is WAV or MP3, or nothing the phone plays", () => {
		expect(speechType(wavClip(100))).toBe("audio/wav");
		expect(speechType(new Uint8Array([0x49, 0x44, 0x33, 4]))).toBe(
			"audio/mpeg",
		);
		expect(speechType(new Uint8Array([0xff, 0xfb, 0x90]))).toBe("audio/mpeg");
		expect(speechType(new TextEncoder().encode("<html>"))).toBeUndefined();
	});
});
