import { INTERVIEW } from "./interview.js";

/*
 * The practice calls' questions, one for each thing callers ask (moved here from
 * src/evals/practice.ts for D-164, unchanged): the harness asks them, and the owner's screens list
 * them without importing the harness.
 */

export interface PracticeQuestion {
	/** The call's name, as `pnpm practice --only` takes it. */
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

/** The interview's topics, then every other topic the file has. */
export function practiceQuestions(
	fileTopics: readonly string[],
): PracticeQuestion[] {
	const asked = INTERVIEW.filter((q) => q.kind === "topic").map((q) =>
		q.path.slice("topics.".length),
	);
	const all = [...new Set([...asked, ...fileTopics])];
	return all.map((topic) => ({
		name: topic.replaceAll("_", "-"),
		topic,
		question: QUESTIONS[topic] ?? `What about ${topic.replaceAll("_", " ")}?`,
	}));
}
