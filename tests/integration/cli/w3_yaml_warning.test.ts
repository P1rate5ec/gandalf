// Wave 3 task 3a, the task 2a final review's T2A-16 (Medium): the YAML library sent its document
// warnings to `process.emitWarning`, and Node printed them on stderr beside the one line: an
// unquoted value starting with `!` (read as a tag) was quoted with its whole source line, and a
// list used as a key was quoted as stringified. The file is the operator's, but the runbook's
// claim is "one line on stderr, and the line never holds a value from the file".
//
// Only a real process shows it: an in-process spy on `process.stderr.write` does not receive
// Node's own warning output. So each case is a real child process: Node with tsx, running the
// real loader under the commands' real `runCli` wrapper on a file of the test's own, with an
// explicit, minimal environment. The wait is a hang guard, never an assertion.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, test } from "vitest";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const TSX_IMPORT = import.meta.resolve("tsx");
/** A hang guard only: a child that does not exit is killed; the kill shows up as `signal`. */
const HANG_GUARD_MS = 100_000;

/** The child: the real loader on the file named by BUSINESS_FILE, under the real runCli. */
const CHILD = `
const root = ${JSON.stringify(pathToFileURL(ROOT).href)};
const { runCli } = await import(new URL("src/cli/run_cli.ts", root).href);
const { loadBusinessConfig } = await import(new URL("src/config/business.ts", root).href);
await runCli("probe", async () => {
	loadBusinessConfig(process.env.BUSINESS_FILE);
	process.stdout.write("loaded\\n");
});
`;

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

function runLoader(yaml: string): Promise<{
	code: number | null;
	signal: NodeJS.Signals | null;
	stdout: string;
	stderr: string;
}> {
	const dir = mkdtempSync(join(tmpdir(), "nick-w3-yaml-warning-"));
	dirs.push(dir);
	const file = join(dir, "business.yaml");
	writeFileSync(file, yaml);
	return new Promise((resolve, reject) => {
		const child = spawn(
			process.execPath,
			["--import", TSX_IMPORT, "--input-type=module", "-e", CHILD],
			{
				cwd: ROOT,
				env: {
					PATH: process.env.PATH ?? "",
					HOME: process.env.HOME ?? "",
					BUSINESS_FILE: file,
				},
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		let stdout = "";
		let stderr = "";
		const guard = setTimeout(() => child.kill("SIGKILL"), HANG_GUARD_MS);
		child.stdout.on("data", (chunk) => {
			stdout += String(chunk);
		});
		child.stderr.on("data", (chunk) => {
			stderr += String(chunk);
		});
		child.on("error", reject);
		child.on("exit", (code, signal) => {
			clearTimeout(guard);
			resolve({ code, signal, stdout, stderr });
		});
	});
}

const CASES = [
	{
		shape: "an unquoted value starting with ! (an unresolved tag)",
		sentinel: "SENTQ9TAGVALUE",
		yaml: "business:\n  name: !SENTQ9TAGVALUE SENTQ9TAGVALUE\nbogus_key: 1\n",
	},
	{
		shape: "a password-like value starting with !",
		sentinel: "Hunter2SENTQ9pass",
		yaml: "business:\n  name: !Hunter2SENTQ9pass\n",
	},
	{
		shape: "a list used as a key at the root",
		sentinel: "SENTQ9COLLROOT",
		yaml: "? [jane, SENTQ9COLLROOT]\n: x\n",
	},
	{
		shape: "a list used as a key under topics",
		sentinel: "SENTQ9COLLTOPIC",
		yaml: "topics:\n  ? [jane, SENTQ9COLLTOPIC]\n  : { answer: yes }\n",
	},
] as const;

describe("W3 T2A-16: a bad business file leaves one line on stderr and no value of the file", () => {
	test.each(CASES)(
		"$shape: exit 1, one stderr line, the sentinel nowhere",
		async ({ sentinel, yaml }) => {
			const run = await runLoader(yaml);
			expect(run.signal).toBeNull();
			expect(run.code).toBe(1);
			expect(run.stdout).toBe("");
			expect(run.stderr).not.toContain(sentinel);
			expect(run.stderr).not.toMatch(/warning/i);
			// Review T3-8: a file that draws a parser warning is now refused as not YAML (the line
			// of the first warning), no longer loaded and then refused for its guessed values.
			expect(run.stderr).toMatch(
				/^probe: the business configuration file business\.yaml is not valid YAML \(line \d+\), so the command did not start\. Correct its syntax\.\n$/,
			);
		},
	);

	// Both shapes in one file: still one line, neither sentinel.
	test("both shapes in one file: one line, neither sentinel", async () => {
		const run = await runLoader(
			"business:\n  name: !SENTQ9BOTHTAG\n? [jane, SENTQ9BOTHCOLL]\n: x\n",
		);
		expect(run.signal).toBeNull();
		expect(run.code).toBe(1);
		expect(run.stdout).toBe("");
		expect(run.stderr).not.toContain("SENTQ9BOTH");
		expect(run.stderr.split("\n").filter((line) => line !== "")).toHaveLength(
			1,
		);
	});

	// The control: a good file loads in the same child, so the cases above fail for their files.
	test("a good file loads with nothing on stderr", async () => {
		const run = await runLoader("business:\n  name: Example Builders\n");
		expect(run.code).toBe(0);
		expect(run.stdout).toBe("loaded\n");
		expect(run.stderr).toBe("");
	});
});
