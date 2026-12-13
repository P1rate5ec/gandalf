// Practice calls: the owner's own file, through the harness, and one page in plain words.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
	ChildPractice,
	practiceEnvironment,
} from "../../../src/adapters/practice/child.js";
import { runPracticeCli } from "../../../src/cli/practice.js";
import { practiceCalls } from "../../../src/evals/practice.js";
import { toolBench } from "../owner/tool_bench.js";
import { createTestDeps, type TestDeps } from "../services/support.js";

let dir: string;
let file: string;
let deps: TestDeps | undefined;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "practice-"));
	file = join(dir, "business.yaml");
	writeFileSync(
		file,
		[
			"business: { name: FICTIONAL Example }",
			"locale: { default_country: CA, timezone: America/Toronto }",
			"topics:",
			"  warranty: { answer: Every deck has a two year warranty. }",
			"  parking: { answer: Park on the street. }",
			"",
		].join("\n"),
	);
});
afterEach(async () => {
	rmSync(dir, { recursive: true, force: true });
	await deps?.close();
	deps = undefined;
});

async function run(...argv: string[]) {
	let out = "";
	let problem = "";
	const code = await runPracticeCli({
		argv: ["--business", file, "--out", join(dir, "out"), ...argv],
		env: {},
		stdout: (text) => {
			out += text;
		},
		stderr: (text) => {
			problem += text;
		},
	});
	return { code, out, problem };
}

test("what is configured is answered from the file, what is not is missing, and the page says so", async () => {
	const { code, out } = await run(
		"--json",
		"--only",
		"warranty",
		"--only",
		"parking",
		"--only",
		"delivery",
	);
	const result = JSON.parse(out) as {
		page: string;
		calls: number;
		wrong: number;
		missing: number;
		file: string;
		transcripts: {
			name: string;
			question: string;
			lines: { who: string; text: string }[];
		}[];
	};
	expect(result.page).toContain("Every deck has a two year warranty.");
	// D-164: each call's lines, in order, for the phone's practice screen.
	const warranty = result.transcripts.find((t) => t.name === "warranty");
	expect(warranty?.question).toBe("What warranty do you give?");
	const said = warranty?.lines.filter((l) => l.who !== "event") ?? [];
	const asked = said.findIndex((l) => l.who === "caller");
	expect(said[asked]).toEqual({
		who: "caller",
		text: "What warranty do you give?",
	});
	expect(
		said
			.slice(asked)
			.some(
				(l) =>
					l.who === "receptionist" &&
					l.text.includes("Every deck has a two year warranty."),
			),
	).toBe(true);
	expect(result.transcripts.map((t) => t.name).sort()).toEqual([
		"delivery",
		"parking",
		"warranty",
	]);
	expect(result.page).toContain("**What about parking?**");
	expect(result.page).toMatch(/\*\*Do you deliver\?\*\* .*don't have/);
	expect(result.page).toContain("- Do you deliver? (topics.delivery)");
	expect(result.page).toContain("What name should the receptionist say?");
	expect(result.page).toContain("not how a model talks");
	expect(result).toMatchObject({ calls: 3, wrong: 0 });
	expect(code).toBe(0);
	expect(readFileSync(result.file, "utf8")).toBe(result.page);
}, 240_000);

test("a real run needs its cap and its settings, and is BLOCKED without them; nothing is sent", async () => {
	expect((await run("--real")).code).toBe(2);
	expect((await run("--max-usd", "2")).code).toBe(2);
	expect((await run("--real", "--max-usd", "0")).code).toBe(2);
	const blocked = await run("--real", "--max-usd", "2");
	expect(blocked.code).toBe(3);
	expect(blocked.problem).toContain("BLOCKED");
	expect((await run("--only", "nothing-such")).code).toBe(2);
	expect(practiceCalls({}).length).toBeGreaterThan(5);
});

test("the child has no database, no token, and the model's settings only for a real run", () => {
	const env = {
		PATH: "/bin",
		HOME: "/h",
		DATABASE_URL: "d",
		OWNER_DATABASE_URL: "d",
		OWNER_API_TOKEN: "t",
		BRAIN_API_TOKEN: "t",
		ANTHROPIC_API_KEY: "k",
		LLM_MODEL: "m",
	};
	expect(Object.keys(practiceEnvironment(env, false)).sort()).toEqual([
		"HOME",
		"PATH",
		"TMPDIR",
	]);
	expect(Object.keys(practiceEnvironment(env, true)).sort()).toEqual([
		"ANTHROPIC_API_KEY",
		"HOME",
		"LLM_MODEL",
		"PATH",
		"TMPDIR",
	]);
});

test("the owner's tool: scripted is free, a real model asks first, and the page comes back fenced", async () => {
	deps = await createTestDeps();
	const stub = join(dir, "stub.mjs");
	writeFileSync(
		stub,
		'console.log(JSON.stringify({ page: process.argv.slice(2).join(" "), calls: 1, wrong: 0, missing: 2, file: "f" }));',
	);
	const practice = new ChildPractice({
		repo: process.cwd(),
		business_file: file,
		env: {},
		command: [process.execPath, stub],
	});
	const bench = await toolBench(deps, { practice });
	const free = { only: ["hours"], real_model: false, max_usd: 0 };
	expect(bench.gate("run_practice_calls", free)).toBe("run");
	const done = await bench.run("run_practice_calls", free);
	expect(done).toMatchObject({ status: "ok", data: { calls: 1, missing: 2 } });
	expect(done.untrusted?.[0]?.text).toContain("--only hours");
	expect(done.untrusted?.[0]?.text).not.toContain("--real");
	const paid = { only: [], real_model: true, max_usd: 2 };
	expect(bench.gate("run_practice_calls", paid)).toBe("approve");
	expect(await bench.run("run_practice_calls", paid)).toMatchObject({
		status: "refused",
		code: "real_model_off",
	});
	expect(bench.gate("run_practice_calls", { ...paid, max_usd: 0 })).toBe(
		"real_model_and_max_usd",
	);
	const broken = new ChildPractice({
		repo: process.cwd(),
		business_file: file,
		env: {},
		command: [process.execPath, "-e", "process.exit(1)"],
	});
	expect(await broken.run(free, new AbortController().signal)).toMatchObject({
		ok: false,
		code: "failed",
	});
});
