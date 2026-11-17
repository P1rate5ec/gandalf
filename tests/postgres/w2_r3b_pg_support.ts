// D-030 round 2: shared helpers for the call-cap proofs on a real PostgreSQL server. Run only
// through `pnpm test:pg`. Nothing here waits for an amount of time: every wait is for a
// condition, and the test's own timeout is the only deadline.
import { expect } from "vitest";
import type { Clock } from "../../src/adapters/clock/port.js";
import { SequentialIdGenerator } from "../../src/adapters/ids/sequential.js";
import { ScriptedLlmClient } from "../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../src/adapters/reply_judge/scripted.js";
import { parseBusinessConfig } from "../../src/config/business.js";
import type { Database } from "../../src/db/client.js";
import {
	applyRuntimeGrants,
	checkRuntimeRole,
} from "../../src/db/runtime_role.js";
import { createCallSession } from "../../src/receptionist/call_session.js";
import type {
	CallSession,
	SessionLogger,
} from "../../src/receptionist/types.js";
import { createPublicToolRegistry } from "../../src/tools/public/index.js";
import { until } from "../support/until.js";
import {
	collect,
	loadLexicon,
	MemorySpool,
	said,
} from "../unit/receptionist/support.js";
import { type Path, pathOf } from "../unit/receptionist/w2_r3_caps_support.js";
import {
	loadOwnerAlerts,
	type OwnerAlerts,
	withOwnerAlerts,
} from "../unit/receptionist/w2_r3c_owner_alerts_support.js";
import type { ScratchPg } from "./support.js";

/** Round 3 (item 4): the drain seam's module, or undefined while it does not exist. */
const ownerAlertsModule = await loadOwnerAlerts();

export type BusinessConfig = ReturnType<typeof parseBusinessConfig>;

export const capConfig = (
	withheld: number,
	shared: number,
	perNumber: number,
): BusinessConfig =>
	parseBusinessConfig({
		limits: {
			max_withheld_calls_per_day: withheld,
			max_calls_per_day: shared,
			max_calls_per_number_per_day: perNumber,
		},
	});

/** The runtime role the app runs as, granted and checked as in production. */
export async function grantRuntime(scratch: ScratchPg): Promise<void> {
	const c = await scratch.client("owner");
	try {
		const roles = {
			runtime_role: scratch.runtime_role,
			owner_role: scratch.owner_role,
		};
		expect(await applyRuntimeGrants(c, roles)).toMatchObject({ ok: true });
		expect(
			await checkRuntimeRole(async (s, p) => (await c.query(s, p)).rows, roles),
		).toEqual([]);
	} finally {
		await c.end();
	}
}

/**
 * A clock whose every reading is 1 ms later than the one before, so concurrent calls get
 * distinct start times in the order they read the clock (the order their rows land in is
 * decided by the server, not by this clock).
 */
export class TickingClock implements Clock {
	#ms: number;
	constructor(start: Date) {
		this.#ms = start.getTime();
	}
	now(): Date {
		this.#ms += 1;
		return new Date(this.#ms);
	}
	jump(ms: number): void {
		this.#ms += ms;
	}
}

/**
 * Builds call sessions that share one id generator (one per database, never one per call).
 * Round 3: they also share one owner-alerts object (the drain seam, when it exists); `drain()`
 * waits for their alerts, since end() no longer does.
 */
export function sessionFactory(
	prefix: string,
	options: { alerts?: OwnerAlerts; logger?: SessionLogger } = {},
) {
	const ids = new SequentialIdGenerator();
	const lexicon = loadLexicon();
	const alerts =
		options.alerts ??
		ownerAlertsModule?.createOwnerAlerts(
			options.logger === undefined ? {} : { logger: options.logger },
		);
	let n = 0;
	const make = (
		db: Database,
		clock: Clock,
		config: BusinessConfig,
		from: string | null,
		provider_call_id?: string,
	): CallSession => {
		n += 1;
		return createCallSession(
			withOwnerAlerts(
				{
					services: { db, clock, ids, config },
					llm: new ScriptedLlmClient([]),
					registry: createPublicToolRegistry(),
					lexicon,
					spool: new MemorySpool(),
					monotonic_ms: () => 0,
					llm_timeout_ms: 2_000,
					reply_judge: new ScriptedReplyJudge([]),
					reply_judge_timeout_ms: 1_500,
					...(options.logger === undefined ? {} : { logger: options.logger }),
				},
				alerts,
			),
			{
				provider: "sim",
				provider_call_id: provider_call_id ?? `${prefix}-${n}`,
				from_e164: from,
				to_e164: null,
				is_simulated: false,
			},
		);
	};
	return Object.assign(make, {
		alerts,
		/** Resolves once every owner alert these sessions started has settled. */
		drain: async (): Promise<void> => {
			await alerts?.drain();
		},
	});
}

/** The greeting's path once it has been spoken. */
export async function greetingPath(session: CallSession): Promise<Path> {
	return pathOf(said(await collect(session.greet())));
}

/** Server sessions on the scratch database that are waiting for a lock right now. */
export async function lockWaiters(scratch: ScratchPg): Promise<number[]> {
	const rows = await scratch.admin(
		"select pid from pg_stat_activity where datname = $1 and wait_event_type = 'Lock' order by pid",
		[scratch.database],
	);
	return rows.map((r) => Number(r.pid));
}

/**
 * Resolves once exactly `count` sessions wait for a lock; throws if `pending` settles first
 * (the step that should be waiting never waited).
 */
export async function waitForLockWaiters(
	scratch: ScratchPg,
	count: number,
	pending: Promise<unknown>,
	what: string,
): Promise<number[]> {
	let settled = false;
	const done = (): void => {
		settled = true;
	};
	pending.then(done, done);
	for (;;) {
		const waiting = await lockWaiters(scratch);
		if (waiting.length === count) return waiting;
		if (settled) throw new Error(`${what}: it never waited for a lock`);
		await onePollTick();
	}
}

/** One turn of `until`'s poll: orders the next check after a short pause, asserts nothing. */
export async function onePollTick(): Promise<void> {
	let first = true;
	await until(() => {
		const go = !first;
		first = false;
		return go;
	});
}

/** Watches a promise without turning its rejection into an unhandled one. */
export function watch<T>(p: Promise<T>): {
	promise: Promise<T>;
	done: () => boolean;
} {
	let settled = false;
	const mark = (): void => {
		settled = true;
	};
	p.then(mark, mark);
	return { promise: p, done: () => settled };
}
