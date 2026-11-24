import type { ActScene } from "../../domain/computer_use/act_judge.js";
import type { ComputerAction } from "../../domain/computer_use/policy.js";

/**
 * The owner agent's hands. Ports only: which driver is behind each one is decided by a local
 * environment switch the owner sets (src/owner/compose.ts); a real one is off otherwise.
 */

export interface ShellRequest {
	readonly command: string;
	/** Workspace-relative folder to run in. */
	readonly cwd?: string;
	readonly timeout_ms: number;
	/** True only for a call the owner approved. */
	readonly network: boolean;
}

export interface ShellResult {
	readonly exit_code: number | null;
	readonly stdout: string;
	readonly stderr: string;
	readonly truncated: boolean;
	readonly timed_out: boolean;
	readonly stopped: boolean;
}

export type ShellKind = "sandbox" | "container";

export interface Shell {
	readonly kind: ShellKind;
	run(request: ShellRequest, signal: AbortSignal): Promise<ShellResult>;
}

export type WorkspaceErrorCode =
	| "bad_path"
	| "outside"
	| "secret_path"
	| "protected_path"
	| "not_found"
	| "not_a_file"
	| "not_a_folder"
	| "symlink"
	| "hard_link"
	| "too_large"
	| "binary"
	| "no_match"
	| "not_unique"
	| "changed";

export class WorkspaceError extends Error {
	readonly code: WorkspaceErrorCode;
	constructor(code: WorkspaceErrorCode) {
		super(`workspace: ${code}`);
		this.name = "WorkspaceError";
		this.code = code;
	}
}

export interface Workspace {
	read(path: string): Promise<string>;
	write(path: string, text: string): Promise<{ bytes: number }>;
	edit(path: string, from: string, to: string): Promise<{ bytes: number }>;
	list(path: string): Promise<{ path: string; kind: "file" | "folder" }[]>;
	search(
		text: string,
		path: string,
	): Promise<{ path: string; line: number; text: string }[]>;
}

/** A step the computer refused or could not do. `help` is plain words code wrote. */
export class ComputerError extends Error {
	constructor(
		readonly code: string,
		readonly help: string,
	) {
		super(`computer: ${code}`);
		this.name = "ComputerError";
	}
}

export interface ScreenView {
	/** Names exactly this screen; an act is approved for it and for no other. */
	readonly screen?: string;
	readonly title: string;
	readonly url: string | null;
	readonly text: string;
}

/** Asked by a driver right before it acts, with what is there now. A code refuses the act. */
export type ActGuard = (
	action: ComputerAction,
	scene: ActScene,
	url?: string,
) => string | undefined;

export interface ComputerDriver {
	readonly kind: "simulated" | "browser" | "mac";
	open(url: string, signal: AbortSignal, guard: ActGuard): Promise<void>;
	read(signal: AbortSignal): Promise<ScreenView>;
	act(
		action: ComputerAction,
		signal: AbortSignal,
		guard: ActGuard,
	): Promise<string>;
	close(): Promise<void>;
}
