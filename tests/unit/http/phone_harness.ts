// The test phone's browser script, run in a vm with the smallest page it needs: elements that
// remember what was set, an audio clock the test moves, a microphone whose frames the test makes,
// and a brain whose streams the test writes line by line.
import vm from "node:vm";
import { BACKCHANNEL_WORDS } from "../../../src/domain/confirmation/index.js";
import { PHONE_JS } from "../../../src/http/phone/phone_script.js";

// biome-ignore lint/suspicious/noExplicitAny: a stand-in page, read by a script with no types
type Any = Record<string, any>;

function element(): Any {
	const el: Any = {
		dataset: {},
		style: {},
		hidden: false,
		disabled: false,
		checked: false,
		value: "",
		textContent: "",
		children: [] as Any[],
		width: 400,
		classList: { add() {}, remove() {} },
		setAttribute() {},
		querySelector: () => null,
		querySelectorAll: () => [],
		remove() {},
		append() {},
		replaceChildren() {},
		getContext: () => ({}),
	};
	el.childNodes = el.children;
	el.appendChild = (child: Any) => {
		el.children.push(child);
		return child;
	};
	return el;
}

export interface Sent {
	path: string;
	body: Any;
	at: number;
}

/** A brain stream the test feeds. */
export class Stream {
	private waiting: ((r: Any) => void) | undefined;
	private readonly queue: Any[] = [];
	status = 200;
	push(...lines: Any[]): void {
		const text = lines.map((l) => `${JSON.stringify(l)}\n`).join("");
		this.give({ done: false, value: new TextEncoder().encode(text) });
	}
	end(): void {
		this.give({ done: true, value: undefined });
	}
	private give(step: Any): void {
		const w = this.waiting;
		this.waiting = undefined;
		if (w !== undefined) w(step);
		else this.queue.push(step);
	}
	response(): Any {
		return {
			ok: this.status === 200,
			status: this.status,
			json: async () => ({}),
			body: {
				getReader: () => ({
					read: () =>
						new Promise<Any>((resolve) => {
							const next = this.queue.shift();
							if (next !== undefined) resolve(next);
							else this.waiting = resolve;
						}),
				}),
			},
		};
	}
}

export const CALL_ID = "00000000-0000-4000-8000-000000000001";
const FRAME = 512;

export async function openPhone() {
	const els = new Map<string, Any>();
	const $ = (id: string): Any => {
		const known = els.get(id) ?? element();
		els.set(id, known);
		return known;
	};
	const sent: Sent[] = [];
	const streams: Stream[] = [];
	const nodes: Any[] = [];
	const clock = { now: 0, suspended: false };
	const heard: string[] = [];
	let mic: Any = {};
	class AudioCtx {
		destination = {};
		audioWorklet = { addModule: async () => {} };
		get currentTime() {
			return clock.now;
		}
		createGain() {
			return { connect() {} };
		}
		createAnalyser() {
			return { connect() {}, frequencyBinCount: 1, getByteTimeDomainData() {} };
		}
		createMediaStreamSource() {
			return { connect() {} };
		}
		createBufferSource() {
			const node: Any = { connect() {}, start() {}, stop() {} };
			nodes.push(node);
			return node;
		}
		async decodeAudioData() {
			return { duration: 2 };
		}
		async resume() {
			clock.suspended = false;
		}
		async suspend() {
			clock.suspended = true;
		}
		close() {}
	}
	const answered = (body: Any): Any => ({
		ok: true,
		status: 200,
		json: async () => body,
		arrayBuffer: async () => new ArrayBuffer(4),
	});
	const fetchStub = async (path: string, init?: Any): Promise<Any> => {
		if (path === "/api/config")
			return answered({
				voice: true,
				model: "m",
				caller_id: "+1",
				inspection_url: null,
				timezone: "America/Toronto",
				backchannels: BACKCHANNEL_WORDS,
			});
		if (path === "/api/speak") return answered({});
		if (path === "/api/hear") return answered({ text: heard.shift() ?? "" });
		if (path.endsWith("/record"))
			return { ok: false, status: 404, json: async () => ({}) };
		sent.push({
			path: path.replace(`/api/calls/${CALL_ID}`, ""),
			body: JSON.parse(String(init?.body ?? "{}")),
			at: performance.now(),
		});
		if (path.endsWith("/spoken") || path.endsWith("/end"))
			return answered({ end_reason: "caller_hangup", turn_count: 1 });
		const stream = new Stream();
		streams.push(stream);
		await new Promise((r) => setTimeout(r, 0));
		return stream.response();
	};
	const body = element();
	const context: Any = {
		document: {
			body,
			getElementById: $,
			createElement: element,
			querySelectorAll: () => [],
			addEventListener() {},
		},
		navigator: {
			mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) },
		},
		AudioContext: AudioCtx,
		AudioWorkletNode: class {
			port: Any = {};
			constructor() {
				mic = this.port;
			}
		},
		fetch: fetchStub,
		performance,
		TextDecoder,
		setTimeout,
		clearTimeout,
		setInterval: () => 0,
		requestAnimationFrame() {},
		localStorage: { getItem: () => null, setItem() {} },
		console,
	};
	context.window = {
		matchMedia: () => ({ matches: true }),
		addEventListener() {},
		AudioContext: AudioCtx,
	};
	vm.runInNewContext(PHONE_JS, context);
	const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
	await tick();
	const frames = (count: number, level: number): void => {
		for (let i = 0; i < count; i++)
			mic.onmessage({ data: new Float32Array(FRAME).fill(level) });
	};
	return {
		$,
		sent,
		streams,
		nodes,
		clock,
		tick,
		state: () => body.dataset.state as string,
		/** The caller makes a sound of this many frames (32 ms each). */
		sound: (count: number) => frames(count, 0.2),
		quiet: (count: number) => frames(count, 0),
		/** What the recogniser will answer next. */
		willHear: (text: string) => heard.push(text),
		/** Waits until the condition holds (2 s at most). */
		async until(what: () => boolean): Promise<void> {
			for (let i = 0; i < 400 && !what(); i++) await tick();
			if (!what()) throw new Error("the page never got there");
		},
		inputs: () => sent.filter((s) => s.path === "/input"),
		/** A call that has been answered, whose greeting has been played and reported. */
		async dial() {
			$("orb").onclick();
			await this.until(() => streams.length === 1);
			await this.play(0, "turn-1", ["Hello."]);
		},
		/** Streams a whole turn of these sentences and plays every one. */
		async play(n: number, turn_id: string, texts: string[], expect = "open") {
			const before = nodes.length;
			streams[n]?.push(
				...(n === 0 ? [{ type: "call", call_id: CALL_ID }] : []),
				...texts.map((text) => ({ type: "say", turn_id, text })),
				{ type: "turn_end", turn_id, expect, metrics: null },
			);
			streams[n]?.end();
			for (let i = 0; i < texts.length; i++) {
				await this.until(() => nodes.length === before + i + 1);
				clock.now += 2;
				nodes[before + i]?.onended();
			}
			await this.until(() => body.dataset.state === "listening");
		},
	};
}
