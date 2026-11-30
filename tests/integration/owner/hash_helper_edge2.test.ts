import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { fence, openingText } from "../../../src/owner/prompts.js";
import { scrubText } from "../../../src/services/owner/agent_redact.js";
import {
	scrubKeeping,
	scrubStored,
} from "../../../src/services/owner/sha256_fields.js";
import { renderResult } from "../../../src/tools/owner/registry.js";
import type { World } from "../follow_ups/support.js";
import { approvalsWorld } from "../office/approvals_world.js";
import { type Bench, toolBench } from "./tool_bench.js";

/*
 * M2-Q6: edge review of the helper fix (e462d1f). "guard:" tests hold where the build is right.
 * The card is a published test number; every other value is made up.
 */

const CARD = "4111111111111111";
const HASH = "a".repeat(64);
const HEAD = JSON.stringify({ status: "ok", data: { payload_sha256: HASH } });
/** The card in two halves with this between them. */
const split = (by: string) => `${CARD.slice(0, 8)}${by}${CARD.slice(8)}`;
/** Characters the fence takes out of a text, and the card redactor does not. */
const DROPPED_BY_THE_FENCE: [string, string][] = [
	["U+0001", "\u0001"],
	["U+0002", "\u0002"],
	["U+0007", "\u0007"],
	["U+0008", "\u0008"],
];

/*
 * The fix cleans outside text before the scrub in renderResult. The other prompts fence text that
 * was scrubbed earlier, when it was stored: the fence then takes the character out and the card is
 * whole in the model's prompt.
 */
describe("a fence after the scrub cannot join a card", () => {
	test.each(DROPPED_BY_THE_FENCE)(
		"a specialist's report or a record, split by %s",
		(_name, by) => {
			const stored = scrubText(`Done. ${split(by)}`);
			expect(fence("agent.report", "booker", stored)).not.toContain(CARD);
		},
	);

	test("the earlier answer in the next task's first message", () => {
		const answer = scrubText(`Done. ${split("\u0001")}`);
		expect(
			openingText("and now?", [{ request: "check it", answer }]),
		).not.toContain(CARD);
	});

	test("an earlier answer kept beside a server hash", () => {
		const answer = scrubKeeping(
			`${HASH} ${split("\u0001")}`,
			new Set([HASH]),
		) as string;
		expect(fence("agent.recollection", "booker", answer)).not.toContain(CARD);
	});
});

describe("guards: the rendered result", () => {
	const rendered = (text: string, data: Record<string, unknown>) =>
		renderResult({
			status: "ok",
			data,
			untrusted: [{ source: "waiting.body", id: "x", text, max_chars: 600 }],
		});

	test.each([
		...DROPPED_BY_THE_FENCE,
		["a NUL", "\u0000"],
		["a zero-width space", "​"],
		["a soft hyphen", "­"],
		["the old markers", "p"],
	])("guard: outside text split by %s, beside a hash", (_name, by) => {
		expect(rendered(split(by), { payload_sha256: HASH })).not.toContain(CARD);
	});

	test("guard: a whole server hash between the halves keeps them apart", () => {
		expect(rendered(split(HASH), { payload_sha256: HASH })).not.toContain(CARD);
	});
});

describe("guards: the stored conversation", () => {
	const stored = (text: string) =>
		JSON.stringify(
			scrubStored([
				{ role: "tool", content: HEAD },
				{ role: "assistant", text, tool_calls: [] },
			]),
		);

	test.each([
		["a NUL", split("\u0000")],
		["two NULs", split("\u0000\u0000")],
		["the old markers", split("p")],
		["a zero-width space", split("​")],
		["a whole card on each side of two hashes", `${CARD}${HASH}${HASH}${CARD}`],
		["a card glued before a hash", `${CARD}${HASH}`],
		["a card glued after a hash", `${HASH}${CARD}`],
		[
			"a NUL inside a hash, beside a card",
			`${HASH.slice(0, 32)}\u0000${HASH.slice(32)} ${CARD}`,
		],
	])("guard: %s", (_label, text) => {
		expect(stored(text)).not.toContain(CARD);
	});
});

describe("guards: create_specialist's list of hashes", () => {
	const SHA_CARD = `ab${CARD}`.padEnd(64, "c");
	let w: World;
	let bench: Bench;
	beforeEach(async () => {
		w = await approvalsWorld();
		bench = await toolBench(w.deps);
	});
	afterEach(async () => {
		await w.close();
	});
	const create = (skills: string[]) =>
		bench.run("create_specialist", {
			name: "reader",
			purpose: "p",
			instructions: "i",
			tools: ["price_book_search"],
			skills,
		});

	test.each([
		["beside a word that is no hash", [SHA_CARD, "x"]],
		["beside a card", [SHA_CARD, CARD]],
		["written with 65 characters", [`${SHA_CARD}c`]],
		["alone, matching no skill", [SHA_CARD]],
		["beside an ordinary hash, matching no skill", [HASH, SHA_CARD]],
	])(
		"guard: a card-like value %s is refused and not echoed",
		async (_l, skills) => {
			const result = await create(skills);
			expect(result.status).not.toBe("ok");
			expect(renderResult(result)).not.toContain(CARD);
		},
	);
});
