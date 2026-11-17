// Support for the D-030 call-cap proofs (w2_r3_*): CAP-1 to CAP-6.
//
// One harness: a migrated in-memory PGlite behind the statement hook (tests/support/hooked_db.ts),
// a manual clock, sequential ids, a scripted model with no steps (a greeting never asks the
// model, so a model request here would be a bug), and real (not simulated) calls, which are the
// only calls the caps count (Task 13b Part F, D-041).
//
// The new configuration key `limits.max_withheld_calls_per_day` does not exist yet. Configuration
// is passed to `parseBusinessConfig` as plain data (typed `unknown`), and the one read of the new
// key goes through `withheldLimitOf`, so typecheck stays green before the key exists.
import { asc } from "drizzle-orm";
import { ManualClock } from "../../../src/adapters/clock/manual.js";
import { SequentialIdGenerator } from "../../../src/adapters/ids/sequential.js";
import { ScriptedLlmClient } from "../../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import {
	type BusinessConfig,
	parseBusinessConfig,
} from "../../../src/config/business.js";
import { auditEvents, tasks } from "../../../src/db/schema.js";
import { createCallSession } from "../../../src/receptionist/call_session.js";
import { LINES } from "../../../src/receptionist/lines.js";
import type {
	CallSession,
	CallSessionDeps,
	SessionLogger,
} from "../../../src/receptionist/types.js";
import type { ServiceDeps } from "../../../src/services/deps.js";
import { createPublicToolRegistry } from "../../../src/tools/public/index.js";
import {
	createHookedTestDatabase,
	type HookedDatabase,
} from "../../support/hooked_db.js";
import { collect, loadLexicon, MemorySpool, said } from "./support.js";
// Round 3 (item 4): end() no longer waits for the owner alert; tests wait on the drain seam.
import {
	loadOwnerAlerts,
	type OwnerAlerts,
	withOwnerAlerts,
} from "./w2_r3c_owner_alerts_support.js";

/** Monday 2030-01-07 15:00 UTC, as in the other receptionist tests. */
export const START = new Date("2030-01-07T15:00:00.000Z");
export const DAY_MS = 86_400_000;

/** The greeting of a call that starts on the scripted fallback because a cap is over. */
export const GREETING_CAPPED = [
	"You're speaking with an automated AI assistant.",
	"Thanks for calling.",
	"I can take a message so the team can call you back.",
	"Could I have your name, please?",
];

/**
 * Caller IDs that normalise to "withheld" (src/services/caller_id.ts): missing, empty,
 * carrier placeholders, the Twilio sentinel, a SIP URI, a national number without "+",
 * and an E.164-looking value that is too short.
 */
export const WITHHELD_FORMS: readonly (string | null)[] = [
	null,
	"",
	"anonymous",
	"restricted",
	"+266696687",
	"sip:100@example.invalid",
	"4165550142",
	"+1416555",
];

/** A fake, valid caller ID in the 555-01xx fictional range: n in 0..99. */
export function identified(n: number): string {
	if (!Number.isInteger(n) || n < 0 || n > 99)
		throw new Error(`no fake number ${n}`);
	return `+1416555${(100 + n).toString().padStart(4, "0")}`;
}

/** The one read of the new key (absent from today's BusinessConfig type). */
export function withheldLimitOf(config: BusinessConfig): unknown {
	return (config.limits as unknown as Record<string, unknown>)
		.max_withheld_calls_per_day;
}

export type Path = "model" | "capped" | "other";

export interface CallOptions {
	/** Default false: a real call, the only kind the caps count. */
	simulated?: boolean;
}

export interface CapHarness {
	readonly db: HookedDatabase;
	readonly services: ServiceDeps & { clock: ManualClock };
	readonly scripted: ScriptedLlmClient;
	readonly spool: MemorySpool;
	/** Round 3: the owner alerts the sessions start (undefined while the seam does not exist). */
	readonly alerts: OwnerAlerts | undefined;
	/** Round 3: resolves once every owner alert started so far has settled (the drain seam). */
	drainAlerts(): Promise<void>;
	/** A new call on this database: real unless `simulated` (D-041: simulated calls are not counted). */
	call(from: string | null, options?: CallOptions): CallSession;
	/** Starts a call, greets it, and says which path the greeting put it on. */
	greet(
		from: string | null,
		options?: CallOptions,
	): Promise<{ session: CallSession; path: Path }>;
	/** Greets a call and ends it at once (the caller says nothing). */
	greetAndHangUp(from: string | null, options?: CallOptions): Promise<Path>;
	/** Every task row, oldest first. */
	tasks(): Promise<(typeof tasks.$inferSelect)[]>;
	/** Every audit row's action and data, oldest first. */
	audits(): Promise<{ action: string; data: unknown; callId: string | null }[]>;
	close(): Promise<void>;
}

export function pathOf(lines: string[]): Path {
	if (lines.at(-1) === LINES.open_question) return "model";
	if (JSON.stringify(lines) === JSON.stringify(GREETING_CAPPED))
		return "capped";
	return "other";
}

/**
 * Opens the harness. `config` is raw configuration data, validated by the real schema; or
 * `services_config` replaces the validated configuration outright (for the defence-in-depth
 * proofs that hand the session a configuration the schema never saw).
 */
export async function openCapHarness(
	options: {
		config?: unknown;
		services_config?: (parsed: BusinessConfig) => BusinessConfig;
		/** Round 3: owner alerts to use instead of a fresh one from the seam. */
		owner_alerts?: OwnerAlerts;
		/** Round 3: the sessions' logger. */
		logger?: SessionLogger;
	} = {},
): Promise<CapHarness> {
	const parsed = parseBusinessConfig(options.config ?? {});
	const config =
		options.services_config === undefined
			? parsed
			: options.services_config(parsed);
	const db = await createHookedTestDatabase();
	const services = {
		db: db.db,
		clock: new ManualClock(START),
		ids: new SequentialIdGenerator(),
		config,
	};
	const scripted = new ScriptedLlmClient([]);
	const spool = new MemorySpool();
	let tick = 0;
	const alerts =
		options.owner_alerts ??
		(await loadOwnerAlerts())?.createOwnerAlerts(
			options.logger === undefined ? {} : { logger: options.logger },
		);
	const base: CallSessionDeps = {
		services,
		llm: scripted,
		registry: createPublicToolRegistry(),
		lexicon: loadLexicon(),
		spool,
		monotonic_ms: () => {
			tick += 5;
			return tick;
		},
		llm_timeout_ms: 2_000,
		reply_judge: new ScriptedReplyJudge([]),
		reply_judge_timeout_ms: 1_500,
		...(options.logger === undefined ? {} : { logger: options.logger }),
	};
	const deps = withOwnerAlerts(base, alerts);
	let n = 0;
	const call = (
		from: string | null,
		options: CallOptions = {},
	): CallSession => {
		n += 1;
		return createCallSession(deps, {
			provider: "sim",
			provider_call_id: `cap-call-${n}`,
			from_e164: from,
			to_e164: null,
			is_simulated: options.simulated ?? false,
		});
	};
	const greet = async (from: string | null, options: CallOptions = {}) => {
		const session = call(from, options);
		const lines = said(await collect(session.greet()));
		return { session, path: pathOf(lines) };
	};
	return {
		db,
		services,
		scripted,
		spool,
		alerts,
		drainAlerts: async () => {
			await alerts?.drain();
		},
		call,
		greet,
		async greetAndHangUp(from, options) {
			const { session, path } = await greet(from, options);
			await session.end("caller_hangup");
			return path;
		},
		tasks: () => db.db.select().from(tasks).orderBy(asc(tasks.createdAt)),
		async audits() {
			const rows = await db.db
				.select()
				.from(auditEvents)
				.orderBy(asc(auditEvents.id));
			return rows.map((r) => ({
				action: r.action,
				data: r.data,
				callId: r.callId,
			}));
		},
		async close() {
			// Round 3: no alert of this harness outlives its database.
			await alerts?.drain();
			await db.close();
		},
	};
}

/** The `cap` named by each `spend_cap_reached` audit row, in order. */
export async function capsReached(h: CapHarness): Promise<unknown[]> {
	return (await h.audits())
		.filter((a) => a.action === "spend_cap_reached")
		.map((a) => (a.data as { cap?: unknown } | null)?.cap);
}

/** The cap words an owner alert may name (CAP-4); the title names exactly one. */
const CAP_WORDS = {
	shared: /\bshared\b/i,
	withheld: /\bwithheld\b/i,
	per_number: /\bper[- ]number\b/i,
} as const;
export type CapWord = keyof typeof CAP_WORDS;

/** Which caps a task's title names (an alert's title names exactly one). */
export function capsNamedBy(title: string): CapWord[] {
	return (Object.keys(CAP_WORDS) as CapWord[]).filter((word) =>
		CAP_WORDS[word].test(title),
	);
}
