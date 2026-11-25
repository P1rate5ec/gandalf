// Onboarding by talking, and the questions nobody could answer: proposals change nothing, the
// owner's yes to the exact value writes the file, and one question is one row.
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { onboard } from "../../../src/cli/onboard.js";
import { DEFAULT_BUSINESS_CONFIG_PATH } from "../../../src/config/business.js";
import { readBusinessFile } from "../../../src/config/business_file.js";
import {
	calls,
	contacts,
	factProposals,
	leads,
	toolInvocations,
	unansweredHits,
	unansweredQuestions,
} from "../../../src/db/schema.js";
import {
	listProposals,
	proposeFact,
} from "../../../src/services/owner_day/facts.js";
import {
	harvestUnanswered,
	listUnanswered,
} from "../../../src/services/owner_day/unanswered.js";
import { deleteContactData } from "../../../src/services/retention.js";
import {
	createOwnerRegistry,
	withheldTools,
} from "../../../src/tools/owner/index.js";
import {
	createTestDeps,
	TEST_CARD,
	type TestDeps,
} from "../services/support.js";
import { type Bench, toolBench } from "./tool_bench.js";

const CALL = "00000000-0000-4000-8000-00000000ca11";
const CALL_2 = "00000000-0000-4000-8000-00000000ca12";
const CONTACT = "00000000-0000-4000-8000-0000000000c1";
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

let deps: TestDeps;
let dir: string;
let file: string;
let bench: Bench;
beforeEach(async () => {
	deps = await createTestDeps({
		topics: {
			services: { answer: "Decks and fences." },
			service_area: { answer: "Toronto only." },
		},
	});
	dir = mkdtempSync(join(tmpdir(), "owner-facts-"));
	file = join(dir, "business.yaml");
	writeFileSync(file, "# the owner's\nbusiness:\n  name: FICTIONAL Example\n");
	bench = await toolBench(deps, { business_file: file });
});
afterEach(async () => {
	rmSync(dir, { recursive: true, force: true });
	await deps.close();
});

const data = (r: { data?: unknown }) => r.data as Record<string, never>;

async function seedCalls(): Promise<void> {
	await deps.db
		.insert(contacts)
		.values({ id: CONTACT, fullName: "Pat Example" });
	const at = deps.clock.now();
	for (const call of [CALL, CALL_2])
		await deps.db.insert(calls).values({
			id: call,
			direction: "inbound",
			provider: "simulator",
			providerCallId: call,
			startedAt: at,
			...(call === CALL ? { contactId: CONTACT } : {}),
		});
	const tool = (
		n: number,
		call: string,
		name: string,
		args: unknown,
		result: unknown,
	) =>
		deps.db.insert(toolInvocations).values({
			id: id(n),
			callId: call,
			toolName: name,
			toolCallId: `t${n}`,
			args,
			result,
			status: "ok",
			createdAt: at,
		});
	const unknown = { status: "unknown", code: "not_configured" };
	await tool(1, CALL, "get_business_info", { topic: "financing" }, unknown);
	await tool(2, CALL_2, "get_business_info", { topic: "financing" }, unknown);
	await tool(
		3,
		CALL,
		"get_business_info",
		{ topic: "services" },
		{ status: "ok" },
	);
	await tool(
		4,
		CALL,
		"search_products",
		{ query: "hot tub covers" },
		{
			status: "unknown",
			code: "no_match",
			data: { products: [] },
		},
	);
	await deps.db.insert(leads).values([
		{
			id: id(11),
			callId: CALL,
			contactId: CONTACT,
			kind: "construction",
			jobType: "plumbing",
			locationText: "14 King Street, Sudbury",
			createdAt: at,
		},
		{
			id: id(12),
			callId: CALL_2,
			kind: "construction",
			jobType: "a deck",
			locationText: "Toronto",
			createdAt: at,
		},
	]);
}

test("one row for each question, with a count and an example call; running again adds nothing", async () => {
	await seedCalls();
	expect(await harvestUnanswered(deps)).toBe(5);
	expect(await harvestUnanswered(deps)).toBe(0);
	const rows = await listUnanswered(deps);
	expect(rows.map((r) => [r.kind, r.label, r.count])).toEqual(
		expect.arrayContaining([
			["fact", "financing", 2],
			["product", "hot tub covers", 1],
			["service", "plumbing", 1],
			["area", "sudbury", 1],
		]),
	);
	expect(rows).toHaveLength(4);
	expect(rows[0]).toMatchObject({ label: "financing", count: 2 });
	expect([CALL, CALL_2]).toContain(rows[0]?.example_call_id);
	// No street, number or caller's sentence was copied.
	expect(
		JSON.stringify(await deps.db.select().from(unansweredQuestions)),
	).not.toMatch(/king|14/i);
});

// L11 (review of 2026-11-24)
test("the list of unanswered questions says that it writes, and needs no yes", () => {
	const prepared = createOwnerRegistry().prepare(
		["list_unanswered"],
		"list_unanswered",
		{},
	);
	// A call that only reads counts as repeatable.
	expect(prepared).toMatchObject({
		ok: true,
		call: { gate: "run", repeatable: false },
	});
});

test("nothing is out of area or unmatched while the owner has not said what is", async () => {
	await seedCalls();
	const bare = { ...deps, config: { ...deps.config, topics: {} } };
	await harvestUnanswered(bare);
	expect((await listUnanswered(deps)).map((r) => r.kind).sort()).toEqual([
		"fact",
		"product",
	]);
});

test("an answer is proposed with the owner's words and changes nothing until the exact yes", async () => {
	await seedCalls();
	const asked = data(await bench.run("list_unanswered")) as unknown as {
		questions: { unanswered_id: string; suggested_path: string | null }[];
	};
	const question = asked.questions.find(
		(q) => q.suggested_path === "topics.financing",
	);
	expect(
		bench.gate("propose_fact", {
			path: "topics.financing",
			words: "w",
			value_json: "{}",
			unanswered_id: "",
		}),
	).toBe("run");
	const before = readFileSync(file, "utf8");
	const made = data(
		await bench.run("propose_fact", {
			path: "topics.financing",
			words: "we do not finance, tell them that",
			value_json: JSON.stringify({ answer: "We do not offer financing." }),
			unanswered_id: question?.unanswered_id,
		}),
	) as unknown as { proposal_id: string; value_json: string };
	expect(readFileSync(file, "utf8")).toBe(before);
	expect(await listProposals(deps)).toMatchObject([
		{ words: "we do not finance, tell them that", state: "proposed" },
	]);
	const args = {
		proposal_id: made.proposal_id,
		path: "topics.financing",
		value_json: made.value_json,
	};
	expect(bench.gate("confirm_fact", args)).toBe("approve");
	expect((await bench.bare("confirm_fact", args)).status).not.toBe("ok");
	// Another value than the one that was proposed and shown is refused.
	expect(
		await bench.run("confirm_fact", {
			...args,
			value_json: '{"answer":"Yes"}',
		}),
	).toMatchObject({ code: "changed" });
	expect(readFileSync(file, "utf8")).toBe(before);
	const done = await bench.run("confirm_fact", args);
	expect(done).toMatchObject({ status: "ok" });
	expect(JSON.stringify(done.data)).toMatch(/next restart/);
	expect(readBusinessFile(file).config.topics.financing?.answer).toBe(
		"We do not offer financing.",
	);
	expect(readdirSync(join(dir, "versions"))).toHaveLength(1);
	// The running business did not change, and the question is off the list.
	expect(deps.config.topics.financing).toBeUndefined();
	expect((await listUnanswered(deps)).map((r) => r.label)).not.toContain(
		"financing",
	);
	expect(await bench.run("confirm_fact", args)).toMatchObject({
		code: "not_open",
	});
});

test("the interview asks in order, reads plain words, and refuses what it cannot read", async () => {
	const next = data(await bench.run("next_business_question")) as unknown as {
		next: { path: string }[];
	};
	expect(next.next[0]?.path).toBe("business.spoken_name");
	expect(
		await bench.run("propose_fact", {
			path: "hours.weekly",
			words: "whenever",
			value_json: "",
			unanswered_id: "",
		}),
	).toMatchObject({ status: "refused", code: "not_understood" });
	expect(
		await bench.run("propose_fact", {
			path: "locale.timezone",
			words: "Mars",
			value_json: '"Mars/Olympus"',
			unanswered_id: "",
		}),
	).toMatchObject({ status: "refused", code: "not_valid" });
	expect(
		bench.gate("propose_fact", {
			path: "retention.call_days",
			words: "w",
			value_json: "1",
			unanswered_id: "",
		}),
	).not.toBe("run");
});

test("a newer proposal replaces the older, a dropped one is gone, and a card is never kept", async () => {
	const path = "business.spoken_name";
	const propose = (value: string, words: string) =>
		proposeFact(deps, { path, value, words, source: "assistant" });
	await propose("One", "one");
	const second = await propose("Two", `two ${TEST_CARD}`);
	const open = await listProposals(deps);
	expect(open).toHaveLength(1);
	expect(open[0]?.words).not.toContain("4111");
	expect((await propose(TEST_CARD, "x")).ok).toBe(false);
	if (!second.ok) throw new Error("no proposal");
	expect(
		await bench.run("drop_fact", { proposal_id: second.value.proposal_id }),
	).toMatchObject({ status: "ok" });
	expect(await listProposals(deps)).toEqual([]);
});

test("without a business file the writing tools are withheld, and the client's file is refused", async () => {
	expect(withheldTools({})).toEqual(
		expect.arrayContaining([
			"propose_fact",
			"confirm_fact",
			"run_practice_calls",
		]),
	);
	expect(withheldTools({ business_file: file })).not.toContain("confirm_fact");
	expect(createOwnerRegistry().names()).toContain("list_unanswered");
	const client = await toolBench(deps, {
		business_file: DEFAULT_BUSINESS_CONFIG_PATH,
	});
	const before = readFileSync(DEFAULT_BUSINESS_CONFIG_PATH, "utf8");
	const made = await proposeFact(deps, {
		path: "business.spoken_name",
		value: "X",
		words: "x",
		source: "assistant",
	});
	if (!made.ok) throw new Error("no proposal");
	expect(
		await client.run("confirm_fact", {
			proposal_id: made.value.proposal_id,
			path: "business.spoken_name",
			value_json: made.value.value_json,
		}),
	).toMatchObject({ code: "client_file" });
	expect(readFileSync(DEFAULT_BUSINESS_CONFIG_PATH, "utf8")).toBe(before);
});

test("pnpm onboard: a skip, an unreadable answer, a no, a yes, and stop", async () => {
	const said: string[] = [];
	const answers = [
		"Example",
		"yes",
		"Canada",
		"America/Toronto",
		"no",
		"cad",
		"yes",
		"stop",
	];
	const asked: string[] = [];
	const saved = await onboard({
		deps,
		file,
		client_file: false,
		print: (text) => said.push(text),
		ask: async (prompt) => {
			asked.push(prompt);
			return answers.shift() ?? "stop";
		},
	});
	expect(saved).toBe(2);
	const now = readBusinessFile(file);
	expect(now.config.business.spoken_name).toBe("Example");
	expect(now.config.locale).toMatchObject({ currency: "CAD" });
	expect(now.config.locale.timezone).toBeUndefined();
	expect(said.join("\n")).toContain("next restart");
	const rows = await deps.db.select().from(factProposals);
	expect(rows.map((r) => [r.path, r.state, r.words])).toEqual(
		expect.arrayContaining([
			["business.spoken_name", "confirmed", "Example"],
			["locale.timezone", "declined", "America/Toronto"],
		]),
	);
	// The client's own file needs its flag.
	expect(
		await onboard({
			deps,
			file: DEFAULT_BUSINESS_CONFIG_PATH,
			client_file: false,
			print: (text) => said.push(text),
			ask: async () => "yes",
		}),
	).toBe(0);
	expect(said.at(-1)).toContain("--client-file");
});

test("erasing a caller takes the labels only that caller gave", async () => {
	await seedCalls();
	await harvestUnanswered(deps);
	await proposeFact(deps, {
		path: "topics.note",
		value: { answer: "Ask for Pat Example." },
		words: "Pat Example knows",
		source: "assistant",
	});
	await deleteContactData(deps, CONTACT, "admin");
	const rows = await deps.db.select().from(unansweredQuestions);
	const labels = rows.map((r) => r.label);
	// A topic id is the tool's own word, asked for by two callers.
	expect(labels).toContain("financing");
	for (const gone of ["plumbing", "sudbury", "hot tub covers"])
		expect(labels).not.toContain(gone);
	expect(
		JSON.stringify(await deps.db.select().from(factProposals)),
	).not.toContain("Pat");
	expect(await deps.db.select().from(unansweredHits)).toHaveLength(5);
});
