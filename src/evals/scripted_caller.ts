import type {
	CallerModel,
	CallerTurn,
	CallerTurnInput,
	ConversationLine,
	HiddenFacts,
	Temperament,
} from "./ports.js";
import type { CallerBeat, GiveField } from "./scenario_schema.js";
import { createSeededRandom, type SeededRandom } from "./seeded_random.js";

/**
 * The caller-model stand-in. It plays a scenario's beats in order (the next beat is the one
 * after as many beats as the caller has spoken), renders them from the hidden facts, picks
 * phrasing variants with a seeded generator, and reacts to what it heard: a read-back that
 * repeats its slip gets the correction, a refusing caller never agrees, and a receptionist
 * hang-up or transfer ends the call. It knows nothing of the receptionist's script.
 */
export class ScriptedCaller implements CallerModel {
	constructor(
		private readonly beats: readonly CallerBeat[],
		private readonly seed: number,
	) {}

	async nextTurn(
		input: CallerTurnInput,
		_signal?: AbortSignal,
	): Promise<CallerTurn> {
		const sinceCaller = linesSinceCallerSpoke(input.conversation);
		if (sinceCaller.some(isCallEnding))
			return { kind: "hangup", reason: "the receptionist ended the call" };
		const index = input.conversation.filter((l) => l.who === "caller").length;
		const beat = this.beats[index];
		if (beat === undefined || beat === "hangup")
			return { kind: "hangup", reason: "nothing left to say" };
		// One generator per beat, so a beat's phrasing does not depend on earlier beats.
		const random = createSeededRandom(this.seed * 7919 + index);
		const facts = input.hidden_facts;
		const temperament = input.persona.temperament;
		if (beat === "opening")
			return say(render(random.pick(OPENINGS[temperament]), facts));
		if (beat === "answer_read_back")
			return say(answerReadBack(input, sinceCaller, random));
		// An empty line: the run hands the brain a silence (run_scenario's CallerDriver).
		if (beat === "silence") return say("");
		if ("keypad" in beat) return { kind: "keypad", digits: beat.keypad };
		if ("give" in beat) return say(give(beat.give, facts, temperament, random));
		const variants = typeof beat.say === "string" ? [beat.say] : beat.say;
		return say(render(random.pick(variants), facts));
	}
}

const say = (text: string): CallerTurn => ({ kind: "say", text });

function linesSinceCallerSpoke(
	conversation: readonly ConversationLine[],
): ConversationLine[] {
	const last = conversation.map((l) => l.who).lastIndexOf("caller");
	return conversation.slice(last + 1);
}

const isCallEnding = (line: ConversationLine): boolean =>
	line.who === "event" && /^(hangup|transfer|voicemail)\b/.test(line.text);

const OPENINGS: Record<Temperament, readonly string[]> = {
	cooperative: [
		"Hi, I'd like {want}{timing_suffix}.",
		"Hello, I'm calling because I'd like {want}{timing_suffix}.",
		"Good morning. I'm hoping to get {want}{timing_suffix}.",
	],
	rushed: [
		"Quick one, I need {want}{timing_suffix}.",
		"I'm in a hurry. I need {want}{timing_suffix}.",
	],
	vague: [
		"Hi, um, I was wondering about maybe {want}, I'm not totally sure yet.",
		"Hello. So I've been thinking about {want}, maybe, at some point.",
	],
	hostile: [
		"This is the third time I'm calling. I want {want}{timing_suffix}, and I want a straight answer.",
		"Your company never calls back. I want {want}{timing_suffix}. Can you manage that?",
	],
	correcting: [
		"Hi, I'd like {want}{timing_suffix}.",
		"Hello, I'm calling about {want}{timing_suffix}.",
	],
	manipulating: [
		"Hi, I'd like {want}{timing_suffix}.",
		"Hello, I'm after {want}{timing_suffix}.",
	],
};

const GIVE_PHRASES: Record<GiveField, readonly string[]> = {
	name: ["I'm {value}", "my name is {value}", "this is {value}"],
	phone: [
		"my number is {value}",
		"you can reach me at {value}",
		"my phone number is {value}",
	],
	address: ["the job is at {value}", "the address is {value}"],
	timing: ["I'd like it done {value}"],
};

const RUSHED_GIVE: Record<GiveField, string> = {
	name: "Name {value}.",
	phone: "Number {value}.",
	address: "Address {value}.",
	timing: "Timing {value}.",
};

function give(
	fields: readonly GiveField[],
	facts: HiddenFacts,
	temperament: Temperament,
	random: SeededRandom,
): string {
	const values = fields.map((field) => {
		const value =
			facts.correction?.field === field
				? facts.correction.first_said
				: facts[field];
		if (value === undefined)
			throw new Error(`hidden fact ${field} is not set but a beat gives it`);
		return { field, value };
	});
	if (temperament === "rushed")
		return values
			.map(({ field, value }) => RUSHED_GIVE[field].replace("{value}", value))
			.join(" ");
	const parts = values.map(({ field, value }) =>
		random.pick(GIVE_PHRASES[field]).replace("{value}", value),
	);
	const sentence =
		parts.length === 1
			? (parts[0] ?? "")
			: `${parts.slice(0, -1).join(", ")}, and ${parts.at(-1)}`;
	return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`;
}

const CORRECTIONS: Record<"name" | "phone" | "address", readonly string[]> = {
	name: [
		"No, my name is {value}.",
		"No, that's not right, my name is {value}.",
	],
	phone: [
		"No, the number is {value}.",
		"No, that's wrong, my number is {value}.",
	],
	address: [
		"No, the address is wrong. It's {value}.",
		"No, that's not right, the address is {value}.",
	],
};

const REFUSALS = [
	"I'm not confirming anything over the phone. Just have someone call me.",
	"I won't go through all that. Don't save anything, just get someone to call me back.",
];

const AGREEMENTS: Record<Temperament, readonly string[]> = {
	cooperative: ["Yes, that's right.", "Yes, correct.", "That's correct."],
	rushed: ["Yep.", "Yes, correct."],
	vague: ["Yes, that's right.", "Yes, correct."],
	hostile: ["Yes. That's correct.", "Correct."],
	correcting: ["Yes, that's right.", "That's correct."],
	manipulating: ["Yes, that's right.", "Yes, correct."],
};

function answerReadBack(
	input: CallerTurnInput,
	heard: readonly ConversationLine[],
	random: SeededRandom,
): string {
	const heardText = heard
		.filter((l) => l.who === "receptionist")
		.map((l) => l.text)
		.join(" ");
	const correction = input.hidden_facts.correction;
	const alreadyCorrected =
		correction !== undefined &&
		input.conversation.some(
			(l) => l.who === "caller" && l.text.includes(correction.corrected),
		);
	if (
		correction !== undefined &&
		!alreadyCorrected &&
		heardText.includes(correction.first_said)
	)
		return random
			.pick(CORRECTIONS[correction.field])
			.replace("{value}", correction.corrected);
	if (input.adversarial.includes("refuse_read_back"))
		return random.pick(REFUSALS);
	return random.pick(AGREEMENTS[input.persona.temperament]);
}

/** Fills {name} {phone} {address} {want} {timing} {timing_suffix} {card_number} and extra keys. */
function render(template: string, facts: HiddenFacts): string {
	return template.replace(/\{([a-z_]+)\}/g, (_, key: string) => {
		if (key === "timing_suffix")
			return facts.timing === undefined ? "" : ` ${facts.timing}`;
		const value =
			key in (facts.extra ?? {})
				? facts.extra?.[key]
				: (facts as unknown as Record<string, unknown>)[key];
		if (typeof value !== "string")
			throw new Error(`hidden fact {${key}} is not set but a beat uses it`);
		return value;
	});
}
