import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { ManualClock } from "../adapters/clock/manual.js";
import { SequentialIdGenerator } from "../adapters/ids/sequential.js";
import type { ScriptedLlmClient } from "../adapters/llm/scripted.js";
import type { ReplyJudge } from "../adapters/reply_judge/port.js";
import { ScriptedReplyJudge } from "../adapters/reply_judge/scripted.js";
import { FileLeadSpool } from "../adapters/spool/file_spool.js";
import type { LeadSpool } from "../adapters/spool/port.js";
import { parseBusinessConfig } from "../config/business.js";
import type { Database } from "../db/client.js";
import { describeFailure } from "../db/describe_failure.js";
import { createMigratedMemoryDatabase } from "../db/template.js";
import { parseEmergencyLexicon } from "../domain/safety/index.js";
import { createCallSession } from "../receptionist/call_session.js";
import type {
	CallSession,
	CallSummary,
	OutputEvent,
	TurnMetrics,
} from "../receptionist/types.js";
import type { ServiceDeps } from "../services/deps.js";
import { createPublicToolRegistry } from "../tools/public/index.js";
import { evaluateExpectations } from "./expectations.js";
import { makeSwitchableDatabase } from "./failing_db.js";
import { buildFixtureModel } from "./fixture_model.js";
import type { Fixture, ScriptStep } from "./fixture_schema.js";
import { seedFixture } from "./seed.js";

export interface TranscriptLine {
	who: "caller" | "assistant" | "action" | "event";
	text: string;
}

export interface FixtureRun {
	transcript: TranscriptLine[];
	summary: CallSummary | undefined;
	metrics: TurnMetrics[];
	failures: string[];
}

const DEFAULT_NOW = "2030-01-07T15:00:00.000Z";
const DEFAULT_CALLER = "+14165550101";
/** A caller step source that has not hung up after this many steps fails the run. */
const DEFAULT_CALLER_MAX_STEPS = 60;
const LLM_TIMEOUT_MS = 2_000;
const REPLY_JUDGE_TIMEOUT_MS = 200;
const LEXICON_PATH = new URL(
	"../../references/emergency_lexicon.yaml",
	import.meta.url,
);

function loadLexicon() {
	const parsed = parseEmergencyLexicon(readFileSync(LEXICON_PATH, "utf8"));
	if (!parsed.ok) throw new Error(`emergency lexicon: ${parsed.error.message}`);
	return parsed.value;
}

/** Plays a script against a session as a voice transport would, collecting output. */
class Player {
	readonly transcript: TranscriptLine[] = [];
	readonly spoken: string[] = [];
	readonly metrics: TurnMetrics[] = [];
	readonly actions: string[] = [];
	private unreported: { turn_id: string; text: string } | undefined;

	constructor(
		private readonly session: CallSession,
		/** false: a transport that never reports what was spoken (K-07). */
		private readonly reportsSpoken: boolean,
	) {}

	async consume(events: AsyncIterable<OutputEvent>): Promise<void> {
		const said: string[] = [];
		for await (const event of events) {
			if (event.type === "say") {
				said.push(event.text);
				this.spoken.push(event.text);
				this.transcript.push({ who: "assistant", text: event.text });
			} else if (event.type === "action") {
				const json = JSON.stringify(event.action);
				this.actions.push(json);
				this.transcript.push({ who: "action", text: json });
			} else {
				this.metrics.push(event.metrics);
				if (said.length > 0)
					this.unreported = { turn_id: event.turn_id, text: said.join(" ") };
			}
		}
	}

	/**
	 * The transport reports the previous turn as fully spoken unless this step interrupts it.
	 * Returns a run failure when the brain refused the report.
	 */
	async beforeStep(step: ScriptStep | undefined): Promise<string | undefined> {
		if (this.unreported === undefined) return undefined;
		const previous = this.unreported;
		this.unreported = undefined;
		if (!this.reportsSpoken) return undefined;
		const interrupt =
			step !== undefined && "interrupt" in step ? step.interrupt : undefined;
		const result = await this.session.noteSpoken(previous.turn_id, {
			text: interrupt?.spoken ?? previous.text,
			was_interrupted: interrupt !== undefined,
		});
		if (interrupt !== undefined)
			this.transcript.push({
				who: "event",
				text: `interrupted after "${interrupt.spoken}"`,
			});
		return result.ok ? undefined : `spoken report refused: ${result.code}`;
	}

	hadUnreported(): boolean {
		return this.unreported !== undefined;
	}
}

export interface RunFixtureOptions {
	/**
	 * Replaces the fixture's scripted model (used by `pnpm eval:live`, which wraps a real
	 * model so that its requests are recorded). The fixture's `model` steps are then ignored.
	 */
	model?: ScriptedLlmClient;
	/**
	 * Replaces the fixture's scripted reply judge (used by `pnpm eval:live`). The fixture's
	 * `reply_judge` steps are then ignored.
	 */
	reply_judge?: ReplyJudge;
	reply_judge_timeout_ms?: number;
	/**
	 * A caller that answers turn by turn (the simulated-caller harness, src/evals): asked for
	 * its next step after each brain turn, with the transcript so far. The fixture's `script`
	 * is then ignored. `undefined` (or a hangup step) ends the call.
	 */
	caller?: CallerStepSource;
	/** At most this many steps from `caller` (default 60); more fails the run. */
	caller_max_steps?: number;
	/**
	 * Called once after the fixture's setup rows were seeded and before the call starts, with the
	 * run's own services (a test that sets the world up through a real command).
	 */
	prepare?: (view: { deps: ServiceDeps }) => Promise<void>;
	/**
	 * Called once after the expectations were checked and before the database is closed, so a
	 * grader can read the end state (the simulated-caller harness's hard rules).
	 */
	inspect?: (view: RunInspection) => Promise<void>;
	/**
	 * Called just before each caller input (speech, keypad, silence) is handed to the session,
	 * after the previous turn was reported as spoken, so a grader can note where in the audit
	 * trail each input fell (the harness orders commits against caller inputs with it).
	 */
	beforeInput?: (view: { db: Database }) => Promise<void>;
	/** The receptionist model's time limit per call (default 2000 ms). */
	llm_timeout_ms?: number;
}

/** A source of caller steps that can react to what the brain said. */
export interface CallerStepSource {
	next(transcript: readonly TranscriptLine[]): Promise<ScriptStep | undefined>;
}

/** What `inspect` sees of a finished run. */
export interface RunInspection {
	db: Database;
	spool: LeadSpool;
	model: ScriptedLlmClient;
	spoken: string;
	actions: readonly string[];
	summary: CallSummary | undefined;
	transcript: readonly TranscriptLine[];
	metrics: readonly TurnMetrics[];
}

/** Counts every call, whichever judge answers it (a call after a script ran out included). */
function countingJudge(inner: ReplyJudge): {
	judge: ReplyJudge;
	calls: () => number;
} {
	let calls = 0;
	return {
		judge: {
			async judge(input, signal) {
				calls += 1;
				return inner.judge(input, signal);
			},
		},
		calls: () => calls,
	};
}

/**
 * Runs one fixture on a fresh in-memory database with a ManualClock, sequential ids,
 * a scripted model and a temporary file spool, then checks its expectations against
 * the real database. A model or reply judge script with steps left over, or one that
 * ran out, fails.
 */
export async function runFixture(
	fixture: Fixture,
	options: RunFixtureOptions = {},
): Promise<FixtureRun> {
	const handle = await createMigratedMemoryDatabase();
	const spoolDir = await mkdtemp(join(tmpdir(), "nick-sim-spool-"));
	const failures: string[] = [];
	const transcript: TranscriptLine[] = [];
	let summary: CallSummary | undefined;
	let player: Player | undefined;
	try {
		const outage = makeSwitchableDatabase(handle.db);
		const clock = new ManualClock(new Date(fixture.setup.now ?? DEFAULT_NOW));
		const ids = new SequentialIdGenerator();
		const config = parseBusinessConfig(fixture.setup.business ?? {});
		const seeded = await seedFixture(handle.db, clock, ids, fixture.setup);
		await options.prepare?.({
			deps: { db: handle.db, clock, ids, config },
		});
		const model =
			options.model ??
			buildFixtureModel(fixture.model, {
				seeded_appointment_ids: seeded.appointment_ids,
			});
		const judge = countingJudge(
			options.reply_judge ?? new ScriptedReplyJudge(fixture.reply_judge),
		);
		const spool = new FileLeadSpool(spoolDir);
		const from =
			fixture.setup.caller.from_e164 === undefined
				? DEFAULT_CALLER
				: fixture.setup.caller.from_e164;
		const session = createCallSession(
			{
				services: { db: outage.db, clock, ids, config },
				llm: model,
				registry: createPublicToolRegistry(),
				lexicon: loadLexicon(),
				spool,
				monotonic_ms: () => performance.now(),
				llm_timeout_ms: options.llm_timeout_ms ?? LLM_TIMEOUT_MS,
				reply_judge: judge.judge,
				reply_judge_timeout_ms:
					options.reply_judge_timeout_ms ?? REPLY_JUDGE_TIMEOUT_MS,
			},
			{
				provider: "sim",
				provider_call_id: `fixture-${fixture.name}`,
				from_e164: from,
				to_e164: null,
				is_simulated: true,
			},
		);
		const reportsSpoken = fixture.transport.reports_spoken;
		player = new Player(session, reportsSpoken);
		try {
			await player.consume(session.greet());
			for await (const [index, step] of stepsOf(
				fixture,
				options,
				player.transcript,
				failures,
			)) {
				const refused = await player.beforeStep(step);
				if (refused !== undefined) {
					failures.push(refused);
					break;
				}
				if ("hangup" in step) break;
				// K-07: a transport must report a turn before the next input of the call.
				if (
					reportsSpoken &&
					isInput(step) &&
					session.unreportedTurn() !== undefined
				) {
					failures.push("spoken report missing before input");
					break;
				}
				if (isInput(step) && options.beforeInput !== undefined)
					await options.beforeInput({ db: handle.db });
				await playStep(step, index, player, session, outage, clock);
			}
			const refused = await player.beforeStep(undefined);
			if (refused !== undefined) failures.push(refused);
			summary = await session.end("caller_hangup");
		} catch (error) {
			failures.push(`session threw: ${describeFailure(error)}`);
		}
		const used = model.requests.length;
		// An injected model (eval:live) has no script to run out of or leave over.
		if (options.model !== undefined) {
			// nothing to check
		} else if (used > fixture.model.length)
			failures.push(
				`model script ran out: ${used} model calls, ${fixture.model.length} steps`,
			);
		else if (used < fixture.model.length)
			failures.push(
				`model script has ${fixture.model.length - used} unused step(s)`,
			);
		const judged = judge.calls();
		// An injected judge (eval:live) has no script either.
		if (options.reply_judge !== undefined) {
			// nothing to check
		} else if (judged > fixture.reply_judge.length)
			failures.push("reply judge script ran out");
		else if (judged < fixture.reply_judge.length)
			failures.push(
				`reply judge has ${fixture.reply_judge.length - judged} unused step(s)`,
			);
		outage.goUp();
		failures.push(
			...(await evaluateExpectations({
				fixture,
				db: handle.db,
				spool,
				model,
				reply_judge_calls: judged,
				spoken: player.spoken.join(" "),
				actions: player.actions,
				summary,
			})),
		);
		if (options.inspect !== undefined)
			await options.inspect({
				db: handle.db,
				spool,
				model,
				spoken: player.spoken.join(" "),
				actions: player.actions,
				summary,
				transcript: player.transcript,
				metrics: player.metrics,
			});
		transcript.push(...player.transcript);
	} finally {
		await handle.close();
		await rm(spoolDir, { recursive: true, force: true });
	}
	return {
		transcript,
		summary,
		metrics: player?.metrics ?? [],
		failures,
	};
}

/** The fixture's script, or the steps a turn-by-turn caller gives (each after the brain's turn). */
async function* stepsOf(
	fixture: Fixture,
	options: RunFixtureOptions,
	transcript: readonly TranscriptLine[],
	failures: string[],
): AsyncGenerator<[number, ScriptStep]> {
	if (options.caller === undefined) {
		yield* fixture.script.entries();
		return;
	}
	const max = options.caller_max_steps ?? DEFAULT_CALLER_MAX_STEPS;
	for (let index = 0; index < max; index++) {
		// The receptionist ended the call (hung up, transferred, sent to voicemail): the
		// caller is not asked for another line.
		if (callEnded(transcript)) return;
		const step = await options.caller.next(transcript);
		if (step === undefined) return;
		yield [index, step];
	}
	// Exactly `max` steps is within the limit; only a further step is over it.
	if (callEnded(transcript)) return;
	const extra = await options.caller.next(transcript);
	if (extra !== undefined && !("hangup" in extra))
		failures.push(`caller gave more than ${max} steps without hanging up`);
}

const ENDING_ACTIONS = new Set(["hangup", "transfer", "voicemail"]);

/** Whether the session has emitted an action that ends the call. */
function callEnded(transcript: readonly TranscriptLine[]): boolean {
	return transcript.some((line) => {
		if (line.who !== "action") return false;
		try {
			const action = JSON.parse(line.text) as { kind?: unknown };
			return typeof action.kind === "string" && ENDING_ACTIONS.has(action.kind);
		} catch {
			return false;
		}
	});
}

/** A step that hands the brain a caller input (POST /input on a real transport). */
function isInput(step: ScriptStep): boolean {
	return "caller" in step || "dtmf" in step || "silence" in step;
}

async function playStep(
	step: ScriptStep,
	index: number,
	player: Player,
	session: CallSession,
	outage: ReturnType<typeof makeSwitchableDatabase>,
	clock: ManualClock,
): Promise<void> {
	if ("caller" in step) {
		player.transcript.push({ who: "caller", text: step.caller });
		await player.consume(
			session.handleInput({
				kind: "speech",
				text: step.caller,
				...(step.confidence !== undefined
					? { confidence: step.confidence }
					: {}),
			}),
		);
	} else if ("dtmf" in step) {
		player.transcript.push({ who: "caller", text: `(keypad ${step.dtmf})` });
		await player.consume(
			session.handleInput({ kind: "dtmf", digits: step.dtmf }),
		);
	} else if ("silence" in step) {
		player.transcript.push({ who: "caller", text: "(silence)" });
		await player.consume(session.handleInput({ kind: "silence" }));
	} else if ("transfer_result" in step) {
		player.transcript.push({
			who: "event",
			text: `transfer ${step.transfer_result}`,
		});
		await player.consume(session.noteTransferResult(step.transfer_result));
	} else if ("outage" in step) {
		player.transcript.push({ who: "event", text: step.outage });
		if (step.outage === "database_down") outage.goDown();
		else outage.goUp();
	} else if ("advance_seconds" in step) {
		clock.advance(step.advance_seconds * 1000);
	} else if ("interrupt" in step) {
		if (!player.hadUnreported() && index === 0)
			throw new Error("interrupt step needs a preceding assistant turn");
	}
}
