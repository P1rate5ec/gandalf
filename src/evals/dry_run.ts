import type { LlmClient, LlmRequest } from "../adapters/llm/port.js";
import { buildFixtureModel } from "../simulator/fixture_model.js";
import type { DemoBusiness } from "./demo_business.js";
import { receptionistEstimate, replyJudgeEstimate } from "./metered.js";
import type {
	CallerModel,
	CallerTurnInput,
	JudgeInput,
	JudgeModel,
	RequestShape,
	Rubric,
} from "./ports.js";
import { type PriceTable, worstCaseUsd } from "./pricing.js";
import { RuleReplyJudge } from "./rule_reply_judge.js";
import { runScenario, scenarioFixture } from "./run_scenario.js";
import type { Scenario } from "./scenario_schema.js";
import { ScriptedCaller } from "./scripted_caller.js";
import { ScriptedJudge } from "./scripted_judge.js";

/**
 * `--live --dry-run`: every request a live run would build for one scenario, built and never
 * sent. The scenario is played with stand-ins (scripted caller, the scenario's scripted
 * receptionist model, the rule judge) so each caller turn, each receptionist model call and the
 * judgement have a realistic input; at each of them the live provider's own request builder is
 * asked for the request it would send, and only its shape is kept (names and sizes, no content).
 * The receptionist's request is built inside its own adapter (src/adapters/llm), so only the
 * port-level request is shown for it.
 */

export interface ReceptionistShape {
	role: "receptionist";
	model: string;
	/** LlmRequest fields set on this call (the port's names, not the provider body's). */
	port_fields: string[];
	max_output_tokens: number;
	messages: number;
	tools: number;
	temperature_set: boolean;
	max_input_tokens: number;
}

export interface DryRunResult {
	scenario: string;
	seed: number;
	caller: RequestShape[];
	judge: RequestShape[];
	receptionist: ReceptionistShape[];
	/** Reply checks the stand-in run made (each a request in a live run; no shape: no usage reported). */
	reply_checks: number;
	/** The reply checks' worst case together (each as MeteredReplyJudge would record it). */
	reply_checks_usd: number;
	/** The sum of every request's worst case, by the price table. */
	worst_case_usd: number;
}

interface Describes<I> {
	describe(input: I): RequestShape;
}

export async function dryRun(options: {
	scenario: Scenario;
	seed: number;
	demo: DemoBusiness;
	rubric: Rubric;
	caller: Describes<CallerTurnInput>;
	judge: Describes<JudgeInput>;
	models: { receptionist: string; reply_judge: string };
	prices: PriceTable;
}): Promise<DryRunResult> {
	const { scenario, prices } = options;
	const caller: RequestShape[] = [];
	const judge: RequestShape[] = [];
	const receptionist: ReceptionistShape[] = [];
	let replyChecks = 0;
	let replyChecksUsd = 0;
	const ruleReplyJudge = new RuleReplyJudge();

	const scripted = new ScriptedCaller(scenario.caller_stand_in, options.seed);
	const recordingCaller: CallerModel = {
		nextTurn(input, signal) {
			caller.push(options.caller.describe(input));
			return scripted.nextTurn(input, signal);
		},
	};
	const ruleJudge = new ScriptedJudge();
	const recordingJudge: JudgeModel = {
		name: "dry run",
		score(input) {
			judge.push(options.judge.describe(input));
			return ruleJudge.score(input);
		},
	};
	const standIn = buildFixtureModel(
		scenarioFixture(scenario, options.demo).model,
	);
	const recordingReceptionist: LlmClient = {
		stream(request: LlmRequest, signal: AbortSignal) {
			// The shape of this one request (one attempt); the budget's reservation covers the chain.
			const estimate = receptionistEstimate(
				options.models.receptionist,
				request,
				{ refusalFallbacks: false, prices },
			);
			receptionist.push({
				role: "receptionist",
				model: options.models.receptionist,
				port_fields: Object.entries(request)
					.filter(([, v]) => v !== undefined)
					.map(([k]) => k)
					.sort(),
				max_output_tokens: request.max_output_tokens,
				messages: request.messages.length,
				tools: request.tools.length,
				// ME-1: the port has no sampling field; this records one if anything ever adds it.
				temperature_set: Object.hasOwn(request, "temperature"),
				max_input_tokens: estimate.max_input_tokens,
			});
			return standIn.stream(request, signal);
		},
	};

	await runScenario(scenario, {
		demo: options.demo,
		rubric: options.rubric,
		seed: options.seed,
		caller: recordingCaller,
		judge: recordingJudge,
		receptionist: recordingReceptionist,
		reply_judge: {
			judge(input) {
				replyChecks += 1;
				replyChecksUsd += worstCaseUsd(
					prices,
					replyJudgeEstimate(options.models.reply_judge, input, { prices }),
				);
				return ruleReplyJudge.judge(input);
			},
		},
	});

	const shapes = [...caller, ...judge];
	const worst =
		shapes.reduce(
			(sum, s) =>
				sum +
				worstCaseUsd(prices, {
					model: s.model,
					max_input_tokens: s.max_input_tokens,
					max_output_tokens: s.max_tokens,
				}),
			0,
		) +
		receptionist.reduce(
			(sum, r) =>
				sum +
				worstCaseUsd(prices, {
					model: r.model,
					max_input_tokens: r.max_input_tokens,
					max_output_tokens: r.max_output_tokens,
				}),
			0,
		) +
		replyChecksUsd;
	return {
		scenario: scenario.name,
		seed: options.seed,
		caller,
		judge,
		receptionist,
		reply_checks: replyChecks,
		reply_checks_usd: replyChecksUsd,
		worst_case_usd: worst,
	};
}
