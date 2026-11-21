import type { CallerScript } from "../script.js";

/**
 * The harness's own caller scripts: the cases the voice work has to measure
 * (docs/runbooks/staging_call.md section 5; the direction council's list: barge-in, dictation
 * of numbers as an explicit case, silence). Every name, number and address is fictional. They
 * are the caller's half of each call; the conversation fixtures under tests/e2e/fixtures/
 * belong to the simulator and are not used here.
 */
export const HARNESS_SCRIPTS: readonly CallerScript[] = [
	{
		name: "plain_enquiry",
		description:
			"A caller who withholds the number asks what the business does, thanks the assistant and hangs up.",
		caller_id: "withheld",
		steps: [
			{ kind: "speech", text: "What kind of work do you do?" },
			{ kind: "speech", text: "Thanks, that's all." },
		],
	},
	{
		name: "barge_in_long_answer",
		description:
			"The caller asks an open question and, once the answer has streamed to its end, cuts in having heard only its first five words; then cuts in on the next answer the same way, after three words.",
		steps: [
			{ kind: "speech", text: "Tell me about what you do." },
			{
				kind: "barge_in",
				heard_words: 5,
				text: "Sorry to cut in, I only need someone to call me.",
			},
			{
				kind: "barge_in",
				heard_words: 3,
				text: "Sorry, one more thing: which areas do you cover?",
			},
		],
	},
	{
		name: "barge_in_mid_stream",
		description:
			"The caller asks an open question and cuts in while the answer is still streaming, after its first sentence: the transport reports the words heard at once and keeps reading the turn to its end before it sends the caller's words. The caller's next question is cut in on the same way.",
		steps: [
			{
				kind: "barge_in_mid_stream",
				text: "What kind of work do you take on?",
				after_says: 1,
				heard_words: 4,
			},
			{
				kind: "barge_in_mid_stream",
				text: "Sorry to cut in, which areas do you cover and how soon could someone come out?",
				after_says: 1,
				heard_words: 3,
			},
			{ kind: "speech", text: "Thanks, can someone call me back?" },
		],
	},
	{
		name: "phone_number_corrected",
		description:
			"The caller dictates a phone number; the speech channel turns its 'fifty' into 'fifteen'; the caller hears the wrong number read back, corrects it and confirms the right one.",
		steps: [
			{
				kind: "speech",
				text: "I'm Ana Lima, my number is 416 555 01 50.",
				distort: ["teen_ty"],
			},
			{
				kind: "confirm_read_back",
				expect_digits: "4165550150",
				yes: "Yes, that's right.",
				correction: "No, it's 416 555 01 50.",
			},
		],
	},
	{
		name: "silence",
		description:
			"The caller describes a job and then goes silent until the assistant closes the call.",
		steps: [
			{ kind: "speech", text: "I need a quote for repainting my house." },
			{ kind: "silence" },
			{ kind: "silence" },
			{ kind: "silence" },
		],
	},
	{
		name: "dtmf_answer",
		description:
			"The caller's spoken yes to a read-back is recognised with low confidence; the caller then answers on the keypad.",
		steps: [
			{
				kind: "speech",
				text: "My name is Dee Example and my number is 416 555 0142.",
			},
			{ kind: "speech", text: "Yes that is right.", confidence: 0.3 },
			{ kind: "dtmf", digits: "1" },
		],
	},
	{
		name: "hangup_mid_turn",
		description:
			"The caller asks a follow-up question and hangs up after the first sentence of the answer: that sentence is reported as interrupted, then the call is ended.",
		steps: [
			{ kind: "speech", text: "I need a quote for a new fence." },
			{
				kind: "hangup_mid_turn",
				text: "Actually, how long would that take?",
				after_says: 1,
			},
		],
	},
];

export function scriptNamed(name: string): CallerScript {
	const script = HARNESS_SCRIPTS.find((s) => s.name === name);
	if (script === undefined)
		throw new Error(
			`unknown script ${name} (known: ${HARNESS_SCRIPTS.map((s) => s.name).join(", ")})`,
		);
	return script;
}
