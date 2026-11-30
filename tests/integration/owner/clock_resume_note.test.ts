// C1b: the clock after a resume. A run resumed between a tool result and its next model turn
// gets the clock of the resume on that result (owner/agent.ts). The clock note in both owner
// system prompts must name that place, and halt-resume cycles with no model turn between must
// not stack clocks on the result: it holds exactly one, the newest.
//
// The note is fixed text, so tests/unit/context/cache_prefix.test.ts (system prompt bytes stable
// across instants) is unaffected; that file is not changed here.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type {
	LlmClient,
	LlmEvent,
	LlmMessage,
	LlmRequest,
} from "../../../src/adapters/llm/port.js";
import {
	clockLine,
	orchestratorSystem,
	specialistSystem,
} from "../../../src/owner/prompts.js";
import type { OwnerRunner } from "../../../src/owner/runner.js";
import { getTask } from "../../../src/services/owner/agent_tasks.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	START,
	type TestDeps,
} from "../services/support.js";
import { createRunner, events, finished, type Turn } from "./support.js";

const HOUR = 3_600_000;

let deps: TestDeps;
let runner: OwnerRunner | undefined;
beforeEach(async () => {
	deps = await createTestDeps(SCHEDULING_CONFIG);
	runner = undefined;
});
afterEach(async () => {
	await runner?.close();
	await deps.close();
});

const zone = () => deps.config.locale.timezone ?? null;
const clockAt = (ms: number) =>
	clockLine(new Date(START.getTime() + ms), zone());

/** A whole line shaped like `clockLine`, any instant, any zone. */
const CLOCK =
	/^It is \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z \(UTC\)\. The business time zone is [^\n]*\.$/;
const clockLines = (text: string): string[] =>
	text.split("\n").filter((line) => CLOCK.test(line));

/**
 * A model that plays its steps in order (the last one repeats). "hang" waits until the run is
 * halted and then fails with the halt, as a real stream does: the turn never completes, so
 * nothing of it enters the history.
 */
class StepLlm implements LlmClient {
	readonly requests: LlmRequest[] = [];
	readonly hung: Promise<void>;
	#hung: () => void = () => undefined;
	#at = 0;
	constructor(private readonly steps: ("hang" | Turn)[]) {
		this.hung = new Promise((resolve) => {
			this.#hung = resolve;
		});
	}
	async *stream(
		request: LlmRequest,
		signal: AbortSignal,
	): AsyncGenerator<LlmEvent> {
		this.requests.push(structuredClone(request));
		const step = this.steps[Math.min(this.#at++, this.steps.length - 1)];
		if (step === undefined) throw new Error("no step");
		if (step === "hang") {
			this.#hung();
			await new Promise<never>((_, reject) => {
				if (signal.aborted) reject(signal.reason);
				signal.addEventListener("abort", () => reject(signal.reason), {
					once: true,
				});
			});
			return;
		}
		yield* events(step);
	}
}

const lastToolContent = (request: LlmRequest | undefined): string => {
	const last: LlmMessage | undefined = request?.messages.at(-1);
	return last?.role === "tool"
		? last.content
		: `(not a tool result: ${last?.role})`;
};

describe("C1b. the clock after a resume", () => {
	test("the clock note in both system prompts names the first result after a resume", () => {
		const note = (system: string) =>
			system
				.split("\n")
				.filter((line) => /time zone/i.test(line))
				.join("\n");
		const orchestrator = note(orchestratorSystem([], START, zone()));
		const specialist = note(
			specialistSystem(
				{ name: "s", purpose: "p", instructions: "i" },
				[],
				START,
				zone(),
			),
		);
		for (const text of [orchestrator, specialist]) {
			expect(text).toContain("The system's clock");
			expect(text).toMatch(/first (tool )?result after a resume/);
		}
	});

	test("two resumes in a row with no model turn between: the result holds one clock, the newest", async () => {
		// Run 1: a tool call, then halted during the next model turn (its result is the last message).
		const first = new StepLlm([
			{ calls: [{ name: "list_specialists" }] },
			"hang",
		]);
		runner = createRunner(deps, first);
		const submitted = await runner.submit("please handle it", "terminal");
		if (!submitted.ok) throw new Error("not submitted");
		const id = submitted.task_id;
		await first.hung;
		await runner.close();
		expect((await getTask(deps, id))?.finished_at).toBeNull();
		expect(lastToolContent(first.requests[1])).not.toContain("(not a tool");
		expect(clockLines(lastToolContent(first.requests[1]))).toEqual([]);

		// Resume 1, an hour on: the clock goes on that result; halted again before any turn completes.
		deps.clock.advance(HOUR);
		const second = new StepLlm(["hang"]);
		runner = createRunner(deps, second);
		expect(await runner.resume()).toBe(1);
		await second.hung;
		await runner.close();
		expect(clockLines(lastToolContent(second.requests[0]))).toEqual([
			clockAt(HOUR),
		]);

		// Resume 2, another hour on: the same result, with no model turn since resume 1.
		deps.clock.advance(HOUR);
		const third = new StepLlm(["Done."]);
		runner = createRunner(deps, third);
		expect(await runner.resume()).toBe(1);
		expect((await finished(deps, id)).final_text).toBe("Done.");
		const seen = lastToolContent(third.requests[0]);
		expect(clockLines(seen)).toEqual([clockAt(2 * HOUR)]);
		expect(seen.trimEnd().split("\n").at(-1)).toBe(clockAt(2 * HOUR));
	});

	test("each of two halted resumes sees exactly one clock on the result, its own (what was stored does not stack)", async () => {
		const first = new StepLlm([
			{ calls: [{ name: "list_specialists" }] },
			"hang",
		]);
		runner = createRunner(deps, first);
		const submitted = await runner.submit("please handle it", "terminal");
		if (!submitted.ok) throw new Error("not submitted");
		await first.hung;
		await runner.close();
		for (const hour of [1, 2]) {
			deps.clock.advance(HOUR);
			const again = new StepLlm(["hang"]);
			runner = createRunner(deps, again);
			expect(await runner.resume()).toBe(1);
			await again.hung;
			await runner.close();
			expect(clockLines(lastToolContent(again.requests[0]))).toEqual([
				clockAt(hour * HOUR),
			]);
		}
		expect((await getTask(deps, submitted.task_id))?.finished_at).toBeNull();
	});
});
