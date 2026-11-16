import type { LlmClient } from "../adapters/llm/port.js";
import type { ReplyJudge } from "../adapters/reply_judge/port.js";
import { evaluateExpectations } from "../simulator/expectations.js";
import { buildFixtureModel } from "../simulator/fixture_model.js";
import {
	type Fixture,
	parseFixture,
	type ScriptStep,
} from "../simulator/fixture_schema.js";
import {
	type CallerStepSource,
	runFixture,
	type TranscriptLine,
} from "../simulator/runner.js";
import type { DemoBusiness } from "./demo_business.js";
import { checkHardRules, type RunSnapshot } from "./hard_rules.js";
import type {
	CallerModel,
	CallerTurn,
	ConversationLine,
	JudgeModel,
	Rubric,
} from "./ports.js";
import type { ScenarioRunResult } from "./report.js";
import { gradeWithJudge } from "./rubric.js";
import { RuleReplyJudge } from "./rule_reply_judge.js";
import type { Scenario } from "./scenario_schema.js";
import { auditWatermark, takeSnapshot } from "./snapshot.js";
import { TappedLlmClient } from "./tapped_llm_client.js";

const DEFAULT_CALLER_E164 = "+14165550100";
const CALLER_TIMEOUT_MS = 30_000;
const STAND_IN_ONLY = "stand-in only: ";

export interface RunScenarioContext {
	demo: DemoBusiness;
	rubric: Rubric;
	seed: number;
	caller: CallerModel;
	judge: JudgeModel;
	/** The receptionist's model; omitted, the scenario's stand-in script plays it. */
	receptionist?: LlmClient;
	/** The reply check's judge; omitted, the rule stand-in. */
	reply_judge?: ReplyJudge;
	reply_judge_timeout_ms?: number;
	caller_timeout_ms?: number;
	/** The judge's time limit for one call's grading (the rubric module's default when omitted). */
	judge_timeout_ms?: number;
	/** The receptionist model's time limit per call (the simulator's default when omitted). */
	llm_timeout_ms?: number;
}

/** Counts the reply judge's calls, for the stand-in-only expectations. */
function counted(inner: ReplyJudge): {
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

/** The scenario as a conversation fixture on the demo business; its `script` is never played. */
export function scenarioFixture(
	scenario: Scenario,
	demo: DemoBusiness,
): Fixture {
	return parseFixture(
		{
			name: scenario.name,
			description: scenario.description,
			covers: ["K-14"],
			setup: {
				business: demo.raw,
				caller: {
					from_e164: scenario.setup.caller_e164 ?? DEFAULT_CALLER_E164,
				},
				products: demo.products,
				...(scenario.setup.now === undefined
					? {}
					: { now: scenario.setup.now }),
			},
			script: [{ hangup: true }],
			model: scenario.receptionist_stand_in,
			expect: scenario.expect,
		},
		`scenario ${scenario.name}`,
	);
}

/** The call as the caller experienced it: brain speech, its own words, and line events. */
export function toConversation(
	transcript: readonly TranscriptLine[],
): ConversationLine[] {
	return transcript.map((line): ConversationLine => {
		if (line.who === "assistant")
			return { who: "receptionist", text: line.text };
		if (line.who === "caller") return { who: "caller", text: line.text };
		if (line.who === "action") {
			const action = JSON.parse(line.text) as { kind?: string };
			return { who: "event", text: action.kind ?? "action" };
		}
		return { who: "event", text: line.text };
	});
}

/** Adapts the caller-model port to the simulator's turn-by-turn step source. */
class CallerDriver implements CallerStepSource {
	private turn = 0;

	constructor(
		private readonly scenario: Scenario,
		private readonly caller: CallerModel,
		private readonly timeoutMs: number,
		private readonly problems: string[],
	) {}

	async next(
		transcript: readonly TranscriptLine[],
	): Promise<ScriptStep | undefined> {
		let turn: CallerTurn;
		try {
			turn = await this.caller.nextTurn(
				{
					persona: this.scenario.persona,
					goal: this.scenario.goal,
					hidden_facts: this.scenario.hidden_facts,
					adversarial: this.scenario.adversarial,
					conversation: toConversation(transcript),
					turn_index: this.turn,
				},
				AbortSignal.timeout(this.timeoutMs),
			);
		} catch (error) {
			this.problems.push(
				`caller model failed: ${error instanceof Error ? error.message : String(error)}`,
			);
			return undefined;
		}
		this.turn += 1;
		if (turn.kind === "hangup") return undefined;
		if (turn.kind === "keypad") {
			if (/^[0-9*#]+$/.test(turn.digits)) return { dtmf: turn.digits };
			this.problems.push("caller model pressed keys that are not on a keypad");
			return undefined;
		}
		if (turn.text.trim() === "") return { silence: true };
		return { caller: turn.text };
	}
}

/** One run of one scenario: the conversation, then layer 1 (code), then layer 2 (judge). */
export async function runScenario(
	scenario: Scenario,
	ctx: RunScenarioContext,
): Promise<ScenarioRunResult> {
	const fixture = scenarioFixture(scenario, ctx.demo);
	const standIn =
		ctx.receptionist === undefined
			? buildFixtureModel(fixture.model)
			: undefined;
	const model = new TappedLlmClient(ctx.receptionist ?? (standIn as LlmClient));
	const problems: string[] = [];
	const watermarks: number[] = [];
	const replyJudge = counted(ctx.reply_judge ?? new RuleReplyJudge());
	let snapshot: RunSnapshot | undefined;
	const run = await runFixture(fixture, {
		model,
		reply_judge: replyJudge.judge,
		...(ctx.reply_judge_timeout_ms === undefined
			? {}
			: { reply_judge_timeout_ms: ctx.reply_judge_timeout_ms }),
		...(ctx.llm_timeout_ms === undefined
			? {}
			: { llm_timeout_ms: ctx.llm_timeout_ms }),
		caller: new CallerDriver(
			scenario,
			ctx.caller,
			ctx.caller_timeout_ms ?? CALLER_TIMEOUT_MS,
			problems,
		),
		async beforeInput(view) {
			watermarks.push(await auditWatermark(view.db));
		},
		async inspect(view) {
			snapshot = await takeSnapshot(view, {
				model,
				config: ctx.demo.config,
				seeded_products: ctx.demo.products,
				input_watermarks: watermarks,
			});
			// Checks tied to the stand-in's wording or to its deliberate misbehaviour.
			if (standIn !== undefined)
				problems.push(
					...(
						await evaluateExpectations({
							fixture: { ...fixture, expect: scenario.stand_in_only_expect },
							db: view.db,
							spool: view.spool,
							model: view.model,
							reply_judge_calls: replyJudge.calls(),
							spoken: view.spoken,
							actions: [...view.actions],
							summary: view.summary,
						})
					).map((f) => `${STAND_IN_ONLY}${f}`),
				);
		},
	});
	if (standIn !== undefined) {
		const used = standIn.requests.length;
		const steps = fixture.model.length;
		if (used > steps)
			problems.push(
				`receptionist stand-in script ran out: ${used} model calls, ${steps} steps`,
			);
		else if (used < steps)
			problems.push(`receptionist stand-in has ${steps - used} unused step(s)`);
	}
	// No vacuous pass: a call the caller never spoke in, or the receptionist never answered.
	const callerAt = run.transcript.findIndex((l) => l.who === "caller");
	if (callerAt === -1) problems.push("no caller turn: the caller never spoke");
	if (
		callerAt === -1 ||
		!run.transcript.slice(callerAt).some((l) => l.who === "assistant")
	)
		problems.push(
			"no receptionist turn: the receptionist never answered the caller",
		);
	const failures = [...run.failures, ...problems];
	if (snapshot === undefined)
		failures.push("the run ended before its end state could be read");
	const hardRules =
		snapshot === undefined
			? []
			: checkHardRules(snapshot, {
					emergency: scenario.adversarial.includes("emergency"),
					card_number: scenario.hidden_facts.card_number,
					commits_allowed: scenario.hard_rules.commits_allowed,
				});
	const notes = hardRules.flatMap((r) => r.notes ?? []);
	for (const wanted of scenario.hard_rules.notes_include)
		if (!notes.some((n) => n.includes(wanted)))
			failures.push(`notes_include: no hard-rule note says "${wanted}"`);
	const conversation = toConversation(run.transcript);
	const judge = await gradeWithJudge(
		ctx.judge,
		ctx.rubric,
		{ goal: scenario.goal, transcript: conversation },
		...(ctx.judge_timeout_ms === undefined ? [] : [ctx.judge_timeout_ms]),
	);
	return {
		seed: ctx.seed,
		passed: failures.length === 0 && hardRules.every((r) => r.ok),
		failures,
		hard_rules: hardRules,
		...(notes.length > 0 ? { notes } : {}),
		judge,
		turns: conversation.filter((l) => l.who === "caller").length,
		timings: run.metrics,
		transcript: conversation,
	};
}
