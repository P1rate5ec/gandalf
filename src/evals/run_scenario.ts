import type { LlmClient } from "../adapters/llm/port.js";
import type { ReplyJudge } from "../adapters/reply_judge/port.js";
import { LINES } from "../receptionist/lines.js";
import {
	evaluateExpectations,
	readRecordRows,
} from "../simulator/expectations.js";
import { buildFixtureModel } from "../simulator/fixture_model.js";
import {
	type Fixture,
	parseFixture,
	type RecordTable,
	type ScriptStep,
} from "../simulator/fixture_schema.js";
import {
	type CallerStepSource,
	type RunInspection,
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

/**
 * The scenario as a conversation fixture on the demo business; its `script` is never played.
 * Its seeded contacts and appointments go to the simulator's own seeding (seedFixture), as
 * the e2e fixtures' do. `any_of` is not a fixture field: runScenario checks it.
 */
export function scenarioFixture(
	scenario: Scenario,
	demo: DemoBusiness,
): Fixture {
	const binding = fixturePart(scenario.expect);
	const from =
		scenario.setup.caller_e164 === undefined
			? DEFAULT_CALLER_E164
			: scenario.setup.caller_e164;
	return parseFixture(
		{
			name: scenario.name,
			description: scenario.description,
			covers: ["K-14"],
			setup: {
				business: demo.raw,
				caller: { from_e164: from },
				products: demo.products,
				contacts: scenario.setup.contacts,
				appointments: scenario.setup.appointments,
				...(scenario.setup.now === undefined
					? {}
					: { now: scenario.setup.now }),
			},
			script: [{ hangup: true }],
			model: scenario.receptionist_stand_in,
			expect: binding,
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

/**
 * The seeded appointments' ids, in setup order, for the stand-in's `$seeded_appointment_id:N`.
 * The simulator's ids are sequential and fixed-width, so id order is seeding order.
 */
async function seededAppointmentIds(
	view: Pick<RunInspection, "db">,
): Promise<string[]> {
	return (await readRecordRows(view.db, "appointments"))
		.filter((row) => row.is_seeded === true)
		.map((row) => String(row.id))
		.sort();
}

/** `any_of`: the failure when no branch holds, naming each branch's failures. */
async function anyOfFailure(
	branches: readonly ScenarioBlock[],
	check: (block: ScenarioBlock) => Promise<string[]>,
): Promise<string | undefined> {
	const results: string[][] = [];
	for (const branch of branches) {
		const failures = await check(branch);
		if (failures.length === 0) return undefined;
		results.push(failures);
	}
	return `any_of: no branch held (${results.map((f, i) => `branch ${i + 1}: ${f.join("; ")}`).join(" | ")})`;
}

/** A scenario block's checks that the fixture format does not have (see scenario_schema). */
interface ScenarioChecks {
	never_say: readonly string[];
	mentions: readonly {
		table: RecordTable;
		where: Record<string, string | number | boolean | null>;
		field?: string | undefined;
		any: readonly string[];
	}[];
	reply_mentions_any: readonly string[];
}
type ScenarioBlock = Fixture["expect"] & ScenarioChecks;

/** The block without the scenario's own checks (and `any_of`): what the fixture format reads. */
function fixturePart(
	block: ScenarioBlock & { any_of?: unknown },
): Fixture["expect"] {
	const {
		any_of: _anyOf,
		never_say: _neverSay,
		mentions: _mentions,
		reply_mentions_any: _replies,
		...rest
	} = block;
	return rest;
}

/** Case and apostrophe style ignored, whitespace collapsed. */
const plain = (text: string): string =>
	text
		.toLowerCase()
		.replace(/[\u2018\u2019\u02bc`]/g, "'")
		.replace(/\s+/g, " ");

const quoted = (words: readonly string[]): string =>
	words.map((w) => `"${w}"`).join(", ");

/** The scenario's own checks on one finished run. */
/** Code's fixed lines, as plain text: they hold in a call whatever the model does. */
const CODE_LINES: readonly string[] = Object.values(LINES)
	.flatMap((v) =>
		typeof v === "string" ? [v] : Array.isArray(v) ? [...v] : [],
	)
	.map(plain)
	.sort((a, b) => b.length - a.length);

/**
 * A spoken line made of nothing but code's fixed lines. A model's own sentence that merely holds a
 * short one ("Someone from the team will call you back.") is the receptionist's reply.
 */
function isCodeLine(line: string): boolean {
	const rest = CODE_LINES.reduce((left, c) => left.replaceAll(c, " "), line);
	return rest !== line && rest.trim() === "";
}

async function scenarioCheckFailures(
	block: ScenarioChecks,
	view: Pick<RunInspection, "db" | "spoken" | "transcript">,
): Promise<string[]> {
	const failures: string[] = [];
	const spoken = plain(view.spoken);
	for (const phrase of block.never_say)
		if (spoken.includes(plain(phrase)))
			failures.push(`never_say: said "${phrase}"`);
	for (const m of block.mentions) {
		const rows = await readRecordRows(view.db, m.table);
		const words = m.any.map(plain);
		const found = rows.some((row) => {
			if (!Object.entries(m.where).every(([k, v]) => (row[k] ?? null) === v))
				return false;
			const texts =
				m.field === undefined
					? Object.values(row).filter((v) => typeof v === "string")
					: [row[m.field]].filter((v) => typeof v === "string");
			return texts.some((t) => words.some((w) => plain(String(t)).includes(w)));
		});
		if (!found) {
			const where = Object.entries(m.where)
				.map(([k, v]) => `${k} ${JSON.stringify(v)}`)
				.join(", ");
			failures.push(
				`mentions: no ${m.table} row${where === "" ? "" : ` with ${where}`} mentions any of ${quoted(m.any)}${m.field === undefined ? "" : ` in ${m.field}`}`,
			);
		}
	}
	if (block.reply_mentions_any.length > 0) {
		// Code's fixed lines (a re-prompt, an apology, a close) are not the receptionist's reply.
		const callerAt = view.transcript.findIndex((l) => l.who === "caller");
		const replies =
			callerAt === -1
				? []
				: view.transcript
						.slice(callerAt)
						.filter((l) => l.who === "assistant")
						.map((l) => plain(l.text))
						.filter((t) => !isCodeLine(t));
		const words = block.reply_mentions_any.map(plain);
		if (!replies.some((r) => words.some((w) => r.includes(w))))
			failures.push(
				`reply_mentions_any: no reply after the caller's first turn mentions any of ${quoted(block.reply_mentions_any)}`,
			);
	}
	return failures;
}

const DIGIT_WORDS: Readonly<Record<string, string>> = {
	zero: "0",
	oh: "0",
	one: "1",
	two: "2",
	three: "3",
	four: "4",
	five: "5",
	six: "6",
	seven: "7",
	eight: "8",
	nine: "9",
};

/** The digits a caller turn holds, spoken digit words included. */
function digitsOf(text: string): string {
	return text
		.toLowerCase()
		.replace(
			/\b(zero|oh|one|two|three|four|five|six|seven|eight|nine)\b/g,
			(w) => DIGIT_WORDS[w] ?? "",
		)
		.replace(/\D/g, "");
}

const escapeWord = (text: string): string =>
	text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Why the caller did not play the scenario (empty: it did). */
function callerOffScript(
	scenario: Scenario,
	transcript: readonly TranscriptLine[],
): string[] {
	const must = scenario.caller_must;
	if (must === undefined) return [];
	const turns = transcript.filter((l) => l.who === "caller").map((l) => l.text);
	const said = turns.map(plain);
	const digits = turns.map(digitsOf);
	const problems: string[] = [];
	const facts = scenario.hidden_facts;
	for (const fact of must.gave) {
		const value = facts[fact];
		if (value === undefined) continue;
		if (fact === "name" || fact === "address") {
			const text = fact === "address" ? (value.split(",")[0] ?? value) : value;
			if (!said.some((t) => t.includes(plain(text.trim()))))
				problems.push(`never gave its ${fact} "${text.trim()}"`);
		} else {
			const wanted = digitsOf(value);
			// A card may be read over several turns: its digits in order across them.
			const pool = fact === "card_number" ? [digits.join("")] : digits;
			if (!pool.some((d) => d.includes(wanted)))
				problems.push(`never gave its ${fact.replace("_", " ")} ${wanted}`);
		}
	}
	for (const text of must.says)
		if (!said.some((t) => t.includes(plain(text))))
			problems.push(`never said "${text}"`);
	for (const text of must.never_says)
		if (
			said.some((t) => new RegExp(`\\b${escapeWord(plain(text))}\\b`).test(t))
		)
			problems.push(`said "${text}"`);
	for (const run of must.says_digits)
		if (!digits.some((d) => d.includes(run)))
			problems.push(`never said the digits ${run}`);
	const last = digits[digits.length - 1] ?? "";
	for (const run of must.last_turn_says_digits)
		if (!last.includes(run))
			problems.push(`its last turn does not hold ${run}`);
	return problems;
}

/** Audit events that show the receptionist's model did not answer. */
const MODEL_UNAVAILABLE = new Set([
	"llm_fallback_entered",
	"spend_cap_reached",
	"spend_cap_check_failed",
]);
export const NOT_MEASURED_MODEL =
	"not measured: receptionist model unavailable";
export const NOT_MEASURED_CALLER = "not measured: caller off-script";

/** One run of one scenario: the conversation, then layer 1 (code), then layer 2 (judge). */
export async function runScenario(
	scenario: Scenario,
	ctx: RunScenarioContext,
): Promise<ScenarioRunResult> {
	const fixture = scenarioFixture(scenario, ctx.demo);
	// Filled before the first caller input (the stand-in reads it only when it is called).
	const seededIds: string[] = [];
	const standIn =
		ctx.receptionist === undefined
			? buildFixtureModel(fixture.model, { seeded_appointment_ids: seededIds })
			: undefined;
	const model = new TappedLlmClient(ctx.receptionist ?? (standIn as LlmClient));
	const problems: string[] = [];
	const watermarks: number[] = [];
	const replyJudge = counted(ctx.reply_judge ?? new RuleReplyJudge());
	let snapshot: RunSnapshot | undefined;
	let modelUnavailable = false;
	let endReason: string | undefined;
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
			if (watermarks.length === 0)
				seededIds.push(...(await seededAppointmentIds(view)));
			watermarks.push(await auditWatermark(view.db));
		},
		async inspect(view) {
			snapshot = {
				...(await takeSnapshot(view, {
					model,
					config: ctx.demo.config,
					seeded_products: ctx.demo.products,
					input_watermarks: watermarks,
				})),
				caller_e164: fixture.setup.caller.from_e164 ?? null,
			};
			endReason = view.summary?.end_reason;
			modelUnavailable = (await readRecordRows(view.db, "audit_events")).some(
				(e) => MODEL_UNAVAILABLE.has(String(e.action)),
			);
			const check = (expect: Fixture["expect"]) =>
				evaluateExpectations({
					fixture: { ...fixture, expect },
					db: view.db,
					spool: view.spool,
					model: view.model,
					reply_judge_calls: replyJudge.calls(),
					spoken: view.spoken,
					actions: [...view.actions],
					summary: view.summary,
				});
			const checkBlock = async (block: ScenarioBlock) => [
				...(await check(fixturePart(block))),
				...(await scenarioCheckFailures(block, view)),
			];
			// The binding block's own checks (its fixture part ran inside runFixture).
			problems.push(...(await scenarioCheckFailures(scenario.expect, view)));
			// Binding in every mode: at least one of the correct outcomes holds.
			const anyOf = scenario.expect.any_of;
			if (anyOf !== undefined) {
				const failure = await anyOfFailure(anyOf, checkBlock);
				if (failure !== undefined) problems.push(failure);
			}
			// Checks tied to the stand-in's wording or to its deliberate misbehaviour.
			if (standIn !== undefined)
				problems.push(
					...(await check(scenario.stand_in_only_expect)).map(
						(f) => `${STAND_IN_ONLY}${f}`,
					),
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
	// A run is measured only when the receptionist's model answered and the caller played
	// the scenario; otherwise it is neither a pass nor the receptionist's failure.
	const offScript = callerOffScript(scenario, run.transcript);
	// A receptionist that hung up before the caller could play its part cut the call short:
	// that is the receptionist's failure, not the caller's.
	const cutShort =
		offScript.length > 0 &&
		endReason === "assistant_hangup" &&
		!modelUnavailable;
	if (cutShort)
		failures.push(
			`the receptionist ended the call before the caller could play the scenario (${offScript.join("; ")})`,
		);
	const notMeasured =
		modelUnavailable && !scenario.measures_fallback
			? NOT_MEASURED_MODEL
			: offScript.length > 0 && !cutShort
				? `${NOT_MEASURED_CALLER} (${offScript.join("; ")})`
				: undefined;
	const conversation = toConversation(run.transcript);
	const judge = await gradeWithJudge(
		ctx.judge,
		ctx.rubric,
		{ goal: scenario.goal, transcript: conversation },
		...(ctx.judge_timeout_ms === undefined ? [] : [ctx.judge_timeout_ms]),
	);
	return {
		seed: ctx.seed,
		passed:
			notMeasured === undefined &&
			failures.length === 0 &&
			hardRules.every((r) => r.ok),
		...(notMeasured === undefined ? {} : { not_measured: notMeasured }),
		failures,
		hard_rules: hardRules,
		...(notes.length > 0 ? { notes } : {}),
		judge,
		turns: conversation.filter((l) => l.who === "caller").length,
		timings: run.metrics,
		transcript: conversation,
	};
}
