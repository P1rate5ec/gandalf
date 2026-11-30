import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { LlmRequest } from "../../../src/adapters/llm/port.js";
import type { OwnerRunner } from "../../../src/owner/runner.js";
import { listPriceBook } from "../../../src/services/office/price_book.js";
import { listSteps } from "../../../src/services/owner/agent_runs.js";
import { renderResult } from "../../../src/tools/owner/registry.js";
import type { World } from "../follow_ups/support.js";
import {
	approvalsWorld,
	waitingCampaign,
	waitingReminder,
} from "../office/approvals_world.js";
import {
	answer,
	createRunner,
	delegate,
	finished,
	openApproval,
	RoleLlm,
} from "./support.js";
import { toolBench } from "./tool_bench.js";

/*
 * M2-Q4: a run is stored and resumed. A real hash whose hex holds a card-like run must survive
 * the reload, so the run still acts on it; a card number in free text stays out. And no tool
 * hands back, under a hash's name, a value of the model's that nothing confirmed.
 * Every name and number is made up; the card is a published test number.
 */

const CARD = "4111111111111111";
/** Well formed, holds a card window, and matches nothing. */
const SHA_CARD = `ab${CARD}`.padEnd(64, "c");
const HEAD = "code,description,unit,cost,price,currency,tax_class\n";
/** A price file whose own, real SHA-256 holds a card window (found by trying codes). */
const CSV = `${HEAD}A152,One,each,,2,CAD,standard\n`;
const SHA = createHash("sha256").update(CSV).digest("hex");
const SAID = "One is $2 each";
const devices = { workspace: { read: async () => CSV } as never };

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

const PRICER = delegate("pricer", [
	"price_book_check_file",
	"price_book_import_file",
	"drop_message",
]);
const CHECK = {
	calls: [{ name: "price_book_check_file", args: { path: "p.csv" } }],
};
const importWith = (sha256: string, text?: string) => ({
	...(text === undefined ? {} : { text }),
	calls: [
		{
			name: "price_book_import_file",
			args: { path: "p.csv", sha256, added: 1, changed: 0 },
		},
	],
});

/**
 * A pricer checks the file, then asks to import it. The runner stops while the owner's yes is
 * awaited, the owner says yes, and a new runner takes the task up from what was stored.
 */
async function resumedImport(text?: string) {
	const first = new RoleLlm({
		orchestrator: [...PRICER, "finished"],
		pricer: [CHECK, importWith(SHA, text), "done"],
	});
	runner = createRunner(w.deps, first, { devices });
	const submitted = await runner.submit(SAID, "terminal");
	if (!submitted.ok) throw new Error(submitted.code);
	const approval = await openApproval(w.deps);
	await runner.close();
	await answer(w.deps, approval, "approve");

	const second = new RoleLlm({ orchestrator: ["finished"], pricer: ["done"] });
	runner = createRunner(w.deps, second, { devices });
	expect(await runner.resume()).toBe(1);
	await finished(w.deps, submitted.task_id);
	const after = second.of("pricer")[0] as LlmRequest;
	return { task_id: submitted.task_id, after };
}

/** What the model was handed back for the call of this tool. */
const resultOf = (request: LlmRequest, name: string): string =>
	request.messages
		.flatMap((m) => (m.role === "tool" && m.name === name ? [m.content] : []))
		.join("\n");

const IDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const runs = (text: string): string[] =>
	["4111", "1111"].filter((run) => text.replace(IDS, " ").includes(run));
/** Every stored conversation and step, as text. */
async function storedRuns(): Promise<string> {
	let all = "";
	for (const table of ["owner_agent_sessions", "owner_agent_steps"]) {
		const rows = await w.deps.db.execute(
			sql.raw(`select t::text as r from ${table} t`),
		);
		all += (rows.rows as { r: string }[]).map((row) => row.r).join("\n");
	}
	return all;
}

describe("a resumed run still has the real hash", () => {
	test("the import that waited across the restart goes through", async () => {
		const { after } = await resumedImport();
		expect(resultOf(after, "price_book_import_file")).toContain(
			'"status":"ok"',
		);
		expect(await listPriceBook(w.deps)).toHaveLength(1);
	});

	test("the reloaded conversation still gives the model the hash it was handed", async () => {
		const { after } = await resumedImport();
		expect(resultOf(after, "price_book_check_file")).toContain(SHA);
	});

	test("the model's own call reads back with the hash it gave", async () => {
		const { after } = await resumedImport();
		const given = after.messages.flatMap((m) =>
			m.role === "assistant"
				? m.tool_calls.filter((c) => c.name === "price_book_import_file")
				: [],
		);
		expect(
			given.map((c) => (c.arguments as { sha256?: string }).sha256),
		).toEqual([SHA]);
	});

	/* The steps the owner reads: the call's arguments and the check's answer. */
	test("the stored steps keep the confirmed hash", async () => {
		const { task_id } = await resumedImport();
		const steps = await listSteps(w.deps, task_id);
		const of = (tool: string, kind: string) =>
			JSON.stringify(
				steps
					.filter((s) => s.tool_name === tool && s.kind === kind)
					.map((s) => (kind === "tool_call" ? s.args : s.result)),
			);
		expect(of("price_book_import_file", "tool_call")).toContain(SHA);
		expect(of("price_book_check_file", "tool_result")).toContain(SHA);
	});
});

describe("after the reload, what is not a confirmed hash stays out", () => {
	test("guard: a card number the model wrote is in nothing stored or reloaded", async () => {
		const { after } = await resumedImport(`The owner's card is ${CARD}.`);
		expect(JSON.stringify(after.messages)).not.toContain(CARD);
		expect(await storedRuns()).not.toContain(CARD);
	});

	test("guard: a card-shaped hash that matches nothing is never stored raw", async () => {
		const first = new RoleLlm({
			orchestrator: [...PRICER, "finished"],
			pricer: [CHECK, importWith(SHA_CARD), "done"],
		});
		runner = createRunner(w.deps, first, { devices });
		const submitted = await runner.submit(SAID, "terminal");
		if (!submitted.ok) throw new Error(submitted.code);
		await finished(w.deps, submitted.task_id);
		expect(await listPriceBook(w.deps)).toEqual([]);
		const stored = await storedRuns();
		expect(stored).not.toContain(SHA_CARD);
		expect(stored).not.toContain(CARD);
		const last = first.of("pricer").at(-1) as LlmRequest;
		expect(runs(resultOf(last, "price_book_import_file"))).toEqual([]);
	});
});

/*
 * The sweep. renderResult keeps a 64-hex value under content_sha256, payload_sha256 and sha256.
 * The tools that take such a value from the model are these six; the other results under those
 * names (list_waiting_messages, list_campaigns, price_book_check_file, quarantine_skill,
 * skill search) are worked out by the server. No tool takes an object of any shape.
 */
describe("guard: no tool hands back an unconfirmed hash of the model's", () => {
	const reminder = async (extra: Record<string, unknown>) => ({
		queue_id: (await waitingReminder(w)).queue_id,
		...extra,
	});
	const campaign = async (extra: Record<string, unknown>) => ({
		campaign_id: await waitingCampaign(w),
		...extra,
	});
	test.each([
		["drop_message", () => reminder({ payload_sha256: SHA_CARD })],
		[
			"release_message",
			() =>
				reminder({
					payload_sha256: SHA_CARD,
					to: "[number ending 00]",
					body: "Hello.",
				}),
		],
		["cancel_campaign", () => campaign({ content_sha256: SHA_CARD })],
		[
			"start_campaign",
			() =>
				campaign({
					trigger_id: "announcement_run",
					audience_count: 2,
					content_sha256: SHA_CARD,
				}),
		],
		[
			"price_book_import_file",
			async () => ({ path: "p.csv", sha256: SHA_CARD, added: 1, changed: 0 }),
		],
		/* Its success result repeats the argument: only a confirmed one may get there. */
		["admit_skill", async () => ({ content_sha256: SHA_CARD })],
	] as const)("%s", async (name, args) => {
		const bench = await toolBench(w.deps, devices, SAID);
		const result = await bench.run(name, await args());
		expect(result.status).not.toBe("ok");
		expect(runs(renderResult(result))).toEqual([]);
		expect(runs(`${JSON.stringify(bench.asked())} ${bench.said()}`)).toEqual(
			[],
		);
	});
});
