// The owner page's script, run for real against a small fake browser: no model, no sound.
import vm from "node:vm";
import { expect, test } from "vitest";
import { CAPTURE_JS, OWNER_JS } from "../../../src/owner/http/page_script.js";

const TOKEN = "t".repeat(40);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// biome-ignore lint/suspicious/noExplicitAny: a fake browser
type Any = any;

function browser() {
	const nodes = new Map<string, Any>();
	const node = (): Any => ({
		dataset: {},
		children: [] as Any[],
		textContent: "",
		value: "",
		appendChild(child: Any) {
			this.children.push(child);
		},
		append(...more: Any[]) {
			this.children.push(...more);
		},
		replaceChildren(...more: Any[]) {
			this.children = more;
		},
		contains: () => false,
		setAttribute: () => undefined,
		get firstChild() {
			return this.children[0];
		},
	});
	const calls: { path: string; headers: Any; body: Any }[] = [];
	const answers: Record<string, Any> = {
		"/api/config": { model: "m", off_reason: null, voice: true, drivers: [] },
		"/api/state": { tasks: [], approvals: [], questions: [] },
		"/api/voice/next": { asked: null },
		"/api/voice/spoken": { listening: true },
		"/api/say": { task_id: "t1" },
		"/api/hear": { text: "" },
		"/api/tasks/t1": { state: "running", runs: [], steps: [], live: false },
	};
	let push: (text: string) => void = () => undefined;
	let mic: (data: Float32Array) => void = () => undefined;
	let endSpeech: () => void = () => undefined;
	class FakeAudio {
		destination = {};
		audioWorklet = { addModule: async () => undefined };
		resume() {}
		close() {}
		createMediaStreamSource() {
			return { connect: () => undefined };
		}
		async decodeAudioData() {
			return {};
		}
		createBufferSource() {
			const source: Any = { connect: () => undefined, start: () => undefined };
			endSpeech = () => source.onended();
			return source;
		}
	}
	class FakeWorklet {
		port: Any = {};
		constructor() {
			mic = (data) => this.port.onmessage({ data });
		}
	}
	const storage = new Map<string, string>();
	const context: Any = {
		document: {
			body: node(),
			getElementById: (id: string) => {
				if (!nodes.has(id)) nodes.set(id, node());
				return nodes.get(id);
			},
			createElement: node,
			createTextNode: (text: string) => ({ textContent: text }),
		},
		location: { hash: `#token=${TOKEN}` },
		history: { replaceState: () => undefined },
		sessionStorage: {
			setItem: (k: string, v: string) => storage.set(k, v),
			getItem: (k: string) => storage.get(k) ?? null,
		},
		navigator: {
			mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) },
		},
		AudioContext: FakeAudio,
		AudioWorkletNode: FakeWorklet,
		TextDecoder,
		setTimeout,
		clearTimeout,
		setInterval,
		clearInterval,
		fetch: async (path: string, options: Any) => {
			calls.push({ path, headers: options.headers, body: options.body });
			if (path === "/api/events")
				return {
					ok: true,
					body: new ReadableStream({
						start(controller) {
							push = (text) =>
								controller.enqueue(new TextEncoder().encode(text));
							push(": from 5\n\n");
						},
					}),
				};
			return {
				ok: true,
				json: async () => answers[path] ?? {},
				arrayBuffer: async () => new ArrayBuffer(1),
			};
		},
	};
	context.window = context;
	vm.createContext(context);
	vm.runInContext(OWNER_JS, context);
	return {
		answers,
		calls,
		$: (id: string) => context.document.getElementById(id),
		state: () => context.document.body.dataset.state,
		event: (e: Any) => push(`id: ${e.id}\ndata: ${JSON.stringify(e)}\n\n`),
		say: (seconds = 0.5) => {
			for (let i = 0; i < seconds / 0.032; i++)
				mic(new Float32Array(512).fill(0.3));
		},
		hush: () => {
			for (let i = 0; i < 30; i++) mic(new Float32Array(512));
		},
		endSpeech: () => endSpeech(),
		did: (path: string) => calls.filter((c) => c.path === path),
	};
}
const APPROVAL = {
	request_id: "r1",
	kind: "approval",
	ref_id: "a1",
	speak: "booker wants to book. Do you approve?",
};

test("the capture worklet parses, and the page starts with its token and nothing else", async () => {
	new vm.Script(CAPTURE_JS);
	const page = browser();
	await wait(20);
	expect(page.state()).toBe("idle");
	for (const call of page.calls)
		expect(call.headers.authorization).toBe(`Bearer ${TOKEN}`);
	expect(page.$("orb").disabled).toBe(false);
});

test("an approval is spoken unprompted; what it hears of itself is dropped; the next words answer it", async () => {
	const page = browser();
	await wait(20);
	page.$("orb").onclick();
	await wait(20);
	page.answers["/api/voice/next"] = { asked: { ...APPROVAL } };
	page.event({ id: 6, kind: "approval_requested", ref_id: "a1", speak: "x" });
	await wait(30);
	expect(page.did("/api/speak")[0]?.body).toContain("Do you approve?");
	expect(page.state()).toBe("speaking");
	page.say();
	page.hush();
	expect(page.did("/api/hear")).toEqual([]);
	expect(page.did("/api/voice/spoken")).toEqual([]);
	page.endSpeech();
	await wait(420);
	expect(page.did("/api/voice/spoken")[0]?.body).toContain("r1");
	expect(page.$("state").textContent).toBe("Say yes or no");
	page.answers["/api/hear"] = { text: "yes", outcome: "approved" };
	page.answers["/api/voice/next"] = { asked: null };
	page.say();
	page.hush();
	await wait(30);
	expect(page.did("/api/hear")[0]?.headers["x-asked"]).toBe("r1");
	expect(page.did("/api/speak")[1]?.body).toContain("Approved.");
	expect(page.did("/api/say")).toEqual([]);
});

test("a request that arrives while the owner is talking waits, and does not take those words", async () => {
	const page = browser();
	await wait(20);
	page.$("orb").onclick();
	await wait(20);
	page.say();
	page.answers["/api/voice/next"] = { asked: { ...APPROVAL } };
	page.event({ id: 6, kind: "approval_requested", ref_id: "a1", speak: "x" });
	await wait(30);
	expect(page.did("/api/speak")).toEqual([]);
	page.answers["/api/hear"] = { text: "look up Pat" };
	page.hush();
	await wait(30);
	expect(page.did("/api/hear")[0]?.headers["x-asked"]).toBeUndefined();
	expect(page.did("/api/say")[0]?.body).toContain("look up Pat");
	expect(page.did("/api/speak")[0]?.body).toContain("Do you approve?");
});

test("the final answer is said aloud", async () => {
	const page = browser();
	await wait(20);
	page.$("orb").onclick();
	await wait(20);
	page.event({
		id: 7,
		kind: "task_finished",
		ref_id: null,
		speak: "Two leads.",
	});
	await wait(30);
	expect(page.did("/api/speak")[0]?.body).toContain("Two leads.");
});

test("control of the computer is shown and said: for what, how long, and when it ends", async () => {
	const page = browser();
	await wait(20);
	page.$("orb").onclick();
	const at = (seconds_left: number) => ({
		tasks: [],
		approvals: [],
		questions: [],
		control:
			seconds_left > 0
				? [{ task_id: "t1", task: "tidy my notes", seconds_left }]
				: [],
	});
	page.answers["/api/state"] = at(900);
	page.event({ id: 8, kind: "approval_answered", ref_id: "a1", speak: "" });
	await wait(900);
	expect(page.$("control").textContent).toContain("tidy my notes. 15 minutes");
	const spoken = () =>
		page
			.did("/api/speak")
			.map((c) => c.body)
			.join(" ");
	expect(spoken()).toContain("control of the computer for: tidy my notes");
	page.endSpeech();
	page.answers["/api/state"] = at(0);
	await wait(3200);
	expect(page.$("control").textContent).toBe("");
	page.$("stop").onclick();
	await wait(20);
	expect(page.did("/api/say")[0]?.body).toContain('"stop"');
	// Each sentence is spoken in turn; the fake voice needs telling that one ended.
	for (let i = 0; i < 4 && !spoken().includes("no longer control"); i++) {
		page.endSpeech();
		await wait(400);
	}
	expect(spoken()).toContain("I no longer control the computer.");
});
