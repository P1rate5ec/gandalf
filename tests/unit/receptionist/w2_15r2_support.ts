// Helpers for the task 15 round-2 proofs (the security re-review's ER-1, ER-4 to ER-7 and the
// surviving mutations). Everything here is driven by gates the test opens and by an injected
// timer the test fires; nothing waits for real time.
//
// THE SEAM THIS ROUND DEFINES (ER-1, for the coordinator and the implementer): `io_timer`, an
// injected timer `{ after(ms): Promise<void> }` on `CallSessionDeps` and on `BrainAppDeps` (the
// brain hands its own to every session it creates and uses it in the keeper of ended calls).
// Every spool append and every capture retry is bounded by `io_timer.after(ms)` with
// 0 < ms <= MAX_IO_BOUND_MS; the default is a real timer, which no test uses. The field does not
// exist yet, so it is passed with a cast here and in the HTTP proofs (the smallest place).
import { ManualClock } from "../../../src/adapters/clock/manual.js";
import { SequentialIdGenerator } from "../../../src/adapters/ids/sequential.js";
import type {
	LlmClient,
	LlmEvent,
	LlmRequest,
} from "../../../src/adapters/llm/port.js";
import {
	ScriptedLlmClient,
	type ScriptedStep,
} from "../../../src/adapters/llm/scripted.js";
import type { ReplyJudge } from "../../../src/adapters/reply_judge/port.js";
import {
	type ReplyJudgeStep,
	ScriptedReplyJudge,
} from "../../../src/adapters/reply_judge/scripted.js";
import { parseBusinessConfig } from "../../../src/config/business.js";
import type { Database } from "../../../src/db/client.js";
import { createCallSession } from "../../../src/receptionist/call_session.js";
import type {
	CallSessionDeps,
	CallSessionParams,
	SessionLogger,
} from "../../../src/receptionist/types.js";
import { createPublicToolRegistry } from "../../../src/tools/public/index.js";
import type { ToolRegistry } from "../../../src/tools/registry.js";
import { createFailingTestDatabase } from "../../support/failing_db.js";
import { until } from "../../support/until.js";
import {
	CALLER,
	type Harness,
	loadLexicon,
	MemorySpool,
	START,
} from "./support.js";

/** The largest bound any spool append or capture retry may ask the injected timer for. */
export const MAX_IO_BOUND_MS = 10_000;

/** The injected timer's shape (ER-1); not yet a type of the code under test. */
export interface IoTimer {
	after(ms: number): Promise<void>;
}

/** A timer that fires only when the test says so; every request is recorded. */
export class GatedTimer implements IoTimer {
	readonly requested: number[] = [];
	private readonly pending: (() => void)[] = [];

	after(ms: number): Promise<void> {
		this.requested.push(ms);
		return new Promise<void>((resolve) => {
			this.pending.push(resolve);
		});
	}

	get waiting(): number {
		return this.pending.length;
	}

	/** Fires every timer requested so far. */
	fireAll(): void {
		for (const fire of this.pending.splice(0)) fire();
	}
}

/**
 * Waits for `promise`, firing the injected timer whenever something waits on it. A promise that
 * never settles and never asks the timer (an unbounded wait) fails by the test's own timeout.
 */
export async function settleFiring<T>(
	promise: Promise<T>,
	timer: GatedTimer,
): Promise<T> {
	const state = { done: false };
	const settled = promise.finally(() => {
		state.done = true;
	});
	settled.catch(() => undefined);
	for (;;) {
		await until(() => state.done || timer.waiting > 0);
		if (state.done) return settled;
		timer.fireAll();
	}
}

/** A promise that settles only when `release()` is called. */
export function hold(): { wait: Promise<void>; release: () => void } {
	let release: () => void = () => {};
	const wait = new Promise<void>((resolve) => {
		release = resolve;
	});
	return { wait, release };
}

/**
 * Holds the next `db.transaction(...)` started after `arm()` until `release()`: nothing of it has
 * reached the database, so other work on the one embedded connection goes on meanwhile.
 */
export class TransactionGate {
	held = false;
	private armed = false;
	private gate = hold();

	arm(): void {
		this.armed = true;
		this.gate = hold();
	}

	release(): void {
		this.armed = false;
		this.gate.release();
	}

	wrap(db: Database): Database {
		return new Proxy(db, {
			get: (target, prop) => {
				const value = Reflect.get(target, prop, target) as unknown;
				if (prop === "transaction" && typeof value === "function")
					return async (...args: unknown[]) => {
						if (this.armed) {
							this.armed = false;
							this.held = true;
							await this.gate.wait;
						}
						return (value as (...a: unknown[]) => unknown).apply(target, args);
					};
				return typeof value === "function"
					? (value as (...a: unknown[]) => unknown).bind(target)
					: value;
			},
		});
	}
}

/**
 * A session harness like `openSession`, with what the round-2 proofs need: a custom model client,
 * a reply judge, a registry, the injected timer and a gate on the session's transactions.
 */
export async function openRound2Session(
	options: {
		config?: unknown;
		steps?: ScriptedStep[];
		llm?: LlmClient;
		judge?: ReplyJudgeStep[];
		reply_judge?: ReplyJudge;
		registry?: ToolRegistry;
		io_timer?: IoTimer;
		logger?: SessionLogger;
		llm_timeout_ms?: number;
		is_simulated?: boolean;
	} = {},
): Promise<Harness & { transactions: TransactionGate }> {
	const database = await createFailingTestDatabase();
	const config = parseBusinessConfig(options.config ?? {});
	const transactions = new TransactionGate();
	const services = {
		db: transactions.wrap(database.db),
		clock: new ManualClock(START),
		ids: new SequentialIdGenerator(),
		config,
	};
	const scripted = new ScriptedLlmClient(options.steps ?? []);
	const judge = new ScriptedReplyJudge(options.judge ?? []);
	const spool = new MemorySpool();
	let tick = 0;
	const deps = {
		services,
		llm: options.llm ?? scripted,
		registry: options.registry ?? createPublicToolRegistry(),
		lexicon: loadLexicon(),
		spool,
		monotonic_ms: () => {
			tick += 5;
			return tick;
		},
		llm_timeout_ms: options.llm_timeout_ms ?? 3_600_000,
		reply_judge: options.reply_judge ?? judge,
		reply_judge_timeout_ms: 3_600_000,
		...(options.logger !== undefined ? { logger: options.logger } : {}),
		...(options.io_timer !== undefined ? { io_timer: options.io_timer } : {}),
	};
	const params: CallSessionParams = {
		provider: "sim",
		provider_call_id: "call-1",
		from_e164: CALLER,
		to_e164: null,
		is_simulated: options.is_simulated ?? true,
	};
	const sessionDeps: CallSessionDeps = deps;
	return {
		session: createCallSession(sessionDeps, params),
		scripted,
		judge,
		services,
		db: database.db,
		outage: database,
		spool,
		config,
		another: (extra = {}) =>
			createCallSession(sessionDeps, { ...params, ...extra }),
		close: () => database.close(),
		transactions,
	};
}

/**
 * The public registry with one method held: the next call of `method` (for `execute`, of tool
 * `tool`) records that it was reached and waits for `release()` before it runs.
 */
export function heldRegistry(
	method: "execute" | "confirmAndCommit",
	tool?: string,
	options: { armed?: boolean } = {},
): {
	registry: ToolRegistry;
	reached: () => boolean;
	release: () => void;
	arm: () => void;
	executed: string[];
} {
	const registry = createPublicToolRegistry();
	const gate = hold();
	const state = { reached: false, armed: options.armed ?? true };
	const executed: string[] = [];
	const realExecute = registry.execute.bind(registry);
	const realCommit = registry.confirmAndCommit.bind(registry);
	registry.execute = async (ctx, name, args, id) => {
		executed.push(name);
		if (
			method === "execute" &&
			state.armed &&
			(tool === undefined || tool === name)
		) {
			state.armed = false;
			state.reached = true;
			await gate.wait;
		}
		return realExecute(ctx, name, args, id);
	};
	registry.confirmAndCommit = async (ctx, input) => {
		if (method === "confirmAndCommit" && state.armed) {
			state.armed = false;
			state.reached = true;
			await gate.wait;
		}
		return realCommit(ctx, input);
	};
	return {
		registry,
		reached: () => state.reached,
		release: gate.release,
		arm: () => {
			state.armed = true;
		},
		executed,
	};
}

/**
 * A model whose first call is held at a gate and then returns `calls` (tool calls, with optional
 * text first); every later call speaks one short line.
 */
export class HeldModel implements LlmClient {
	readonly requests: LlmRequest[] = [];
	reached = false;
	private readonly gate = hold();

	constructor(
		private readonly calls: { id: string; name: string; args: unknown }[],
		private readonly text?: string,
	) {}

	release(): void {
		this.gate.release();
	}

	stream(request: LlmRequest): AsyncIterable<LlmEvent> {
		this.requests.push(structuredClone(request));
		const first = this.requests.length === 1;
		const self = this;
		return (async function* (): AsyncGenerator<LlmEvent> {
			if (!first) {
				yield { type: "text_delta", text: "Anything else?" };
				yield { type: "done" };
				return;
			}
			self.reached = true;
			await self.gate.wait;
			if (self.text !== undefined)
				yield { type: "text_delta", text: self.text };
			for (const call of self.calls)
				yield {
					type: "tool_call",
					id: call.id,
					name: call.name,
					arguments: call.args,
				};
			yield { type: "done" };
		})();
	}
}

/** Real timers, captured at import (as in tests/support/until.ts). */
const pollTimeout = globalThis.setTimeout;

/** Like `until`, for a condition that must read the database: no deadline of its own. */
export async function untilAsync(
	condition: () => Promise<boolean>,
): Promise<void> {
	while (!(await condition())) {
		await new Promise<void>((resolve) => pollTimeout(resolve, 5));
	}
}
