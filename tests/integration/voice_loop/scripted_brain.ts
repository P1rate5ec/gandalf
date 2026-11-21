// The scripted model for each harness script (src/voice_loop/scripts/): what a brain with no real
// model answers when the robot plays that script. A harness script is the caller's side only;
// these are the other side, and they live with the tests because they prove wiring, never a model.
import type { LlmClient, LlmRequest } from "../../../src/adapters/llm/port.js";
import {
	ScriptedLlmClient,
	type ScriptedStep,
	say,
} from "../../../src/adapters/llm/scripted.js";
import type { ReplyJudgeStep } from "../../../src/adapters/reply_judge/scripted.js";
import type { CallStartInfo } from "../../../src/http/brain/live_types.js";
import { toolCall } from "./support.js";

export const LONG_ANSWER =
	"We build decks and fences for homeowners. Our zebra striped quartz specialists also handle patios. Please ask me anything else you like.";

export const AREAS_ANSWER =
	"We cover the whole city and the towns around it. Someone could usually come out within the week. Shall I take your details?";

/** The newest phone number the caller stated, as the model would pass it to the tool. */
function statedPhone(request: LlmRequest): string {
	const said = request.messages.flatMap((m) =>
		m.role === "user" ? [m.text] : [],
	);
	// Newest first: after a correction the last user message is the brain's own note.
	for (const text of said.reverse()) {
		const found = /\d{3} \d{3} \d{2} \d{2}/.exec(text);
		if (found !== null) return found[0];
	}
	throw new Error("the scripted model found no phone number");
}

const proposeDetails: ScriptedStep = {
	respond: (request) =>
		toolCall("save_caller_details", {
			full_name: "Ana Lima",
			phone: statedPhone(request),
		}).events,
};

const MODELS: Readonly<Record<string, () => ScriptedStep[]>> = {
	plain_enquiry: () => [
		{ events: say("We do decks and fences. We also do roofing.") },
		{ events: say("You're welcome. Goodbye.") },
	],
	barge_in_long_answer: () => [
		{ events: say(LONG_ANSWER) },
		{ events: say("Of course, I can ask the team to call you.") },
		{ events: say("We cover the whole city and the towns around it.") },
	],
	barge_in_mid_stream: () => [
		{ events: say(LONG_ANSWER) },
		{ events: say(AREAS_ANSWER) },
		{ events: say("Of course, I can ask the team to call you.") },
	],
	// The proposal ends its turn with the server's read-back; the judge says "changed" to the
	// correction and the model proposes again; "agreed" commits and the model only answers.
	phone_number_corrected: () => [
		proposeDetails,
		proposeDetails,
		{ events: say("Is there anything else I can help with?") },
	],
	silence: () => [
		toolCall("create_lead", { kind: "construction", job_type: "repainting" }),
		{ events: say("Happy to help with that. Are you still there?") },
	],
	dtmf_answer: () => [
		toolCall("save_caller_details", {
			full_name: "Dee Example",
			phone: "416 555 0142",
		}),
		{ events: say("Sorry, I didn't catch that.") },
		{ events: say("Thank you, your details are saved.") },
	],
	hangup_mid_turn: () => [
		{ events: say("Happy to help with a fence. Where is the job?") },
		{
			events: say(
				"It depends on the length. Most fences take a few days. Shall I take your details?",
			),
		},
	],
};

/** The reply judge's answers for a run of every harness script in order (one script uses it). */
export const JUDGE_STEPS: readonly ReplyJudgeStep[] = ["changed", "agreed"];

export function modelFor(script: string): ScriptedLlmClient {
	const steps = MODELS[script];
	if (steps === undefined) throw new Error(`no scripted model for ${script}`);
	return new ScriptedLlmClient(steps());
}

/** A model source for one brain serving every harness script: chosen by the provider call id. */
export function modelSource(): {
	source: (call: CallStartInfo) => LlmClient;
	models: Map<string, ScriptedLlmClient>;
} {
	const models = new Map<string, ScriptedLlmClient>();
	return {
		models,
		source: (call) => {
			const name = call.provider_call_id.split(":")[0] ?? "";
			const model = modelFor(name);
			models.set(name, model);
			return model;
		},
	};
}
