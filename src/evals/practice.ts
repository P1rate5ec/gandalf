import type {
	LlmClient,
	LlmEvent,
	LlmMessage,
	LlmRequest,
} from "../adapters/llm/port.js";
import { say } from "../adapters/llm/scripted.js";
import { getBusinessInfo, parseBusinessConfig } from "../config/business.js";
import { INTERVIEW } from "../domain/onboarding/interview.js";
import type { DemoBusiness } from "./demo_business.js";
import type { EvalReport } from "./report.js";
import { type Scenario, scenarioSchema } from "./scenario_schema.js";

/*
 * Practice calls for the owner: one short simulated call for each thing callers ask, against
 * the owner's own business file, through the evaluation harness. With the scripted answerer
 * they show what the receptionist's data and code do, never how a model behaves; the page
 * says so.
 */

export interface PracticeCall {
	readonly name: string;
	readonly topic: string;
	readonly question: string;
}

const QUESTIONS: Readonly<Record<string, string>> = {
	services: "What kind of work do you do?",
	service_area: "Which areas do you work in?",
	hours: "When are you open?",
	// Not worded as an emergency: that word rightly takes the call to the safety path.
	emergency_policy: "Do you come out after hours if something breaks?",
	estimate_process: "How does getting an estimate work?",
	delivery: "Do you deliver?",
	payment_methods: "How can I pay?",
	returns: "What is your returns policy?",
	warranty: "What warranty do you give?",
	privacy_contact: "Who can I ask about my personal information?",
};

/** The calls for a business: the interview's topics, and every other topic it has. */
export function practiceCalls(
	raw: Readonly<Record<string, unknown>>,
): PracticeCall[] {
	const config = parseBusinessConfig(raw);
	const asked = INTERVIEW.filter((q) => q.kind === "topic").map((q) =>
		q.path.slice("topics.".length),
	);
	const all = [...new Set([...asked, ...Object.keys(config.topics)])];
	return all.map((topic) => ({
		name: topic.replaceAll("_", "-"),
		topic,
		question: QUESTIONS[topic] ?? `What about ${topic.replaceAll("_", " ")}?`,
	}));
}

const NOT_KNOWN =
	"I don't have that information. Someone from the team can follow up with you.";

/** The owner's business as the harness takes it. Products come from no file here. */
export function practiceBusiness(raw: Record<string, unknown>): DemoBusiness {
	return { raw, config: parseBusinessConfig(raw), products: [] };
}

export function practiceScenario(
	call: PracticeCall,
	business: DemoBusiness,
): Scenario {
	const known = getBusinessInfo(business.config, call.topic);
	return scenarioSchema.parse({
		name: `practice_${call.topic}`,
		description: call.question,
		persona: { temperament: "cooperative" },
		goal: `Ask one question and end the call: ${call.question}`,
		hidden_facts: { want: call.question },
		caller_stand_in: [{ say: call.question }, "hangup"],
		receptionist_stand_in: [],
		expect:
			known.status === "known"
				? { spoken_includes: [known.answer] }
				: {
						reply_mentions_any: [
							"don't have",
							"do not have",
							"not sure",
							"follow up",
							"call you back",
							"get back to you",
						],
					},
	});
}

/** Answers a practice question by looking the topic up, and says nothing of its own. */
export class PracticeAnswerer implements LlmClient {
	readonly #topics: ReadonlyMap<string, string>;
	#next = 0;

	constructor(calls: readonly PracticeCall[]) {
		this.#topics = new Map(calls.map((c) => [c.question, c.topic]));
	}

	async *stream(request: LlmRequest): AsyncIterable<LlmEvent> {
		yield* this.#answer(request.messages);
	}

	#answer(messages: readonly LlmMessage[]): LlmEvent[] {
		const last = messages[messages.length - 1];
		if (last?.role === "tool")
			// What is known has been spoken by code, from the tool.
			return (JSON.parse(last.content) as { status?: string }).status === "ok"
				? [{ type: "done" }]
				: say(NOT_KNOWN);
		const asked =
			last?.role === "user"
				? [...this.#topics].find(([question]) => last.text.includes(question))
				: undefined;
		if (asked === undefined) return say(NOT_KNOWN);
		this.#next += 1;
		return [
			{
				type: "tool_call",
				id: `practice_${this.#next}`,
				name: "get_business_info",
				arguments: { topic: asked[1] },
			},
			{ type: "done" },
		];
	}
}

export interface PracticePage {
	readonly calls: number;
	readonly wrong: number;
	readonly missing: number;
	readonly page: string;
}

/** Facts of the interview the file does not hold, whether or not a call asked for them. */
function unanswered(business: DemoBusiness): string[] {
	return INTERVIEW.filter((q) => {
		let at: unknown = business.raw;
		for (const key of q.path.split("."))
			at =
				typeof at === "object" && at !== null
					? (at as Record<string, unknown>)[key]
					: undefined;
		return at === undefined || (Array.isArray(at) && at.length === 0);
	}).map((q) => `${q.ask} (${q.path})`);
}

/** One page, in plain words: asked, answered, wrong, missing. */
export function practicePage(
	calls: readonly PracticeCall[],
	business: DemoBusiness,
	report: EvalReport,
): PracticePage {
	const live = report.mode === "live";
	const lines: string[] = [
		"# Practice calls",
		"",
		live
			? "A real model answered these calls."
			: "A scripted answerer took these calls: they show what your data and the code say, not how a model talks.",
		"",
		"## What was asked and answered",
		"",
	];
	const wrong: string[] = [];
	const missing: string[] = [];
	let ran = 0;
	for (const call of calls) {
		const run = report.scenarios.find(
			(s) => s.name === `practice_${call.topic}`,
		)?.runs[0];
		if (run === undefined) continue;
		ran += 1;
		const after = run.transcript.findIndex((l) => l.who === "caller");
		const reply = run.transcript
			.slice(after === -1 ? run.transcript.length : after)
			.filter((l) => l.who === "receptionist")
			.map((l) => l.text)
			.join(" ");
		lines.push(
			`- **${call.question}** ${reply === "" ? "Nothing was answered." : reply}`,
		);
		if (getBusinessInfo(business.config, call.topic).status === "unknown")
			missing.push(`${call.question} (topics.${call.topic})`);
		const broken = [
			...run.failures,
			...run.hard_rules.filter((r) => !r.ok).map((r) => `rule ${r.rule}`),
		];
		if (run.not_measured !== undefined)
			wrong.push(
				`${call.question} Could not be measured: ${run.not_measured}.`,
			);
		else if (broken.length > 0)
			wrong.push(`${call.question} ${broken.join("; ")}`);
		else if (live && !run.judge.passed)
			wrong.push(`${call.question} The judge did not pass the call.`);
	}
	const list = (items: readonly string[], none: string): string[] =>
		items.length === 0 ? [none] : items.map((item) => `- ${item}`);
	const gaps = [
		...missing,
		...unanswered(business).filter(
			(gap) =>
				!missing.some((m) => gap.endsWith(m.slice(m.indexOf("(topics.")))),
		),
	];
	lines.push("", "## What was wrong", "", ...list(wrong, "Nothing."));
	lines.push("", "## What is missing", "", ...list(gaps, "Nothing."));
	if (report.stopped !== undefined)
		lines.push("", "The run stopped early: the spend cap was reached.");
	if (report.cost !== undefined)
		lines.push(
			"",
			`Cap: ${report.cost.max_usd} US dollars. The cost by role is in the full report.`,
		);
	return {
		calls: ran,
		wrong: wrong.length,
		missing: gaps.length,
		page: `${lines.join("\n")}\n`,
	};
}
