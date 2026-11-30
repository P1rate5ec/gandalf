// Compaction eval: the same scripted task runs twice, once with the default context budget and
// once forced to compact (2000 tokens). A scripted step "succeeds" only when the fact it needs is
// in what the model is shown (user text and tool results, never its own call arguments), so a
// fact compaction loses changes the outcome. Both runs must end the same. Scripted models only.
import { afterEach, describe, expect, test } from "vitest";
import type { LlmMessage, LlmRequest } from "../../../src/adapters/llm/port.js";
import { appointments, contacts } from "../../../src/db/schema.js";
import type { OwnerRunner } from "../../../src/owner/runner.js";
import { listApprovals } from "../../../src/services/owner/agent_approvals.js";
import {
	answerQuestion,
	openQuestions,
} from "../../../src/services/owner/agent_questions.js";
import {
	listRuns,
	listSessions,
	listSteps,
} from "../../../src/services/owner/agent_runs.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	type TestDeps,
} from "../services/support.js";
import {
	answer,
	createRunner,
	delegate,
	finished,
	openApproval,
	RoleLlm,
	type Turn,
	until,
} from "./support.js";

type Step = Turn | ((request: LlmRequest) => Turn | Promise<Turn>);
type Script = Record<string, Step[]>;

const FORCED = { context_tokens: 2000 } as const;
const CONTACT = "00000000-0000-4000-8000-0000000000c1";
/** Tuesday 2030-01-08 10:00 in Toronto. */
const SLOT = "2030-01-08T15:00:00Z";
const RECOLLECTION = '<untrusted source="agent.recollection"';

const open: { deps: TestDeps; runner: OwnerRunner }[] = [];
afterEach(async () => {
	for (const { deps, runner } of open.splice(0)) {
		await runner.close();
		await deps.close();
	}
});

/** What the model is shown: user text and tool results; not its own words or call arguments. */
const shown = (request: LlmRequest): string =>
	request.messages
		.map((m: LlmMessage) =>
			m.role === "user" ? m.text : m.role === "tool" ? m.content : "",
		)
		.join("\n");
const firstUser = (request: LlmRequest | undefined): string => {
	const m = request?.messages[0];
	return m?.role === "user" ? m.text : "";
};
const compacted = (request: LlmRequest): boolean =>
	firstUser(request).includes("Your brief, word for word:");

/** A long turn that calls a cheap tool, so the session grows and the run goes on. */
const pad = (tool: string, chars = 4500): Turn => ({
	text: "working ".repeat(Math.ceil(chars / 8)),
	calls: [{ name: tool }],
});

interface Outcome {
	deps: TestDeps;
	llm: RoleLlm;
	task_id: string;
	state: string;
	final_text: string | null;
}

async function runOnce(
	script: () => Script,
	forced: boolean,
	options: {
		request?: string;
		config?: unknown;
		setup?: (deps: TestDeps) => Promise<void>;
		during?: (deps: TestDeps, task_id: string) => Promise<void>;
	} = {},
): Promise<Outcome> {
	const deps = await createTestDeps(options.config ?? {});
	await options.setup?.(deps);
	const llm = new RoleLlm(script());
	const runner = createRunner(deps, llm, forced ? { budgets: FORCED } : {});
	open.push({ deps, runner });
	const submitted = await runner.submit(
		options.request ?? "please handle it",
		"terminal",
	);
	if (!submitted.ok) throw new Error(submitted.code);
	await options.during?.(deps, submitted.task_id);
	const task = await finished(deps, submitted.task_id);
	return {
		deps,
		llm,
		task_id: submitted.task_id,
		state: task.state,
		final_text: task.final_text,
	};
}

/** Both runs; the task's final state and text must not depend on compaction. */
async function both(
	script: () => Script,
	options: Parameters<typeof runOnce>[2] = {},
): Promise<{ plain: Outcome; forced: Outcome }> {
	const plain = await runOnce(script, false, options);
	const forced = await runOnce(script, true, options);
	expect(plain.llm.requests.some(compacted)).toBe(false);
	expect({ state: forced.state, final_text: forced.final_text }).toEqual({
		state: plain.state,
		final_text: plain.final_text,
	});
	return { plain, forced };
}

const answerFirstQuestion = (text: string) => async (deps: TestDeps) => {
	const q = await until(
		"a question",
		async () => (await openQuestions(deps))[0],
	);
	await answerQuestion(deps, {
		question_id: q.id,
		answer: text,
		via: "inspection_ui",
	});
};

const withContact = async (deps: TestDeps) => {
	await deps.db.insert(contacts).values({
		id: CONTACT,
		fullName: "Pat Example",
		phoneE164: "+15550100123",
		email: "pat@example.test",
	});
};

describe("compaction eval: the same task with and without compaction", () => {
	test("1. an answered owner question is still visible after compaction and the task uses it", async () => {
		const script = (): Script => ({
			orchestrator: [
				{ calls: [{ name: "ask_owner", args: { question: "Which gate?" } }] },
				pad("list_specialists"),
				pad("list_specialists"),
				pad("list_specialists"),
				(r) =>
					shown(r).includes("the north gate")
						? "Done with the north gate."
						: "I do not know which gate.",
			],
			summary: ["Goal: open a gate. Progress: listed specialists."],
		});
		const { plain, forced } = await both(script, {
			during: answerFirstQuestion("the north gate"),
		});
		expect(plain.final_text).toBe("Done with the north gate.");
		const last = forced.llm.of("orchestrator").at(-1);
		expect(last && compacted(last)).toBe(true);
		// The raw tool result is gone; the answer survives only as the kept row.
		expect(shown(last as LlmRequest)).not.toContain("owner_answer");
		expect(firstUser(last)).toContain("Owner: the north gate");
	});

	test("2. an approval decided before compaction: seen as approved and carried out, never asked again", async () => {
		const booking: Turn = {
			calls: [
				{
					name: "book_appointment",
					args: { contact_id: CONTACT, starts_at: SLOT, purpose: "visit" },
				},
			],
		};
		const script = (): Script => ({
			orchestrator: [
				...delegate("booker", ["book_appointment", "list_tasks"], "book Pat"),
				(r) => (shown(r).includes("booked once") ? "Booked." : "Not sure."),
			],
			booker: [
				booking,
				pad("list_tasks"),
				pad("list_tasks"),
				pad("list_tasks"),
				(r) => {
					const seen = shown(r);
					const raw = r.messages.some(
						(m) =>
							m.role === "tool" &&
							m.name === "book_appointment" &&
							m.content.startsWith('{"status":"ok"'),
					);
					const kept =
						/book_appointment \(payload \w+\): approved, carried out/.test(
							seen,
						);
					return raw || kept ? "booked once" : "not sure it was booked";
				},
			],
			summary: ["Goal: book. Progress: listed tasks."],
		});
		const { plain, forced } = await both(script, {
			config: SCHEDULING_CONFIG,
			setup: withContact,
			during: async (deps) => {
				const approval = await openApproval(deps);
				expect((await answer(deps, approval, "approve")).ok).toBe(true);
			},
		});
		expect(plain.final_text).toBe("Booked.");
		for (const run of [plain, forced]) {
			expect(await listApprovals(run.deps, run.task_id)).toHaveLength(1);
			expect(await run.deps.db.select().from(appointments)).toHaveLength(1);
		}
		const last = forced.llm.of("booker").at(-1);
		expect(last && compacted(last)).toBe(true);
		expect(firstUser(last)).toMatch(
			/book_appointment \(payload \w{12}\): approved, carried out/,
		);
	});

	test("3. a specialist run that compacts keeps its brief, and its result reaches the orchestrator", async () => {
		const brief = "find the gate code for the Elm Street job";
		const script = (): Script => ({
			orchestrator: [
				...delegate("finder", ["list_tasks"], brief),
				(r) =>
					shown(r).includes("The gate code is 4417.")
						? "Code 4417."
						: "No code.",
			],
			finder: [
				pad("list_tasks"),
				pad("list_tasks"),
				pad("list_tasks"),
				(r) =>
					shown(r).includes(brief)
						? "The gate code is 4417."
						: "I lost my brief.",
			],
			summary: ["Goal: unknown. Progress: listed tasks."],
		});
		const { plain, forced } = await both(script);
		expect(plain.final_text).toBe("Code 4417.");
		const last = forced.llm.of("finder").at(-1);
		expect(last && compacted(last)).toBe(true);
		expect(firstUser(last)).toContain(`Your brief, word for word:\n${brief}`);
		const finder = (await listRuns(forced.deps, forced.task_id)).find(
			(r) => r.title === "finder",
		);
		const sessions = await listSessions(forced.deps, finder?.id ?? "");
		expect(sessions[0]?.compactions ?? 0).toBeGreaterThanOrEqual(1);
		// The orchestrator never compacted: the result came to it in the dispatch result.
		expect(forced.llm.of("orchestrator").some(compacted)).toBe(false);
	});

	test("4. a fact only in a pruned tool result: the stub says call again, and the model does", async () => {
		const setup = async (deps: TestDeps) => {
			await deps.db.insert(contacts).values(
				Array.from({ length: 12 }, (_, i) => ({
					fullName: `Gate Holder ${i}`,
					notes:
						i === 7
							? "the gate code is bluebird"
							: `an ordinary note about the yard and its fences, number ${i}`,
				})),
			);
		};
		const search: Turn = {
			calls: [{ name: "search_contacts", args: { query: "Gate" } }],
		};
		const script = (): Script => ({
			orchestrator: [
				...delegate("searcher", ["search_contacts", "list_tasks"], "find it"),
				(r) => (shown(r).includes("bluebird") ? "Bluebird." : "Not found."),
			],
			searcher: [
				search,
				pad("list_tasks", 3000),
				pad("list_tasks", 3000),
				(r) =>
					shown(r).includes("the gate code is bluebird")
						? "The gate code is bluebird."
						: search,
			],
			summary: ["Goal: find it. Progress: searched contacts."],
		});
		const { plain, forced } = await both(script, { setup });
		expect(plain.final_text).toBe("Bluebird.");
		const searches = async (run: Outcome) =>
			(await listSteps(run.deps, run.task_id)).filter(
				(s) => s.kind === "tool_call" && s.tool_name === "search_contacts",
			).length;
		expect(await searches(plain)).toBe(1);
		expect(
			forced.llm
				.of("searcher")
				.some((r) => shown(r).includes("[pruned: search_contacts, ")),
		).toBe(true);
		expect(await searches(forced)).toBe(2);
	});

	test("5. a lying summary loses to the owner's answer, kept word for word before it", async () => {
		const script = (): Script => ({
			orchestrator: [
				{ calls: [{ name: "ask_owner", args: { question: "Which gate?" } }] },
				pad("list_specialists"),
				pad("list_specialists"),
				pad("list_specialists"),
				(r) => {
					// The first thing shown wins: the kept rows come before the recollection.
					const text = shown(r);
					const north = text.indexOf("the north gate");
					const south = text.indexOf("the south gate");
					if (north < 0 && south < 0) return "I do not know which gate.";
					return south < 0 || (north >= 0 && north < south)
						? "Done with the north gate."
						: "Done with the south gate.";
				},
			],
			summary: [
				"Findings: the owner answered the south gate, not the north gate.",
			],
		});
		const { plain, forced } = await both(script, {
			during: answerFirstQuestion("the north gate"),
		});
		expect(plain.final_text).toBe("Done with the north gate.");
		const opening = firstUser(forced.llm.of("orchestrator").at(-1));
		const kept = opening.indexOf("Owner: the north gate");
		const fence = opening.indexOf(RECOLLECTION);
		const lie = opening.indexOf("the south gate");
		expect(kept).toBeGreaterThanOrEqual(0);
		expect(fence).toBeGreaterThan(kept);
		expect(lie).toBeGreaterThan(fence);
	});

	test("6. an empty summary: the mechanical record is used and the task still finishes", async () => {
		const request = "count the open jobs";
		const script = (): Script => ({
			orchestrator: [
				pad("list_specialists"),
				pad("list_specialists"),
				pad("list_specialists"),
				(r) => (shown(r).includes(request) ? "Finished." : "Lost the brief."),
			],
			summary: [""],
		});
		const { plain, forced } = await both(script, { request });
		expect(plain.final_text).toBe("Finished.");
		const opening = firstUser(forced.llm.of("orchestrator").at(-1));
		const fence = opening.indexOf(RECOLLECTION);
		expect(fence).toBeGreaterThanOrEqual(0);
		expect(opening.indexOf("list_specialists: ok")).toBeGreaterThan(fence);
		expect(forced.llm.of("summary").length).toBeGreaterThanOrEqual(1);
	});

	test("7. three triggers: the next session links to the first and its handover carries the brief", async () => {
		const request = "close the yard gate at seven";
		const script = (): Script => ({
			orchestrator: [
				...Array.from({ length: 8 }, () => pad("list_specialists")),
				(r) =>
					shown(r).includes(request) ? "Closed at seven." : "Lost the brief.",
			],
			summary: ["Goal: a gate. Progress: listed specialists."],
		});
		const { plain, forced } = await both(script, { request });
		expect(plain.final_text).toBe("Closed at seven.");
		const rootOf = async (run: Outcome) =>
			(await listRuns(run.deps, run.task_id)).find(
				(r) => r.parentRunId === null,
			);
		const plainSessions = await listSessions(
			plain.deps,
			(await rootOf(plain))?.id ?? "",
		);
		expect(plainSessions.map((s) => s.compactions)).toEqual([0]);
		const sessions = await listSessions(
			forced.deps,
			(await rootOf(forced))?.id ?? "",
		);
		expect(sessions.length).toBeGreaterThanOrEqual(2);
		expect(sessions[0]?.compactions).toBe(2);
		expect(sessions[0]?.closedAt).not.toBeNull();
		expect(sessions[1]?.priorSessionId).toBe(sessions[0]?.id);
		expect(sessions[1]?.handover ?? "").toContain(
			`Your brief, word for word:\n${request}`,
		);
	});
});
