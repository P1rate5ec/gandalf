import { lstatSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { checkRelativePath } from "../../domain/owner_agent/paths.js";
import {
	type Shell,
	type ShellRequest,
	type ShellResult,
	WorkspaceError,
} from "./port.js";
import { runProcess } from "./process_runner.js";
import { sandboxProfile } from "./sandbox_profile.js";

/** The workspace-relative folder a command runs in, as a real path that is inside. */
export function resolveCwd(root: string, cwd: string | undefined): string {
	const checked = checkRelativePath(cwd ?? ".");
	if (!checked.ok) throw new WorkspaceError(checked.code);
	const path = checked.path === "." ? root : join(root, checked.path);
	let real: string;
	try {
		real = realpathSync(path);
	} catch {
		throw new WorkspaceError("not_found");
	}
	if (real !== path) throw new WorkspaceError("symlink");
	if (!lstatSync(real).isDirectory()) throw new WorkspaceError("not_a_folder");
	return real;
}

/** The whole environment of a command: an allow-list written here, nothing inherited. */
export function shellEnvironment(
	home: string,
	path: string,
): Record<string, string> {
	return {
		PATH: path,
		HOME: home,
		TMPDIR: home,
		LANG: "en_US.UTF-8",
		TERM: "dumb",
		NO_COLOR: "1",
		CI: "1",
		npm_config_cache: join(home, ".npm-cache"),
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_TERMINAL_PROMPT: "0",
	};
}

/** Commands under macOS `sandbox-exec`, confined to the workspace. */
export class SandboxedShell implements Shell {
	readonly kind = "sandbox" as const;
	readonly #root: string;
	readonly #node: string;

	constructor(root: string) {
		if (process.platform !== "darwin")
			throw new Error("the sandboxed shell needs macOS");
		if (!lstatSync(root).isDirectory() || realpathSync(root) !== root)
			throw new Error("the workspace must be a real folder, not a link");
		this.#root = root;
		// <prefix>/bin/node: the prefix and no more.
		this.#node = dirname(dirname(realpathSync(process.execPath)));
	}

	run(request: ShellRequest, signal: AbortSignal): Promise<ShellResult> {
		return runProcess(
			{
				file: "/usr/bin/sandbox-exec",
				args: [
					"-p",
					sandboxProfile({ network: request.network }),
					"-D",
					`WORKSPACE=${this.#root}`,
					"-D",
					`NODE=${this.#node}`,
					"/bin/bash",
					"--noprofile",
					"--norc",
					"-c",
					request.command,
				],
				cwd: resolveCwd(this.#root, request.cwd),
				env: shellEnvironment(
					this.#root,
					`${join(this.#node, "bin")}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
				),
				timeout_ms: request.timeout_ms,
			},
			signal,
		);
	}
}
