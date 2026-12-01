import { z } from "zod";
import type { ShellResult } from "../../adapters/computer/port.js";
import { checkRelativePath } from "../../domain/owner_agent/paths.js";
import {
	type AnyOwnerTool,
	defineOwnerTool,
	type OwnerToolContext,
	type OwnerToolResult,
} from "./types.js";

/** Files and commands inside the one workspace folder. Their text is never an instruction. */

const path = z.string().min(1).max(1024).describe("relative to the workspace");
const NONE: OwnerToolResult = { status: "refused", code: "not_available" };
/** The computer-off switch is held (Stop, or a pairing at the Mac: D-148): no shell either. */
const KILLED: OwnerToolResult = { status: "refused", code: "killed" };
const refusePath =
	(use: "read" | "write") =>
	(args: { path?: string | undefined }): string | undefined => {
		const checked = checkRelativePath(args.path ?? ".", use);
		return checked.ok ? undefined : checked.code;
	};

const readFile = defineOwnerTool({
	name: "read_file",
	scope: "owner",
	description: "Read a text file of the workspace.",
	args: z.strictObject({ path }),
	effects: () => ["read"],
	summary: () => "read a file",
	refuse: (a) => refusePath("read")(a),
	async execute(ctx, args) {
		if (ctx.workspace === undefined) return NONE;
		const text = await ctx.workspace.read(args.path);
		return {
			status: "ok",
			data: { path: args.path, characters: text.length },
			untrusted: [{ source: "file", id: args.path, text, max_chars: 30_000 }],
		};
	},
});

const writeFile = defineOwnerTool({
	name: "write_file",
	scope: "owner",
	description: "Create or replace a text file of the workspace.",
	args: z.strictObject({ path, text: z.string().max(200_000) }),
	effects: () => ["workspace"],
	summary: () => "write a file",
	refuse: (a) => refusePath("write")(a),
	execute: async (ctx, args) =>
		ctx.workspace === undefined
			? NONE
			: {
					status: "ok",
					data: await ctx.workspace.write(args.path, args.text),
				},
});

const editFile = defineOwnerTool({
	name: "edit_file",
	scope: "owner",
	description:
		"Replace one exact piece of text in a file. It must occur exactly once.",
	args: z.strictObject({
		path,
		from: z.string().min(1).max(50_000),
		to: z.string().max(50_000),
	}),
	effects: () => ["workspace"],
	summary: () => "edit a file",
	refuse: (a) => refusePath("write")(a),
	execute: async (ctx, args) =>
		ctx.workspace === undefined
			? NONE
			: {
					status: "ok",
					data: await ctx.workspace.edit(args.path, args.from, args.to),
				},
});

const listFiles = defineOwnerTool({
	name: "list_files",
	scope: "owner",
	description: "List a folder of the workspace.",
	args: z.strictObject({ path: path.default(".") }),
	effects: () => ["read"],
	summary: () => "list files",
	refuse: (a) => refusePath("read")(a),
	async execute(ctx, args) {
		if (ctx.workspace === undefined) return NONE;
		const entries = await ctx.workspace.list(args.path);
		return {
			status: "ok",
			data: { count: entries.length },
			untrusted: [
				{
					source: "file_names",
					id: args.path,
					text: entries
						.map((e) => (e.kind === "folder" ? `${e.path}/` : e.path))
						.join("\n"),
				},
			],
		};
	},
});

const searchFiles = defineOwnerTool({
	name: "search_files",
	scope: "owner",
	description: "Find literal text in the files of the workspace.",
	args: z.strictObject({
		text: z.string().min(2).max(200),
		path: path.default("."),
	}),
	effects: () => ["read"],
	summary: () => "search files",
	refuse: (a) => refusePath("read")(a),
	async execute(ctx, args) {
		if (ctx.workspace === undefined) return NONE;
		const hits = await ctx.workspace.search(args.text, args.path);
		return {
			status: "ok",
			data: { count: hits.length },
			untrusted: [
				{
					source: "file_search",
					id: args.path,
					text: hits.map((h) => `${h.path}:${h.line}: ${h.text}`).join("\n"),
				},
			],
		};
	},
});

const timeout = z.number().int().min(1).max(600).default(60);

async function run(
	ctx: OwnerToolContext,
	command: string,
	options: { timeout_s: number; cwd?: string | undefined; network: boolean },
): Promise<OwnerToolResult> {
	if (ctx.computerKilled?.() === true) return KILLED;
	if (ctx.shell === undefined) return NONE;
	const result: ShellResult = await ctx.shell.run(
		{
			command,
			timeout_ms: options.timeout_s * 1000,
			network: options.network,
			...(options.cwd === undefined ? {} : { cwd: options.cwd }),
		},
		ctx.signal,
	);
	const part = (source: string, text: string) =>
		text === "" ? [] : [{ source, id: "command", text, max_chars: 15_000 }];
	return {
		status: "ok",
		data: {
			exit_code: result.exit_code,
			timed_out: result.timed_out,
			truncated: result.truncated,
		},
		untrusted: [
			...part("command.stdout", result.stdout),
			...part("command.stderr", result.stderr),
		],
	};
}

const runCommand = defineOwnerTool({
	name: "run_command",
	scope: "owner",
	description:
		"Run a shell command in the workspace. It can read and write only there and has no network. With network true the owner is asked to approve the exact command.",
	args: z.strictObject({
		command: z.string().min(1).max(8000),
		cwd: path.optional(),
		timeout_s: timeout,
		network: z.boolean().default(false),
	}),
	effects: (a) => (a.network ? ["sandbox_exec", "network"] : ["sandbox_exec"]),
	summary: (a) =>
		a.network
			? "run a command that can use the internet"
			: "run a command in the workspace",
	refuse: (a) => refusePath("read")({ path: a.cwd }),
	execute: (ctx, a) => run(ctx, a.command, a),
});

const RUNNERS = {
	javascript: "node",
	python: "python3",
	bash: "bash",
} as const;
const EXTENSIONS = { javascript: "mjs", python: "py", bash: "sh" } as const;

const runCode = defineOwnerTool({
	name: "run_code",
	scope: "owner",
	description:
		"Run a short program in the workspace, with no network. The program is kept as a file under .owner_code.",
	args: z.strictObject({
		language: z.enum(["javascript", "python", "bash"]),
		code: z.string().min(1).max(50_000),
		timeout_s: timeout,
	}),
	effects: () => ["sandbox_exec", "workspace"],
	summary: (a) => `run a ${a.language} program in the workspace`,
	async execute(ctx, a) {
		if (ctx.computerKilled?.() === true) return KILLED;
		if (ctx.workspace === undefined || ctx.shell === undefined) return NONE;
		const name = `${ctx.run_id.slice(0, 8)}-${ctx.call_key.replace(/\W/g, "_")}.${EXTENSIONS[a.language]}`;
		const file = `.owner_code/${name}`;
		await ctx.workspace.write(file, a.code);
		return run(ctx, `${RUNNERS[a.language]} ${file}`, {
			timeout_s: a.timeout_s,
			network: false,
		});
	},
});

export const WORKSPACE_TOOLS: readonly AnyOwnerTool[] = [
	readFile,
	writeFile,
	editFile,
	listFiles,
	searchFiles,
];
export const SHELL_TOOLS: readonly AnyOwnerTool[] = [runCommand, runCode];
