import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { LlmRequest } from "../../../src/adapters/llm/port.js";
import type { OwnerRunner } from "../../../src/owner/runner.js";
import {
	confirmedSha256In,
	scrubStored,
} from "../../../src/services/owner/sha256_fields.js";
import { renderResult } from "../../../src/tools/owner/registry.js";
import type { World } from "../follow_ups/support.js";
import { approvalsWorld } from "../office/approvals_world.js";
import { createRunner, delegate, finished, RoleLlm } from "./support.js";
import { toolBench } from "./tool_bench.js";

/*
 * M2-Q5: edge review of m-2 round 2 (0b0669d), the shared hash helper. "guard:" tests hold where
 * the build is right. The card is a published test number; every other value is made up.
 */

const CARD = "4111111111111111";
const HASH = "a".repeat(64);
/** Two halves of the card with the helper's own placeholder between them, as anyone can write it. */
const MARKER = "p";
const SPLIT = `${CARD.slice(0, 8)}${MARKER}${CARD.slice(8)}`;
/** What a tool answer's first line looks like when the server hands out a hash. */
const HEAD = JSON.stringify({ status: "ok", data: { payload_sha256: HASH } });
const holdsCard = (value: unknown) => JSON.stringify(value).includes(CARD);

let w: World;
let runner: OwnerRunner | undefined;
beforeEach(async () => {
	w = await approvalsWorld();
});
afterEach(async () => {
	await runner?.close();
	runner = undefined;
	await w.close();
});

/*
 * scrubKeeping sets server hashes aside behind private-use markers, scrubs, then puts them back.
 * A marker with no hash behind it is replaced by nothing, AFTER the scrub. Written into a text by
 * anyone (a caller, a message, a web page, the model), it hides a card from the redactor and then
 * joins it. It happens only where at least one hash is being kept.
 */
describe("a placeholder written by someone else cannot join a card", () => {
	const result = (data: Record<string, unknown>) =>
		renderResult({
			status: "ok",
			data,
			untrusted: [
				{
					source: "waiting.body",
					id: "x",
					text: `card ${SPLIT}`,
					max_chars: 600,
				},
			],
		});

	test("in outside text, beside a result that gives a hash: the model never reads the card", () => {
		expect(result({ payload_sha256: HASH })).not.toContain(CARD);
	});

	test("guard: beside a result that gives no hash it stays apart", () => {
		expect(result({})).not.toContain(CARD);
	});

	test.each([
		[
			"the model's own words",
			{ role: "assistant", text: `card ${SPLIT}`, tool_calls: [] },
		],
		["a later user line", { role: "user", text: `card ${SPLIT}` }],
		[
			"the arguments of a call",
			{
				role: "assistant",
				text: "",
				tool_calls: [{ id: "1", name: "x", arguments: { note: SPLIT } }],
			},
		],
	])(
		"in a stored conversation that was once handed a hash: %s",
		(_label, message) => {
			const stored = scrubStored([{ role: "tool", content: HEAD }, message]);
			expect(holdsCard(stored)).toBe(false);
		},
	);

	/* The same through the real runner: a price file is checked (a hash), then the model speaks. */
	test("in a real run: nothing stored holds the card", async () => {
		const csv =
			"code,description,unit,cost,price,currency,tax_class\nA,One,each,,2,CAD,standard\n";
		const devices = { workspace: { read: async () => csv } as never };
		const check = {
			calls: [{ name: "price_book_check_file", args: { path: "p.csv" } }],
		};
		const llm = new RoleLlm({
			orchestrator: [
				...delegate("pricer", ["price_book_check_file"]),
				"finished",
			],
			pricer: [check, { text: `The card is ${SPLIT}.`, ...check }, "done"],
		});
		runner = createRunner(w.deps, llm, { devices });
		const submitted = await runner.submit("check p.csv", "terminal");
		if (!submitted.ok) throw new Error(submitted.code);
		await finished(w.deps, submitted.task_id);
		expect(llm.of("pricer").length).toBeGreaterThanOrEqual(3);
		let stored = "";
		for (const table of ["owner_agent_sessions", "owner_agent_steps"]) {
			const rows = await w.deps.db.execute(
				sql.raw(`select t::text as r from ${table} t`),
			);
			stored += (rows.rows as { r: string }[]).map((row) => row.r).join("\n");
		}
		expect(stored).not.toContain(CARD);
		const last = llm.of("pricer").at(-1) as LlmRequest;
		expect(createHash("sha256").update(csv).digest("hex")).toMatch(
			/^[0-9a-f]{64}$/,
		);
		expect(
			JSON.stringify(last.messages.filter((m) => m.role === "tool")),
		).toContain(createHash("sha256").update(csv).digest("hex"));
	});
});

/*
 * create_specialist takes a list of skill hashes (orchestration_tools.ts) that is not declared
 * with SHA256_ARG, and the helper only knows top-level fields.
 */
describe("every hash argument is declared", () => {
	/** A well-formed hash whose digits hold a card window. */
	const SHA_CARD = `ab${CARD}`.padEnd(64, "c");

	test("create_specialist accepts a skill hash that holds a card-like run", async () => {
		const bench = await toolBench(w.deps);
		expect(
			bench.gate("create_specialist", {
				name: "reader",
				purpose: "p",
				instructions: "i",
				tools: ["price_book_search"],
				skills: [SHA_CARD],
			}),
		).toBe("run");
	});

	test("guard: and with an ordinary hash", async () => {
		const bench = await toolBench(w.deps);
		expect(
			bench.gate("create_specialist", {
				name: "reader",
				purpose: "p",
				instructions: "i",
				tools: ["price_book_search"],
				skills: [HASH],
			}),
		).toBe("run");
	});
});

describe("guards: only the server's own hashes are trusted for storing", () => {
	const SHA_CARD = `ab${CARD}`.padEnd(64, "c");

	test.each([
		[
			"in a tool answer's outside text, not its first line",
			{
				role: "tool",
				content: `{"status":"ok"}\n{"data":{"sha256":"${SHA_CARD}"}}`,
			},
		],
		[
			"in the model's own words, shaped like a tool answer",
			{
				role: "assistant",
				text: `{"status":"ok","data":{"sha256":"${SHA_CARD}"}}`,
				tool_calls: [],
			},
		],
		[
			"in a call's arguments",
			{
				role: "assistant",
				text: "",
				tool_calls: [{ id: "1", name: "x", arguments: { sha256: SHA_CARD } }],
			},
		],
		[
			"under another key of a tool answer",
			{
				role: "tool",
				content: `{"status":"ok","data":{"note":"${SHA_CARD}"}}`,
			},
		],
		[
			"in a tool answer that is not JSON",
			{ role: "tool", content: `sha256 ${SHA_CARD}` },
		],
	])("guard: a hash %s is not kept whole", (_label, message) => {
		expect(confirmedSha256In([message]).size).toBe(0);
		expect(JSON.stringify(scrubStored([message]))).not.toContain(CARD);
	});

	test("guard: a kept hash keeps nothing beside it", () => {
		const stored = scrubStored([
			{ role: "tool", content: HEAD },
			{ role: "user", text: `${HASH} ${CARD} x${HASH} ${CARD}` },
		]);
		expect(holdsCard(stored)).toBe(false);
		expect(JSON.stringify(stored)).toContain(HASH);
	});

	test.each([
		["a 65th hex character after it", `${SHA_CARD}c`],
		["upper case", SHA_CARD.toUpperCase()],
	])("guard: a server hash is not kept when written with %s", (_l, text) => {
		const stored = scrubStored([
			{
				role: "tool",
				content: JSON.stringify({ status: "ok", data: { sha256: SHA_CARD } }),
			},
			{ role: "user", text },
		]) as { text?: string }[];
		expect(stored[1]?.text?.toLowerCase()).not.toContain(CARD);
	});
});
