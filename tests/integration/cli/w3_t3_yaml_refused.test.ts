// Wave 3 tasks 3a/3b security review, finding T3-8 (Low). T2A-16 was fixed by silencing the YAML
// library's warnings, so a file that draws one loaded silently and CHANGED: `name: !X Example
// Builders` loaded as "Example Builders" (the tag word dropped), an unknown `%FOO` directive was
// accepted, a list used as a key was stringified. Now such a file is REFUSED as `not_yaml`, with
// the loader's one fixed line (it names the kind of problem and the line, never the file's text),
// and nothing else reaches stderr. A value that merely starts with `!` inside quotes still loads.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import {
	ConfigError,
	loadBusinessConfig,
} from "../../../src/config/business.js";
import { describeConfigError } from "../../../src/config/config_error.js";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const TSX_IMPORT = import.meta.resolve("tsx");
/** A hang guard only: a child that does not exit is killed; the kill shows up as `signal`. */
const HANG_GUARD_MS = 100_000;
/** Built at run time: the word that must reach no message, line or stream. */
const WORD = ["SENT", "T38", "WORD"].join("");

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

function fileWith(yaml: string): string {
	const dir = mkdtempSync(join(tmpdir(), "nick-w3-t3-yaml-"));
	dirs.push(dir);
	const file = join(dir, "business.yaml");
	writeFileSync(file, yaml);
	return file;
}

function refusal(yaml: string): ConfigError {
	try {
		loadBusinessConfig(fileWith(yaml));
	} catch (error) {
		if (error instanceof ConfigError) return error;
		throw error;
	}
	throw new Error("the file loaded");
}

const REFUSED = [
	{
		shape: "an unresolved tag on a value",
		yaml: `business:\n  name: !${WORD} Example Builders\n`,
		line: 2,
	},
	{
		shape: "an unresolved tag on a topic answer",
		yaml: `topics:\n  holidays:\n    answer: !${WORD} Closed on holidays\n`,
		line: 3,
	},
	{
		shape: "an unknown directive",
		yaml: `%${WORD} bar\n---\nbusiness:\n  name: Example Builders\n`,
		line: 1,
	},
	{
		shape: "a YAML version the parser does not know",
		yaml: "%YAML 1.3\n---\nbusiness:\n  name: Example Builders\n",
		line: 1,
	},
	{
		shape: "a list used as a key at the root",
		yaml: `? [jane, ${WORD}]\n: x\n`,
		line: 1,
	},
	{
		shape: "a list used as a key under topics",
		yaml: `topics:\n  ? [jane, ${WORD}]\n  : { answer: yes }\n`,
		line: 2,
	},
] as const;

describe("T3-8: a file that draws a parser warning is refused", () => {
	// Kills: the warnings silenced and the guessed value loaded (the review's reproduction).
	test.each(REFUSED)(
		"$shape: ConfigError not_yaml at its line, and the line names no text of the file",
		({ yaml, line }) => {
			const error = refusal(yaml);
			expect(error.code).toBe("not_yaml");
			expect(error.line).toBe(line);
			const printed = describeConfigError(error);
			expect(printed).toBe(
				`the business configuration file business.yaml is not valid YAML (line ${line}), so the command did not start. Correct its syntax.`,
			);
			expect(`${printed} ${error.message}`).not.toContain(WORD);
			expect(error.message).not.toContain("Example Builders");
		},
	);

	// Kills: a fix that refuses every value starting with "!" (a quoted one is plain text).
	test("a quoted value starting with ! still loads as written", () => {
		const config = loadBusinessConfig(
			fileWith('business:\n  name: "!Example Builders"\n'),
		);
		expect(config.business.name).toBe("!Example Builders");
	});
});

/** The child: the real loader on the file named by BUSINESS_FILE, under the real runCli. */
const CHILD = `
const root = ${JSON.stringify(pathToFileURL(ROOT).href)};
const { runCli } = await import(new URL("src/cli/run_cli.ts", root).href);
const { loadBusinessConfig } = await import(new URL("src/config/business.ts", root).href);
await runCli("probe", async () => {
	const config = loadBusinessConfig(process.env.BUSINESS_FILE);
	process.stdout.write("loaded " + JSON.stringify(config.business.name) + "\\n");
});
`;

function runLoader(file: string): Promise<{
	code: number | null;
	signal: NodeJS.Signals | null;
	stdout: string;
	stderr: string;
}> {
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

describe("T3-8 in a real process: the one line and nothing else", () => {
	// Kills: a refusal that still lets the library's warning reach stderr, or a file that loads.
	test("a valid-looking file with a tagged name: exit 1, stdout empty, exactly the one line on stderr", async () => {
		const run = await runLoader(
			fileWith(`business:\n  name: !${WORD} Example Builders\n`),
		);
		expect(run.signal).toBeNull();
		expect(run.code).toBe(1);
		expect(run.stdout).toBe("");
		expect(run.stderr).toBe(
			"probe: the business configuration file business.yaml is not valid YAML (line 2), so the command did not start. Correct its syntax.\n",
		);
	});
});
