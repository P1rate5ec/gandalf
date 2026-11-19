// Sweep A, item SA-4 (the empty-turn ruling, coordinator 2026-11-17). Today a turn whose input
// was handled by code can end with nothing said: a "No." to a read-back that code closes as
// declined, or a key press when nothing is awaited, followed by a model round that returns
// nothing speakable (no text at all, or reasoning only). Ruling: when code handled the turn's
// input and by the end of the turn neither code nor the model has said anything, code says
// one fixed line (a new LINES entry, "Okay. What else can I help you with?") and the turn ends
// normally: no fallback, no retry of the model, no audit of an unusable response. The line is
// said at most once per turn, never when anything else was said in the turn, never after a
// hang-up or transfer, never outside normal mode. The empty-reply rule for turns where the
// model alone answers the caller's own words stays exactly as it is (pinned below).
import { afterEach, describe, expect, test } from "vitest";
import type { LlmEvent } from "../../../src/adapters/llm/port.js";
import { type ScriptedStep, say } from "../../../src/adapters/llm/scripted.js";
import { LINES } from "../../../src/receptionist/lines.js";
import { awaitedCall, coreOf, reply } from "./confirmation_flow_support.js";
import { actionRow } from "./one_pending_support.js";
import { assistantTexts } from "./reask_support.js";
import {
	auditActions,
	auditOf,
	collect,
	type Harness,
	openSession,
	played,
	said,
	tools,
} from "./support.js";

const LINE = "Okay. What else can I help you with?";

/** A clean response with nothing in it. */
const NOTHING: ScriptedStep = { events: [] };
/** A clean response that carries only reasoning (no visible text, no tool call). */
const REASONING_ONLY: ScriptedStep = {
	events: [
		{
			type: "done",
			content: {
				provider: "anthropic",
				data: {
					blocks: [
						{ type: "thinking", thinking: "nothing to add", signature: "s" },
					],
					prefix: "p",
				},
			},
		} satisfies LlmEvent,
	],
};
const EMPTY_ROUNDS = [
	{ kind: "nothing at all", step: NOTHING },
	{ kind: "reasoning only", step: REASONING_ONLY },
];

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

function dtmf(harness: Harness, digits: string) {
	return collect(harness.session.handleInput({ kind: "dtmf", digits }));
}

/** What the turn said, and the facts the ruling fixes for a turn that ends on the line. */
async function expectLineOnly(
	harness: Harness,
	events: Awaited<ReturnType<typeof dtmf>>,
) {
	expect(said(events).join(" ")).toBe(LINE);
	const actions = await auditActions(harness);
	expect(actions).not.toContain("llm_fallback_entered");
	expect(JSON.stringify(await auditOf(harness.db))).not.toContain(
		"empty_reply",
	);
	expect(coreOf(harness).mode).toBe("normal");
	expect(
		events.some((e) => e.type === "action" && e.action.kind === "hangup"),
	).toBe(false);
}

interface CodeHandled {
	label: string;
	/** Builds the call and plays the input; `empty` serves the model round of that input. */
	run: (empty: ScriptedStep) => Promise<{
		harness: Harness;
		events: Awaited<ReturnType<typeof dtmf>>;
		askedBefore: number;
	}>;
}

const CODE_HANDLED: CodeHandled[] = [
	{
		label: 'a "No." to the heard read-back, closed as declined by code',
		run: async (empty) => {
			const call = await awaitedCall([empty]);
			h = call.h;
			const askedBefore = h.scripted.requests.length;
			const events = await reply(h, "No.");
			expect((await actionRow(h, call.actionId)).status).toBe("declined");
			return { harness: h, events, askedBefore };
		},
	},
	{
		label: "a key press after the details were committed (nothing awaited)",
		run: async (empty) => {
			const call = await awaitedCall([{ events: say("") }, empty]);
			h = call.h;
			await played(h, await reply(h, "Yes."));
			expect((await actionRow(h, call.actionId)).status).toBe("confirmed");
			const askedBefore = h.scripted.requests.length;
			return { harness: h, events: await dtmf(h, "1"), askedBefore };
		},
	},
	{
		label:
			"a key press right after the greeting (nothing pending, nothing awaited)",
		run: async (empty) => {
			h = await openSession({ steps: [empty] });
			await collect(h.session.greet());
			return { harness: h, events: await dtmf(h, "5"), askedBefore: 0 };
		},
	},
	{
		label: "key 2 on the heard read-back, closed as declined by code",
		run: async (empty) => {
			const call = await awaitedCall([empty]);
			h = call.h;
			const askedBefore = h.scripted.requests.length;
			const events = await dtmf(h, "2");
			expect((await actionRow(h, call.actionId)).status).toBe("declined");
			return { harness: h, events, askedBefore };
		},
	},
	{
		label:
			'a "Yes." when nothing is pending (code tells the model nothing was saved)',
		run: async (empty) => {
			h = await openSession({ steps: [empty] });
			await collect(h.session.greet());
			return {
				harness: h,
				events: await reply(h, "Yes."),
				askedBefore: 0,
			};
		},
	},
];

describe("SA-4: the fixed line is a LINES entry", () => {
	test("LINES holds the line exactly once", () => {
		const values: unknown[] = Object.values(LINES).filter(
			(v) => typeof v === "string",
		);
		expect(values.filter((v) => v === LINE)).toHaveLength(1);
	});
});

describe.each(EMPTY_ROUNDS)(
	"SA-4: the model returns $kind after code handled the input",
	({ step }) => {
		test.each(CODE_HANDLED)(
			"$label: code says the fixed line once and the turn ends normally",
			async ({ run }) => {
				const { harness, events } = await run(step);
				await expectLineOnly(harness, events);
			},
		);

		test.each(CODE_HANDLED)(
			"$label: the model is asked once (no retry)",
			async ({ run }) => {
				const { harness, events, askedBefore } = await run(step);
				expect(said(events).join(" ")).toBe(LINE);
				expect(harness.scripted.requests).toHaveLength(askedBefore + 1);
			},
		);
	},
);

describe("SA-4: the line is part of what the model sees next", () => {
	test('after the declined "No.", the next request has the line as one assistant entry', async () => {
		const call = await awaitedCall([NOTHING, { events: say("Sure.") }]);
		h = call.h;
		await played(h, await reply(h, "No."));
		await reply(h, "I want Tuesday instead.");
		const texts = assistantTexts(h.scripted.requests.at(-1));
		expect(texts.filter((t) => t === LINE)).toHaveLength(1);
	});
});

describe("SA-4 pins: when the line is NOT said", () => {
	test('PIN the model answers the declined "No.": only the model\'s words', async () => {
		const call = await awaitedCall([{ events: say("What should I change?") }]);
		h = call.h;
		const events = await reply(h, "No.");
		expect(said(events)).toEqual(["What should I change?"]);
	});

	test('PIN the "Yes." that code commits: code\'s outcome only, even with an empty model round', async () => {
		const call = await awaitedCall([NOTHING]);
		h = call.h;
		const events = await reply(h, "Yes.");
		expect(said(events)).toEqual(["Thank you, I've saved your details."]);
	});

	test('PIN the model hangs up after the declined "No." without a word: no line after a hang-up', async () => {
		const call = await awaitedCall([
			tools({ id: "e1", name: "end_call", args: { reason: "caller_request" } }),
		]);
		h = call.h;
		const events = await reply(h, "No.");
		expect(
			events.some((e) => e.type === "action" && e.action.kind === "hangup"),
		).toBe(true);
		expect(said(events)).not.toContain(LINE);
		expect(said(events).join(" ")).not.toContain("What else can I help");
	});

	test('PIN the model fails after the declined "No.": the fallback speaks, never the line', async () => {
		const call = await awaitedCall([
			{ error: "unavailable" },
			{ error: "unavailable" },
		]);
		h = call.h;
		const events = await reply(h, "No.");
		expect(coreOf(h).mode).toBe("fallback");
		expect(said(events)).toContain(LINES.llm_fallback_apology);
		expect(said(events).join(" ")).not.toContain("What else can I help");
	});

	test("PIN the model alone answers the caller's own words with nothing: retried once, then the fallback (MR-3 unchanged)", async () => {
		h = await openSession({ steps: [NOTHING, NOTHING] });
		await collect(h.session.greet());
		const events = await reply(h, "I need a deck built.");
		expect(h.scripted.requests).toHaveLength(2);
		expect(await auditActions(h)).toContain("llm_fallback_entered");
		expect(said(events)).toContain(LINES.llm_fallback_apology);
		expect(said(events).join(" ")).not.toContain("What else can I help");
	});
});
