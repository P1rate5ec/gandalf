// Review DR2-1: the command was first called `doctor`, and `pnpm doctor` is pnpm's own command:
// pnpm ran its own check and never the script, so the documented invocation did nothing. A
// script whose name pnpm owns can only be reached as `pnpm run <name>`. This pins that the
// script's name is none of pnpm's own command names (the fixed list below, from `pnpm help`
// of versions 9 and 10 with their aliases), and that the usage text names the invocation that
// really runs it.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { SCRIPT_NAME, USAGE } from "../../../src/cli/preflight.js";

const PNPM_OWN_COMMANDS = [
	"add",
	"approve-builds",
	"audit",
	"bin",
	"c",
	"cache",
	"cat-file",
	"cat-index",
	"ci",
	"config",
	"create",
	"dedupe",
	"deploy",
	"dlx",
	"doctor",
	"env",
	"exec",
	"fetch",
	"find-hash",
	"help",
	"i",
	"ignored-builds",
	"import",
	"init",
	"install",
	"install-test",
	"it",
	"la",
	"licenses",
	"link",
	"list",
	"ll",
	"ln",
	"ls",
	"outdated",
	"pack",
	"patch",
	"patch-commit",
	"patch-remove",
	"prune",
	"publish",
	"rb",
	"rebuild",
	"recursive",
	"remove",
	"restart",
	"rm",
	"root",
	"run",
	"run-script",
	"self-update",
	"server",
	"setup",
	"start",
	"stop",
	"store",
	"t",
	"test",
	"tst",
	"un",
	"uninstall",
	"unlink",
	"up",
	"update",
	"upgrade",
	"why",
];

const scripts: Record<string, string> = JSON.parse(
	readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
).scripts;

describe("the pre-call check's script name", () => {
	test("the script exists under the name the command prints", () => {
		expect(scripts[SCRIPT_NAME]).toBe("tsx src/cli/preflight.ts");
	});
	test("it is not one of pnpm's own commands", () => {
		expect(PNPM_OWN_COMMANDS).toContain("doctor");
		expect(PNPM_OWN_COMMANDS).not.toContain(SCRIPT_NAME);
	});
	test("no script of this repository pointing at the command has a name pnpm owns", () => {
		const names = Object.entries(scripts)
			.filter(([, command]) => command.includes("src/cli/preflight.ts"))
			.map(([name]) => name);
		expect(names).toEqual([SCRIPT_NAME]);
	});
	test("the usage text names the real invocation", () => {
		expect(USAGE).toBe(
			"usage: pnpm preflight [--for live] [--expect-brain stopped|running] [--json]\n",
		);
		expect(USAGE).toContain(`pnpm ${SCRIPT_NAME} `);
	});
});
