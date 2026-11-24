import { readFileSync } from "node:fs";
import { asc, eq } from "drizzle-orm";
import { ManualClock } from "../../../src/adapters/clock/manual.js";
import { SequentialIdGenerator } from "../../../src/adapters/ids/sequential.js";
import type { LlmRequest } from "../../../src/adapters/llm/port.js";
import {
	ScriptedLlmClient,
	type ScriptedStep,
	say,
} from "../../../src/adapters/llm/scripted.js";
import type { ReplyJudge } from "../../../src/adapters/reply_judge/port.js";
import {
	type ReplyJudgeStep,
	ScriptedReplyJudge,
} from "../../../src/adapters/reply_judge/scripted.js";
import type {
	LeadSpool,
	SpoolReadResult,
	SpoolRecord,
} from "../../../src/adapters/spool/port.js";
import {
	type BusinessConfig,
	parseBusinessConfig,
} from "../../../src/config/business.js";
import type { Database } from "../../../src/db/client.js";
import { auditEvents, callTurns } from "../../../src/db/schema.js";
import {
	type EmergencyLexicon,
	parseEmergencyLexicon,
} from "../../../src/domain/safety/index.js";
import { createCallSession } from "../../../src/receptionist/call_session.js";
import type {
	CallSession,
	CallSessionParams,
	OutputEvent,
	SessionLogger,
} from "../../../src/receptionist/types.js";
import type { ServiceDeps } from "../../../src/services/deps.js";
import { createPublicToolRegistry } from "../../../src/tools/public/index.js";
import type { ToolRegistry } from "../../../src/tools/registry.js";
import {
	createFailingTestDatabase,
	type SwitchableDatabase,
} from "../../support/failing_db.js";

export const START = new Date("2030-01-07T15:00:00.000Z");
export const CALLER = "+14165550101";

export function loadLexicon(): EmergencyLexicon {
	const text = readFileSync(
		new URL("../../../references/emergency_lexicon.yaml", import.meta.url),
		"utf8",
	);
	const parsed = parseEmergencyLexicon(text);
	if (!parsed.ok) throw new Error(parsed.error.message);
	return parsed.value;
}

export class MemorySpool implements LeadSpool {
	readonly records: SpoolRecord[] = [];
	async append(record: SpoolRecord): Promise<void> {
		this.records.push(structuredClone(record));
	}
	async readPending(): Promise<SpoolReadResult> {
		return { records: [...this.records], corrupt_lines: [] };
	}
	async markReplayed(): Promise<void> {}
}

export interface Harness {
	session: CallSession;
	scripted: ScriptedLlmClient;
	/** The reply judge's stand-in (K-04); empty unless `judge` steps are given. */
	judge: ScriptedReplyJudge;
	services: ServiceDeps & { clock: ManualClock };
	db: Database;
	outage: SwitchableDatabase;
	spool: MemorySpool;
	config: BusinessConfig;
	/** Opens another session on the same database (same deps). */
	another(params?: Partial<CallSessionParams>): CallSession;
	close(): Promise<void>;
}

export async function openSession(
	options: {
		config?: unknown;
		steps?: ScriptedStep[];
		from?: string | null;
		llm_timeout_ms?: number;
		model_failures_tolerated?: number;
		logger?: SessionLogger;
		/** A registry other than the public one (for test tools); defaults to the public registry. */
		registry?: ToolRegistry;
		/** Steps for the reply judge's stand-in (K-04); default none. */
		judge?: ReplyJudgeStep[];
		/** A reply judge other than the scripted stand-in (task 10: one that never settles). */
		reply_judge?: ReplyJudge;
		reply_judge_timeout_ms?: number;
		/**
		 * Task 13b Part F: the call cap counts only calls not marked simulated. Default true (as
		 * before); false opens real calls, for tests whose earlier calls must count toward a cap.
		 * `another()` inherits it.
		 */
		is_simulated?: boolean;
	} = {},
): Promise<Harness> {
	const database = await createFailingTestDatabase();
	const config = parseBusinessConfig(options.config ?? {});
	const services = {
		db: database.db,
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
		llm: scripted,
		registry: options.registry ?? createPublicToolRegistry(),
		lexicon: loadLexicon(),
		spool,
		monotonic_ms: () => {
			tick += 5;
			return tick;
		},
		llm_timeout_ms: options.llm_timeout_ms ?? 2_000,
		...(options.model_failures_tolerated === undefined
			? {}
			: { model_failures_tolerated: options.model_failures_tolerated }),
		reply_judge: options.reply_judge ?? judge,
		reply_judge_timeout_ms: options.reply_judge_timeout_ms ?? 1_500,
		...(options.logger !== undefined ? { logger: options.logger } : {}),
	};
	const params: CallSessionParams = {
		provider: "sim",
		provider_call_id: "call-1",
		from_e164: options.from === undefined ? CALLER : options.from,
		to_e164: null,
		is_simulated: options.is_simulated ?? true,
	};
	return {
		session: createCallSession(deps, params),
		scripted,
		judge,
		services,
		db: database.db,
		outage: database,
		spool,
		config,
		another: (extra = {}) => createCallSession(deps, { ...params, ...extra }),
		close: () => database.close(),
	};
}

export async function collect(
	events: AsyncIterable<OutputEvent>,
): Promise<OutputEvent[]> {
	const out: OutputEvent[] = [];
	for await (const event of events) out.push(event);
	return out;
}

export function said(events: OutputEvent[]): string[] {
	return events.flatMap((e) => (e.type === "say" ? [e.text] : []));
}

export function actions(events: OutputEvent[]): string[] {
	return events.flatMap((e) => (e.type === "action" ? [e.action.kind] : []));
}

export function turnIdOf(events: OutputEvent[]): string {
	const end = events.find((e) => e.type === "turn_end");
	if (end === undefined || end.type !== "turn_end")
		throw new Error("no turn_end");
	return end.turn_id;
}

/** Audit actions recorded so far, in order. */
export async function auditActions(harness: Harness): Promise<string[]> {
	return (await auditOf(harness.db)).map((a) => a.action);
}

/** The JSON content of the newest tool message for `tool_name` in a model request. */
export function toolMessageOf(
	request: LlmRequest | undefined,
	tool_name: string,
): string {
	const found = (request?.messages ?? []).filter(
		(m) => m.role === "tool" && m.name === tool_name,
	);
	const last = found.at(-1);
	if (last === undefined || last.role !== "tool")
		throw new Error(`no ${tool_name} tool message in the request`);
	return last.content;
}

export async function auditOf(
	db: Database,
): Promise<{ action: string; data: unknown }[]> {
	const rows = await db.select().from(auditEvents).orderBy(asc(auditEvents.id));
	return rows.map((r) => ({ action: r.action, data: r.data }));
}

export async function turnsOf(db: Database, callId: string) {
	return db
		.select()
		.from(callTurns)
		.where(eq(callTurns.callId, callId))
		.orderBy(asc(callTurns.seq));
}

/**
 * A scripted model call that calls tools (ids must be unique within a call).
 * `speak` is text the model itself streams just before that tool call (model text,
 * guarded like any other); what a tool speaks comes from its result, not from here.
 */
export function tools(
	...calls: { id: string; name: string; args: unknown; speak?: string }[]
): ScriptedStep {
	return {
		events: calls.flatMap((c) => [
			...(c.speak !== undefined
				? [{ type: "text_delta" as const, text: c.speak }]
				: []),
			{ type: "tool_call" as const, id: c.id, name: c.name, arguments: c.args },
		]),
	};
}

/**
 * A model that calls `confirm_action` with the confirmation id from the newest tool message
 * in the request. Task 10 removed that tool: the call is refused `unknown_tool`, so this now
 * plays a model trying to commit on its own (the caller's agreement goes through the reply
 * check instead).
 */
export function confirmLatest(id: string): ScriptedStep {
	return {
		respond: (request) => {
			const toolMessages = request.messages.filter((m) => m.role === "tool");
			let confirmation: unknown;
			for (const m of toolMessages) {
				const parsed = JSON.parse(m.content) as {
					data?: { confirmation_id?: unknown };
				};
				if (parsed.data?.confirmation_id !== undefined)
					confirmation = parsed.data.confirmation_id;
			}
			return [
				{
					type: "tool_call",
					id,
					name: "confirm_action",
					arguments: { confirmation_id: confirmation },
				},
			];
		},
	};
}

/** Speaks the `say` of the newest tool message in the request (the server read-back). */
export function sayLatestReadBack(): ScriptedStep {
	return {
		respond: (request) => {
			let text = "";
			for (const m of request.messages) {
				if (m.role !== "tool") continue;
				const parsed = JSON.parse(m.content) as { say?: unknown };
				if (typeof parsed.say === "string") text = parsed.say;
			}
			return say(text);
		},
	};
}

/**
 * What a transport does after playing a turn: report the words as spoken (R-14) so
 * that a read-back in them becomes confirmable (R-05 extended, T-04).
 */
export async function played(
	harness: Harness,
	events: OutputEvent[],
	interrupted?: string,
): Promise<OutputEvent[]> {
	await harness.session.noteSpoken(turnIdOf(events), {
		text: interrupted ?? said(events).join(" "),
		was_interrupted: interrupted !== undefined,
	});
	return events;
}
