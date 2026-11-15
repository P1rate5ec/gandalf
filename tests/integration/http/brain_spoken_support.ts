// Helpers for brain_spoken.test.ts (wave 2 task 8, K-07): HTTP calls, the stored rows a
// /spoken report can change, scripted models, and NDJSON read line by line off a socket.
import type { AddressInfo } from "node:net";
import { and, asc, eq } from "drizzle-orm";
import { vi } from "vitest";
import type {
	LlmClient,
	LlmEvent,
	LlmRequest,
} from "../../../src/adapters/llm/port.js";
import { say } from "../../../src/adapters/llm/scripted.js";
import {
	auditEvents,
	callTurns,
	contacts,
	pendingActions,
} from "../../../src/db/schema.js";
import { CallLock } from "../../../src/http/brain/call_lock.js";
import { LiveCalls } from "../../../src/http/brain/live_calls.js";
import { nextMacrotask, until } from "../../support/until.js";
import { createTestDeps } from "../services/support.js";
import {
	AUTH,
	type BrainFixture,
	createBrainFixture,
	type Line,
	parseNdjson,
	startCall,
} from "./brain_support.js";

export const CA = { locale: { default_country: "CA" } };

/** The model proposes the caller's details; the server speaks the read-back (K-02). */
export const saveDetails: LlmEvent = {
	type: "tool_call",
	id: "s1",
	name: "save_caller_details",
	arguments: { full_name: "Ana Lima", phone: "416 555 0123" },
};

/** The newest confirmation id in the request's tool results. */
function lastConfirmationId(request: LlmRequest): string {
	let id = "";
	for (const m of request.messages) {
		if (m.role !== "tool") continue;
		const parsed = JSON.parse(m.content) as {
			data?: { confirmation_id?: string };
		};
		if (parsed.data?.confirmation_id !== undefined)
			id = parsed.data.confirmation_id;
	}
	return id;
}

/** The model tries to confirm the newest proposal. */
export const confirmLatest = {
	respond: (request: LlmRequest): LlmEvent[] => [
		{
			type: "tool_call",
			id: "c1",
			name: "confirm_action",
			arguments: { confirmation_id: lastConfirmationId(request) },
		},
	],
};

export function toolMessage(
	request: LlmRequest | undefined,
	name: string,
): Record<string, unknown> {
	const found = (request?.messages ?? []).filter(
		(m) => m.role === "tool" && m.name === name,
	);
	const last = found.at(-1);
	if (last === undefined || last.role !== "tool")
		throw new Error(`no ${name} tool message in the request`);
	return JSON.parse(last.content) as Record<string, unknown>;
}

export function assistantTexts(request: LlmRequest | undefined): string[] {
	return (request?.messages ?? []).flatMap((m) =>
		m.role === "assistant" ? [m.text] : [],
	);
}

/** One brain fixture per test, with the HTTP calls and stored rows a /spoken report touches. */
export class SpokenCalls {
	private current: BrainFixture | undefined;

	get fx(): BrainFixture {
		if (this.current === undefined) throw new Error("no fixture");
		return this.current;
	}

	async open(
		options: Parameters<typeof createBrainFixture>[0],
	): Promise<BrainFixture> {
		this.current = await createBrainFixture(options);
		return this.current;
	}

	async close(): Promise<void> {
		await this.current?.close();
		this.current = undefined;
	}

	/** Starts a call on a scripted model and plays one caller turn; returns that turn. */
	async oneTurn(llm: LlmClient, text = "What do you do?", config?: object) {
		await this.open({
			llm,
			...(config === undefined
				? {}
				: { services: await createTestDeps(config) }),
		});
		const { callId } = await startCall(this.fx.app);
		const first = await this.input(callId, { kind: "speech", text });
		if (first.res.statusCode !== 200) throw new Error("first input failed");
		return { callId, t1: turnOf(first.lines) };
	}

	post(url: string, payload: object) {
		return this.fx.app.inject({ method: "POST", url, headers: AUTH, payload });
	}

	async input(callId: string, payload: object) {
		const res = await this.post(`/v1/calls/${callId}/input`, payload);
		const lines = res.statusCode === 200 ? parseNdjson(res.body) : [];
		return { res, lines };
	}

	spoken(
		callId: string,
		turn_id: string,
		text: string,
		was_interrupted = false,
	) {
		return this.post(`/v1/calls/${callId}/spoken`, {
			turn_id,
			text,
			was_interrupted,
		});
	}

	private turns(callId: string, role: "assistant" | "caller") {
		return this.fx.deps.db
			.select()
			.from(callTurns)
			.where(and(eq(callTurns.callId, callId), eq(callTurns.role, role)))
			.orderBy(asc(callTurns.seq));
	}

	assistantRows(callId: string) {
		return this.turns(callId, "assistant");
	}

	callerRows(callId: string) {
		return this.turns(callId, "caller");
	}

	/** The newest stored assistant turn's text and interruption flag. */
	async lastAssistant(callId: string) {
		const row = (await this.assistantRows(callId)).at(-1);
		return { text: row?.text, was_interrupted: row?.wasInterrupted };
	}

	audits(callId: string) {
		return this.fx.deps.db
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.callId, callId))
			.orderBy(asc(auditEvents.id));
	}

	async actions(callId: string): Promise<string[]> {
		return (await this.audits(callId)).map((a) => a.action);
	}

	async auditData(callId: string, action: string): Promise<unknown> {
		return (await this.audits(callId)).find((a) => a.action === action)?.data;
	}

	pending(callId: string) {
		return this.fx.deps.db
			.select()
			.from(pendingActions)
			.where(eq(pendingActions.callId, callId));
	}

	async verifiedContacts() {
		return (await this.fx.deps.db.select().from(contacts)).filter(
			(c) => c.nameVerifiedAt !== null || c.phoneVerifiedAt !== null,
		);
	}
}

/** The turn id and the emitted text (say lines joined by one space) of a streamed turn. */
export function turnOf(lines: Line[]): { id: string; text: string } {
	return {
		id: String(lines.find((l) => l.type === "turn_end")?.turn_id),
		text: lines
			.filter((l) => l.type === "say")
			.map((l) => String(l.text))
			.join(" "),
	};
}

/** A gate the test opens: `wait` resolves once `open()` was called. */
export function gate(): { wait: Promise<void>; open: () => void } {
	let open: () => void = () => {};
	const wait = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { wait, open };
}

/** One claim on a call lock, as the server made it: settled once the lock answered. */
export interface LockClaim {
	kind: "turn" | "report";
	/** The lock answered: granted, or (a turn) refused with 409. */
	settled: boolean;
	granted: boolean;
}

/**
 * Watches the server's call locks and /end, so a test waits for the server to reach a point
 * (a report queued behind a turn, /end marking the call ending) instead of sleeping. The
 * spies pass every call through unchanged. Call `restore()` in afterEach.
 */
export function watchLocks() {
	const claims: LockClaim[] = [];
	let ends = 0;
	const wrap = <R>(kind: LockClaim["kind"], original: () => Promise<R>) =>
		function (this: CallLock): Promise<R> {
			const claim: LockClaim = { kind, settled: false, granted: false };
			claims.push(claim);
			const answer = original.call(this);
			void answer.then((release) => {
				claim.settled = true;
				claim.granted = release !== undefined;
			});
			return answer;
		};
	// The originals are read before spying: once spied, the prototype holds the spy.
	const passTurn = wrap("turn", CallLock.prototype.acquireTurn);
	const passReport = wrap("report", CallLock.prototype.acquireReport);
	const originalEnd = LiveCalls.prototype.end;
	const turnSpy = vi
		.spyOn(CallLock.prototype, "acquireTurn")
		.mockImplementation(passTurn);
	const reportSpy = vi
		.spyOn(CallLock.prototype, "acquireReport")
		.mockImplementation(passReport);
	const endSpy = vi
		.spyOn(LiveCalls.prototype, "end")
		.mockImplementation(function (this: LiveCalls, ...args) {
			ends += 1; // finalize sets `ending` synchronously inside this call
			return originalEnd.apply(this, args);
		});
	/**
	 * The `n`th claim of `kind` (1-based), once the server made it and the lock had every
	 * chance to answer at once: a free lock answers on an already resolved promise, which
	 * always runs before the next macrotask. `settled` false then means it really waits.
	 */
	const claimed = async (
		kind: LockClaim["kind"],
		n = 1,
	): Promise<LockClaim> => {
		const of = () => claims.filter((c) => c.kind === kind);
		await until(() => of().length >= n);
		await nextMacrotask();
		const claim = of()[n - 1];
		if (claim === undefined) throw new Error(`no ${kind} claim ${n}`);
		return claim;
	};
	return {
		claims,
		claimed,
		/** Resolves once the server has taken `/end` for a call (its `ending` is set). */
		ended: () => until(() => ends > 0),
		restore: () => {
			turnSpy.mockRestore();
			reportSpy.mockRestore();
			endSpy.mockRestore();
		},
	};
}

/** A request whose settling the test can observe without awaiting it. */
export function tracked(request: Promise<Response>) {
	return trackedResult(request);
}

/** `tracked` for any promise (an injected request, for example). */
export function trackedResult<T>(request: Promise<T>) {
	const state = { done: false, response: request };
	state.response = request.then((r) => {
		state.done = true;
		return r;
	});
	return state;
}

/**
 * The model timeout for a fixture whose model the test holds at a gate. The model's timer is
 * real (setTimeout across a real socket, where fake timers are unsound), and while the gate is
 * shut it runs for as long as the test takes to reach its next step, which a loaded machine
 * can stretch past the fixture's usual 2 s. These tests are not about the model timeout, so
 * it is set past any test timeout: the gate, not the clock, decides when the model answers.
 */
export const HELD_MODEL_TIMEOUT_MS = 3_600_000;

/**
 * The first model call streams "Sure thing. W" at once and the rest ("here is the job?")
 * only once `held` resolves; later calls say `later`.
 */
export function slowModel(held: Promise<void>, later = "Okay."): LlmClient {
	let calls = 0;
	return {
		async *stream(): AsyncGenerator<LlmEvent> {
			calls += 1;
			if (calls > 1) {
				yield* say(later);
				return;
			}
			for (const e of say("Sure thing. W").slice(0, -1)) yield e;
			await held;
			yield* say("here is the job?");
		},
	};
}

export async function listen(fx: BrainFixture) {
	// Counts the sockets the server has seen close, so a test can wait for it to notice a
	// client that went away instead of sleeping.
	let closed = 0;
	fx.app.server.on("connection", (socket) =>
		socket.once("close", () => {
			closed += 1;
		}),
	);
	await fx.app.listen({ host: "127.0.0.1", port: 0 });
	const { port } = fx.app.server.address() as AddressInfo;
	const base = `http://127.0.0.1:${port}`;
	const headers = { ...AUTH, "content-type": "application/json" };
	const post = (path: string, body: object, signal?: AbortSignal) =>
		fetch(`${base}${path}`, {
			method: "POST",
			headers,
			body: JSON.stringify(body),
			...(signal === undefined ? {} : { signal }),
		});
	const start = await post("/v1/calls", {
		provider: "t",
		provider_call_id: "s-1",
	});
	const startText = await start.text();
	const callId = String(JSON.parse(startText.split("\n")[0] ?? "{}").call_id);
	return { post, callId, closedSockets: () => closed };
}

/**
 * A call over a real socket whose first input turn is held open by a gate right after its
 * first say line ("Sure thing."). The caller must open the gate (in a `finally`).
 */
export async function gatedTurn(calls: SpokenCalls, signal?: AbortSignal) {
	const held = gate();
	const fx = await calls.open({
		llm: slowModel(held.wait),
		llm_timeout_ms: HELD_MODEL_TIMEOUT_MS,
	});
	const { post, callId, closedSockets } = await listen(fx);
	const res = await post(
		`/v1/calls/${callId}/input`,
		{ kind: "speech", text: "I need a quote" },
		signal,
	);
	if (res.status !== 200) {
		held.open();
		throw new Error(`gated input answered ${res.status}`);
	}
	const lines: Line[] = [];
	let firstSay: (line: Line) => void = () => {};
	const sawSay = new Promise<Line>((resolve) => {
		firstSay = resolve;
	});
	const reading = readLines(res, (line) => {
		lines.push(line);
		if (line.type === "say") firstSay(line);
	});
	reading.catch(() => {});
	// No deadline: a turn that never speaks fails here by name, a hang by the test timeout.
	const said = await Promise.race([
		sawSay,
		reading.then(() => {
			throw new Error("the turn stream ended before its first say line");
		}),
	]).catch((error: unknown) => {
		held.open();
		throw error;
	});
	return {
		post,
		callId,
		turnId: String(said.turn_id),
		open: held.open,
		reading,
		lines,
		closedSockets,
	};
}

/** Reads an NDJSON response as it arrives, calling `onLine` for each line. */
export async function readLines(
	res: Response,
	onLine: (line: Line) => void,
): Promise<void> {
	const reader = res.body?.getReader();
	if (reader === undefined) throw new Error("no body");
	const decoder = new TextDecoder();
	let buffer = "";
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		buffer += decoder.decode(value, { stream: true });
		let nl = buffer.indexOf("\n");
		while (nl >= 0) {
			const line = buffer.slice(0, nl);
			buffer = buffer.slice(nl + 1);
			if (line !== "") onLine(JSON.parse(line) as Line);
			nl = buffer.indexOf("\n");
		}
	}
}
