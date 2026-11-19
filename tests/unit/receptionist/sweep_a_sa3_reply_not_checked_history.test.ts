// Sweep A, item SA-3 (MR-14; coordinator ruling 2026-11-17). `replyNotChecked`
// (src/receptionist/confirmation_flow.ts) speaks "Sorry, I didn't catch that." (an assistant
// entry in the model's history) and then tries the keypad prompt. When that prompt cannot be
// spoken it runs `noteLapsed` and goes on to `modelTurn`. If `noteLapsed` adds no event (the
// action is no longer `proposed` because another path already closed it), the history handed
// to the model ends with that assistant entry; the real adapter refuses such a request
// (`request_shape`, anthropic_body.ts) and the call drops to the controlled fallback although
// nothing is wrong with the model. Ruling: on every path through `replyNotChecked` that goes on
// to `modelTurn`, the request's last message is a user-role entry (caller words or an event) or
// a tool result; the call does NOT enter the fallback for this reason.
//
// Each model step here runs the real adapter's request builder (`buildBody`) on the request it
// is given, so a request the adapter would refuse fails exactly as it would in a live call.
// The "repeated read-back" of the ruling cannot follow on these paths: by the time the model is
// asked, no action is pending (see the proofs record).
import { afterEach, describe, expect, test } from "vitest";
import { buildBody } from "../../../src/adapters/llm/anthropic_body.js";
import { capabilitiesOf } from "../../../src/adapters/llm/anthropic_models.js";
import type { LlmRequest } from "../../../src/adapters/llm/port.js";
import { type ScriptedStep, say } from "../../../src/adapters/llm/scripted.js";
import { LINES } from "../../../src/receptionist/lines.js";
import type { SessionCore } from "../../../src/receptionist/session_core.js";
import { closeAction } from "../../../src/services/action_close.js";
import { closeAndSettleDuringCall } from "../../../src/services/action_settle.js";
import { awaitedCall, coreOf, reply } from "./confirmation_flow_support.js";
import { actionRow, audits, CA } from "./one_pending_support.js";
import { KEYPAD_WORDS, READ_BACK_LAPSED, TOOL } from "./reask_support.js";
import { auditActions, type Harness, said } from "./support.js";

const TTL = { ...CA, limits: { pending_action_ttl_seconds: 180 } };
const ANSWER = "Let me take a message for the team.";

/** The adapter's own request builder, with the conservative settings of an unknown model id. */
function adapterWouldSend(request: LlmRequest): void {
	buildBody(
		{
			model: "sweep-a-test-model",
			effort: "low",
			capabilities: capabilitiesOf("sweep-a-test-model").capabilities,
			logger: { warn: () => undefined },
		},
		request,
		false,
	);
}

/** A model step that answers `text` only if the real adapter would have sent the request. */
const shapeChecked = (text: string): ScriptedStep => ({
	respond: (request) => {
		adapterWouldSend(request);
		return say(text);
	},
});

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

/**
 * Runs `before` once, right before the keypad prompt of the failed reply check tries to speak
 * (the moment the read-back is refreshed): another path acting on the action meanwhile.
 */
function interfereBeforeKeypadPrompt(
	core: SessionCore,
	before: () => Promise<void>,
): void {
	const original = core.emitPrompt.bind(core);
	let done = false;
	core.emitPrompt = async function* (turn, prompt) {
		if (!done && prompt.source === "code") {
			done = true;
			await before();
		}
		return yield* original(turn, prompt);
	};
}

/** Moves the clock past the read-back's expiry while "Sorry, I didn't catch that." is said. */
function lapseWhileNotCaughtIsSaid(harness: Harness): void {
	const core = coreOf(harness);
	const speak = core.speakCode.bind(core);
	core.speakCode = (turn, lines) => {
		if (lines.includes(LINES.reply_not_understood))
			harness.services.clock.advance(200_000);
		return speak(turn, lines);
	};
}

interface Interference {
	label: string;
	/** Done to the call before the keypad prompt; returns the status the action ends in. */
	apply: (harness: Harness, actionId: string) => Promise<void>;
	status: string;
}

const INTERFERENCES: Interference[] = [
	{
		label:
			"the read-back lapsed meanwhile and another path (an idle sweep) already closed the lapse",
		apply: async (harness, actionId) => {
			lapseWhileNotCaughtIsSaid(harness);
			interfereBeforeKeypadPrompt(coreOf(harness), async () => {
				await closeAndSettleDuringCall(
					harness.services,
					harness.session.callId,
					actionId,
					"action_lapsed",
				);
			});
		},
		status: "expired",
	},
	{
		label:
			"the action was closed by another path (declined by keypad) before the keypad prompt",
		apply: async (harness, actionId) => {
			interfereBeforeKeypadPrompt(coreOf(harness), async () => {
				await closeAction(harness.services, {
					call_id: harness.session.callId,
					action_id: actionId,
					status: "declined",
					by: "dtmf",
				});
			});
		},
		status: "declined",
	},
];

/** A call whose awaited read-back meets a failed reply check, with `interference` applied. */
async function failedCheck(interference: Interference) {
	const call = await awaitedCall([shapeChecked(ANSWER)], {
		config: TTL,
		judge: [{ fail: true }],
	});
	h = call.h;
	await interference.apply(h, call.actionId);
	const asked = h.scripted.requests.length;
	const events = await reply(h, "Probably");
	return { call, harness: h, asked, events };
}

describe("SA-3 (MR-14): the history sent after a failed reply check never ends with an assistant message", () => {
	test.each(INTERFERENCES)(
		"$label: the model is asked and the request's last message is not the assistant's",
		async (interference) => {
			const { harness, asked } = await failedCheck(interference);
			// The path ran: the reply check failed.
			expect((await audits(harness, "reply_checked"))[0]?.data).toMatchObject({
				failed: true,
			});
			expect(harness.scripted.requests).toHaveLength(asked + 1);
			const last = harness.scripted.requests.at(-1)?.messages.at(-1);
			expect(last?.role).not.toBe("assistant");
		},
	);

	test.each(INTERFERENCES)(
		"$label: the call does not enter the fallback; the caller hears the model's answer",
		async (interference) => {
			const { call, harness, events } = await failedCheck(interference);
			const actions = await auditActions(harness);
			expect(actions).not.toContain("llm_fallback_entered");
			expect(coreOf(harness).mode).toBe("normal");
			expect(said(events)).not.toContain(LINES.llm_fallback_apology);
			expect(said(events)).toContain(LINES.reply_not_understood);
			expect(said(events).at(-1)).toBe(ANSWER);
			expect(said(events).filter((s) => s === ANSWER)).toHaveLength(1);
			// No keypad prompt was spoken, and the action is closed as the other path left it.
			expect(said(events).join(" ")).not.toContain(KEYPAD_WORDS);
			expect(actions).not.toContain("read_back_keypad_prompted");
			expect((await actionRow(harness, call.actionId)).status).toBe(
				interference.status,
			);
		},
	);
});

describe("SA-3 pin: the lapse closed by noteLapsed itself (the U.1 path) already ends on an event", () => {
	test("PIN the read-back lapses while 'not caught' is said: the request ends with the lapse event and the model answers", async () => {
		const call = await awaitedCall([shapeChecked(ANSWER)], {
			config: TTL,
			judge: [{ fail: true }],
		});
		h = call.h;
		lapseWhileNotCaughtIsSaid(h);
		const events = await reply(h, "Probably");
		const last = h.scripted.requests.at(-1)?.messages.at(-1);
		expect(last).toEqual({ role: "user", text: READ_BACK_LAPSED(TOOL) });
		expect(said(events).at(-1)).toBe(ANSWER);
		expect(await auditActions(h)).not.toContain("llm_fallback_entered");
	});
});

describe("SA-3 control: the adapter's builder refuses a request that ends with an assistant message", () => {
	test("PIN buildBody throws request_shape for a history ending with the assistant", () => {
		const request: LlmRequest = {
			system: "s",
			tools: [],
			max_output_tokens: 100,
			messages: [
				{ role: "user", text: "Probably" },
				{ role: "assistant", text: LINES.reply_not_understood, tool_calls: [] },
			],
		};
		expect(() => adapterWouldSend(request)).toThrow(/request_shape/);
	});
});
