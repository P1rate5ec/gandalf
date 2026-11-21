// The plan of `pnpm voice:loop`, checked before anything is sent: the brain's shared per-day and
// per-number limits as well as the withheld one (VLR-22); caller ids that never leave the block
// reserved for fiction (VLR-23); and the two outputs the review found unpinned (VLR-25): the
// NOTE printed when --allow-over-limit starts a plan over a limit, and each call's caller_id in
// the --out file.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { runCli } from "./cli_run.js";
import { type Hostile, hostile } from "./hostile_server.js";

let server: Hostile | undefined;
let dir: string | undefined;
afterEach(async () => {
	await server?.close();
	server = undefined;
	if (dir !== undefined) await rm(dir, { recursive: true, force: true });
	dir = undefined;
});

// Nothing listens at this address: a run that got past the plan would be BLOCKED (3).
const NOWHERE = ["--base-url", "http://127.0.0.1:1", "--brain-model", "live"];
const NUMBERED_ONLY = ["--script", "silence", "--script", "dtmf_answer"];

describe("the brain's shared limits for calls with a number (VLR-22)", () => {
	test("more calls with a number than --calls-per-day-limit (default 500) is refused, with the counts, before anything is sent", async () => {
		const { code, err, out } = await runCli([
			...NOWHERE,
			...NUMBERED_ONLY,
			"--repeat",
			"300",
		]);
		expect(code).toBe(2);
		expect(out).toBe("");
		expect(err).toContain(
			"voice:loop: the plan makes 600 call(s) with a caller id: over --calls-per-day-limit 500 (the brain's max_calls_per_day). Nothing was run. Lower --repeat, or pass --allow-over-limit knowingly\n",
		);
		expect(err).toContain("usage:");
	});

	test("exactly the limit is allowed; the limit is an option; --allow-over-limit overrides the refusal", async () => {
		expect(
			(await runCli([...NOWHERE, ...NUMBERED_ONLY, "--repeat", "250"])).code,
		).toBe(3);
		const over = [...NOWHERE, ...NUMBERED_ONLY, "--repeat", "300"];
		expect((await runCli([...over, "--calls-per-day-limit", "600"])).code).toBe(
			3,
		);
		expect((await runCli([...over, "--calls-per-day-limit", "599"])).code).toBe(
			2,
		);
		expect((await runCli([...over, "--allow-over-limit"])).code).toBe(3);
	});

	test.each([
		[["--calls-per-day-limit", "0"]],
		[["--calls-per-day-limit", "1.5"]],
		[["--calls-per-number-limit", "0"]],
		[["--calls-per-number-limit", "x"]],
	])("%j is a usage error, whatever the plan", async (extra) => {
		// A plan with no call carrying a number: no limit of a number could refuse it.
		const { code, err } = await runCli([
			...NOWHERE,
			"--script",
			"plain_enquiry",
			...extra,
		]);
		expect(code).toBe(2);
		expect(err).toContain(`voice:loop: ${extra[0]} has an invalid value\n`);
		expect(err).toContain("usage:");
	});
});

describe("what the plan prints, and the NOTE of a plan started over a limit (VLR-22, VLR-25)", () => {
	test("the plan names all three limits it was checked against, and what the scripts must reach", async () => {
		server = await hostile(() => undefined);
		const { out } = await runCli([
			"--base-url",
			server.base,
			"--brain-model",
			"scripted",
			"--script",
			"plain_enquiry",
			"--calls-per-day-limit",
			"7",
			"--calls-per-number-limit",
			"3",
		]);
		expect(out).toMatch(
			/^voice:loop: plan: 1 call\(s\) in 1 pass\(es\): 1 with no caller id, 0 each with a fictional caller id of its own; --withheld-limit 50, --calls-per-day-limit 7, --calls-per-number-limit 3 \(each must match the brain's configuration\)\nvoice:loop: plan: to reach their point the scripts must send at least 2 caller turn\(s\), check 0 read-back\(s\), make 0 barge-in\(s\) and 0 mid-turn hang-up\(s\)\n/,
		);
		expect(out).not.toContain("NOTE the plan");
	});

	test.each([
		[
			"--withheld-limit",
			["--script", "plain_enquiry", "--repeat", "2", "--withheld-limit", "1"],
		],
		[
			"--calls-per-day-limit",
			["--script", "silence", "--repeat", "2", "--calls-per-day-limit", "1"],
		],
	])(
		"over %s with --allow-over-limit: the run starts, and the NOTE under the plan names the limit",
		async (limit, extra) => {
			server = await hostile(() => undefined);
			const { out } = await runCli([
				"--base-url",
				server.base,
				"--brain-model",
				"scripted",
				"--allow-over-limit",
				...extra,
			]);
			expect(out).toContain(
				`\nvoice:loop: NOTE the plan is over ${limit}: a call past the brain's limit is answered on its call-limit path, is not played, and is reported as brain_call_limit_reached\n`,
			);
		},
	);
});

describe("caller ids stay in the fictional block (VLR-23)", () => {
	test.each([
		["+12025550200"],
		["+12025550099"],
		["+14165550100"],
		["+12045550100"],
		["+99999999"],
	])(
		"a --caller-id-base outside it (%s) is a usage error, never echoed",
		async (base) => {
			const { code, err, out } = await runCli([
				...NOWHERE,
				"--caller-id-base",
				base,
			]);
			expect(code).toBe(2);
			expect(out).toBe("");
			expect(err).toContain(
				"voice:loop: --caller-id-base must be one of the fictional caller ids (+1, one of the harness's area codes, 555, 0100 to 0199)\n",
			);
			expect(err).not.toContain(base);
		},
	);

	test("a base too near the end of the pool for the plan is refused: the pool is exhausted", async () => {
		const argv = [...NOWHERE, "--script", "silence", "--caller-id-base"];
		expect((await runCli([...argv, "+12285550199"])).code).toBe(3);
		const { code, err } = await runCli([
			...argv,
			"+12285550199",
			"--repeat",
			"2",
		]);
		expect(code).toBe(2);
		expect(err).toContain(
			"voice:loop: the plan's 2 call(s) with a caller id, counting up from --caller-id-base, run past the end of the fictional pool (2000 numbers)\n",
		);
	});
});

describe("the --out file says per call whether it carried a caller id (VLR-25)", () => {
	test("the withheld script is `withheld`, every other `numbered`, in play order", async () => {
		server = await hostile(() => undefined);
		dir = await mkdtemp(join(tmpdir(), "nick-voice-loop-"));
		const out = join(dir, "report.json");
		await runCli([
			"--base-url",
			server.base,
			"--brain-model",
			"scripted",
			"--script",
			"silence",
			"--script",
			"plain_enquiry",
			"--repeat",
			"2",
			"--out",
			out,
		]);
		const file = JSON.parse(await readFile(out, "utf8"));
		expect(
			file.run.scripts.map((s: { name: string; caller_id: string }) => [
				s.name,
				s.caller_id,
			]),
		).toEqual([
			["silence", "numbered"],
			["plain_enquiry", "withheld"],
			["silence", "numbered"],
			["plain_enquiry", "withheld"],
		]);
		expect(file.run.limits).toEqual({
			withheld: 50,
			calls_per_day: 500,
			calls_per_number: 20,
		});
	});
});
