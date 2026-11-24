import { describe, expect, it } from "vitest";
import { VoiceboxVoice } from "../../../../src/adapters/voice/voicebox.js";

const signal = new AbortController().signal;
type Call = { url: string; init: RequestInit };

function fake(answer: () => Response): {
	calls: Call[];
	fetchImpl: typeof fetch;
} {
	const calls: Call[] = [];
	const fetchImpl = (async (url: string, init: RequestInit) => {
		calls.push({ url, init });
		return answer();
	}) as unknown as typeof fetch;
	return { calls, fetchImpl };
}

describe("the local voice box", () => {
	it("refuses a base URL that is not loopback", () => {
		for (const baseUrl of [
			"http://10.0.0.2:4399",
			"https://voice.example",
			"http://localhost.evil.example:1",
		])
			expect(() => new VoiceboxVoice({ baseUrl })).toThrow(/loopback/);
	});

	it("posts text and returns the audio", async () => {
		const { calls, fetchImpl } = fake(
			() => new Response(new Uint8Array([82, 73])),
		);
		const voice = new VoiceboxVoice({
			baseUrl: "http://127.0.0.1:4399",
			fetchImpl,
		});
		expect([...(await voice.synthesize({ text: "Hi.", signal }))]).toEqual([
			82, 73,
		]);
		expect(calls[0]?.url).toBe("http://127.0.0.1:4399/tts");
		expect(calls[0]?.init.body).toBe('{"text":"Hi."}');
	});

	it("posts audio and returns the words", async () => {
		const { calls, fetchImpl } = fake(() =>
			Response.json({ text: "a deck", confidence: 0.9, no_speech: 0.01 }),
		);
		const voice = new VoiceboxVoice({
			baseUrl: "http://127.0.0.1:4399",
			fetchImpl,
		});
		expect(await voice.transcribe({ audio: new Uint8Array([1]), signal })).toBe(
			"a deck",
		);
		expect(calls[0]?.url).toBe("http://127.0.0.1:4399/stt");
	});

	it("hears nothing in noise: a likely-silent clip is empty text", async () => {
		const { fetchImpl } = fake(() =>
			Response.json({ text: "Thank you.", confidence: 0.3, no_speech: 0.92 }),
		);
		const voice = new VoiceboxVoice({
			baseUrl: "http://127.0.0.1:4399",
			fetchImpl,
		});
		expect(await voice.transcribe({ audio: new Uint8Array([1]), signal })).toBe(
			"",
		);
	});

	it("any failure is a typed error with no text of the request in it", async () => {
		for (const answer of [
			() => new Response("no", { status: 500 }),
			() => Response.json({ words: 1 }),
			() => {
				throw new Error("secret words");
			},
		]) {
			const { fetchImpl } = fake(answer as () => Response);
			const voice = new VoiceboxVoice({
				baseUrl: "http://127.0.0.1:4399",
				fetchImpl,
			});
			await expect(
				voice.transcribe({ audio: new Uint8Array([1]), signal }),
			).rejects.toThrow("voice adapter failed");
		}
	});
});
