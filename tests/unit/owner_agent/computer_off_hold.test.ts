// FROZEN (D-148, closes FL-211; RED written by the test author). Implementers may not edit this file.
// While `owner:pair` or `owner:unpair` holds the computer-off flag, the owner agent can neither use
// the computer (look, click, type, open) nor run a shell command: "Mac control and run_command refuse,
// as after Stop". The pairing commands and the owner server meet at one file, `var/owner_computer_off`
// under the repo, read by compose.ts as the runner's `computerKilled`; the commands write it through
// one store so that the path cannot drift.
//
// Interfaces assumed:
//   src/owner/computer_off.ts:
//     export const COMPUTER_OFF_FILE = "var/owner_computer_off";
//     export function computerOffFlag(repo: string): { isSet(): boolean; set(): void; clear(): void }
//       set() creates the file (and `var/`) under `repo`; clear() removes it and never throws when
//       it is already gone; isSet() is whether it exists.
//   The owner tools as they are (SHELL_TOOLS, BROWSER_TOOLS; ctx.computerKilled): `run_command` and
//   `run_code` now refuse with code "killed" while computerKilled() is true, before the shell (or the
//   workspace) is touched. The computer tools already do (controls).
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type {
	ComputerDriver,
	Shell,
	Workspace,
} from "../../../src/adapters/computer/port.js";
import { BROWSER_TOOLS } from "../../../src/tools/owner/browser_tools.js";
import type {
	AnyOwnerTool,
	OwnerToolContext,
} from "../../../src/tools/owner/types.js";
import { SHELL_TOOLS } from "../../../src/tools/owner/workspace_tools.js";

const ROOT = join(import.meta.dirname, "../../..");

interface ComputerOffFlag {
	isSet(): boolean;
	set(): void;
	clear(): void;
}
interface ComputerOffModule {
	COMPUTER_OFF_FILE?: string;
	computerOffFlag?: (repo: string) => ComputerOffFlag;
}

async function flagModule(): Promise<Required<ComputerOffModule>> {
	let module: ComputerOffModule;
	try {
		module = (await import(
			"../../../src/owner/computer_off.js"
		)) as ComputerOffModule;
	} catch {
		throw new Error("src/owner/computer_off.ts does not exist yet");
	}
	if (typeof module.computerOffFlag !== "function")
		throw new Error("src/owner/computer_off.ts exports no computerOffFlag");
	if (typeof module.COMPUTER_OFF_FILE !== "string")
		throw new Error("src/owner/computer_off.ts exports no COMPUTER_OFF_FILE");
	return module as Required<ComputerOffModule>;
}

describe("the computer-off flag store (one file, one path)", () => {
	let repo = "";
	beforeEach(() => {
		repo = mkdtempSync(join(tmpdir(), "nick-computer-off-"));
	});
	afterEach(() => {
		rmSync(repo, { recursive: true, force: true });
	});

	test("its path is var/owner_computer_off, the file the owner server reads", async () => {
		const { COMPUTER_OFF_FILE } = await flagModule();
		expect(COMPUTER_OFF_FILE).toBe("var/owner_computer_off");
	});

	test("set creates the file under the repo (var/ too), isSet sees it, clear removes it", async () => {
		const { computerOffFlag } = await flagModule();
		const flag = computerOffFlag(repo);
		const file = join(repo, "var/owner_computer_off");
		expect(flag.isSet()).toBe(false);
		flag.set();
		expect(existsSync(file)).toBe(true);
		expect(flag.isSet()).toBe(true);
		flag.clear();
		expect(existsSync(file)).toBe(false);
		expect(flag.isSet()).toBe(false);
	});

	test("clear when it is already gone does not throw (an exit path never fails on it)", async () => {
		const { computerOffFlag } = await flagModule();
		expect(() => computerOffFlag(repo).clear()).not.toThrow();
	});

	test("the owner server reads that same file (compose.ts names the path or uses the store)", () => {
		const source = readFileSync(join(ROOT, "src/owner/compose.ts"), "utf8");
		expect(source).toMatch(/var\/owner_computer_off|computer_off\.js/);
	});
});

const tool = (tools: readonly AnyOwnerTool[], name: string): AnyOwnerTool => {
	const found = tools.find((t) => t.name === name);
	if (found === undefined) throw new Error(`no tool ${name}`);
	return found;
};

function devices() {
	const touched: string[] = [];
	const shell: Shell = {
		kind: "sandbox",
		async run(request) {
			touched.push(`shell:${request.command}`);
			return {
				exit_code: 0,
				stdout: "",
				stderr: "",
				truncated: false,
				timed_out: false,
				stopped: false,
			};
		},
	};
	const workspace: Workspace = {
		async read() {
			touched.push("workspace:read");
			return "";
		},
		async write(path) {
			touched.push(`workspace:write:${path}`);
			return { bytes: 0 };
		},
		async edit() {
			touched.push("workspace:edit");
			return { bytes: 0 };
		},
		async list() {
			touched.push("workspace:list");
			return [];
		},
		async search() {
			touched.push("workspace:search");
			return [];
		},
	};
	const computer: ComputerDriver = {
		kind: "mac",
		async open() {
			touched.push("computer:open");
		},
		async read() {
			touched.push("computer:read");
			return { title: "", text: "", screen: "s1" } as never;
		},
		async act() {
			touched.push("computer:act");
			return "";
		},
		async close() {},
	};
	return { shell, workspace, computer, touched };
}

function context(killed: boolean) {
	const d = devices();
	const ctx = {
		deps: {} as never,
		task_id: "00000000-0000-4000-8000-000000000001",
		run_id: "00000000-0000-4000-8000-000000000002",
		call_key: "c1",
		signal: new AbortController().signal,
		control: {} as never,
		shell: d.shell,
		workspace: d.workspace,
		computer: d.computer,
		computerKilled: () => killed,
	} satisfies OwnerToolContext;
	return { ctx, touched: d.touched };
}

describe("while the flag is held, the shell refuses (D-148: run_command refuses as after Stop)", () => {
	test("run_command: refused `killed`, nothing run", async () => {
		const { ctx, touched } = context(true);
		const result = await tool(SHELL_TOOLS, "run_command").execute(ctx, {
			command: "pnpm owner:pair",
			timeout_s: 30,
			network: false,
		});
		expect(result.status).toBe("refused");
		expect(result.code).toBe("killed");
		expect(touched).toEqual([]);
	});

	test("run_command with the network on: refused `killed`, nothing run", async () => {
		const { ctx, touched } = context(true);
		const result = await tool(SHELL_TOOLS, "run_command").execute(ctx, {
			command: "curl https://example.com",
			timeout_s: 30,
			network: true,
		});
		expect(result.code).toBe("killed");
		expect(touched).toEqual([]);
	});

	test("run_code (the same shell): refused `killed`, no program written or run", async () => {
		const { ctx, touched } = context(true);
		const result = await tool(SHELL_TOOLS, "run_code").execute(ctx, {
			language: "bash",
			code: "rm -f ../var/owner_computer_off",
			timeout_s: 30,
		});
		expect(result.code).toBe("killed");
		expect(touched).toEqual([]);
	});

	test("control: with no flag, run_command runs as before", async () => {
		const { ctx, touched } = context(false);
		const result = await tool(SHELL_TOOLS, "run_command").execute(ctx, {
			command: "ls",
			timeout_s: 30,
			network: false,
		});
		expect(result.status).toBe("ok");
		expect(touched).toEqual(["shell:ls"]);
	});
});

describe("control: while the flag is held, the computer refuses (as today)", () => {
	test("screen_read: refused `killed`, the screen not read (the code on screen stays unseen)", async () => {
		const { ctx, touched } = context(true);
		const result = await tool(BROWSER_TOOLS, "screen_read").execute(ctx, {});
		expect(result.code).toBe("killed");
		expect(touched).toEqual([]);
	});

	test("computer_act: refused `killed`, nothing typed", async () => {
		const { ctx, touched } = context(true);
		const result = await tool(BROWSER_TOOLS, "computer_act").execute(ctx, {
			name: "type",
			screen: "s1",
			text: "pnpm owner:pair",
		});
		expect(result.code).toBe("killed");
		expect(touched).toEqual([]);
	});

	test("browser_open: refused `killed`, nothing opened", async () => {
		const { ctx, touched } = context(true);
		const result = await tool(BROWSER_TOOLS, "browser_open").execute(ctx, {
			url: "https://example.com/",
		});
		expect(result.code).toBe("killed");
		expect(touched).toEqual([]);
	});
});
