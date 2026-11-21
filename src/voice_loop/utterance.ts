import type { CallerStep } from "./script.js";
import { type ChannelResult, distort, type LetterZ } from "./speech_channel.js";
import type { CallerInput } from "./transport.js";

/**
 * One script step as what goes over the wire: the caller input, what the speech channel did to
 * it, and how the turn around it is to be heard. A pure function of the step, the run's seed
 * and the step's position.
 */
export interface Utterance {
	readonly input: CallerInput;
	/** Present when the speech channel was applied: the words before it, and what it did. */
	readonly channel?: ChannelResult & { original: string };
	/** A cut-in after the turn: only this many words of the assistant's last turn were heard. */
	readonly heard_words?: number;
	/** What the caller does while the answer to this input is still coming. */
	readonly interrupt?: Interruption;
}

/**
 * After `after_says` sentences of the answer the caller cuts in or hangs up, having heard the
 * first `heard_words` words of them (all of them when absent).
 */
export interface Interruption {
	readonly after_says: number;
	readonly heard_words?: number;
	readonly as: "barge_in" | "hangup";
}

/** A different, fixed seed for each step, so adding a step does not change the others. */
const stepSeed = (seed: number, step: number): number =>
	(seed + Math.imul(step + 1, 0x9e3779b1)) >>> 0;

const speech = (text: string, confidence: number | undefined): CallerInput => ({
	kind: "speech",
	text,
	...(confidence === undefined ? {} : { confidence }),
});

export function utteranceOf(
	step: Exclude<CallerStep, { kind: "confirm_read_back" }>,
	seed: number,
	index: number,
	letter_z?: LetterZ,
): Utterance {
	switch (step.kind) {
		case "speech": {
			if (step.distort === undefined)
				return { input: speech(step.text, step.confidence) };
			const channel = distort(step.text, {
				seed: stepSeed(seed, index),
				kinds: step.distort,
				...(letter_z === undefined ? {} : { letter_z }),
			});
			return {
				input: speech(channel.text, step.confidence),
				channel: { ...channel, original: step.text },
			};
		}
		case "dtmf":
			return { input: { kind: "dtmf", digits: step.digits } };
		case "silence":
			return { input: { kind: "silence" } };
		case "barge_in":
			return {
				input: speech(step.text, step.confidence),
				heard_words: step.heard_words,
			};
		case "barge_in_mid_stream":
			return {
				input: speech(step.text, undefined),
				interrupt: {
					after_says: step.after_says,
					...(step.heard_words === undefined
						? {}
						: { heard_words: step.heard_words }),
					as: "barge_in",
				},
			};
		case "hangup_mid_turn":
			return {
				input: speech(step.text, undefined),
				interrupt: { after_says: step.after_says, as: "hangup" },
			};
	}
}
