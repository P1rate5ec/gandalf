import { resolve } from "node:path";
import { loadEnv } from "../config/env.js";
import {
	type AdminLogin,
	hashNewLogin,
	readLoginFile,
	SCRYPT_COST,
	type ScryptParams,
	validateLoginValues,
	writeLoginFile,
} from "../http/admin/login_store.js";
import { isDirectRun } from "./open_database.js";
import { runCli } from "./run_cli.js";

export interface SetLoginDeps {
	readonly isTty: boolean;
	readonly loginPath: string;
	/** Visible prompt (user name, confirmation word). */
	readonly ask: (prompt: string) => Promise<string>;
	/** Prompt with no echo (passwords). */
	readonly askHidden: (prompt: string) => Promise<string>;
	readonly write: (text: string) => void;
	readonly cost?: ScryptParams;
}

const REFUSE_NO_TTY =
	"admin:set-login: this command must be run by a person in a terminal (stdin and stdout must both be a TTY). Nothing was changed.\n";

/**
 * Creates or replaces the inspection login. Pure over its injected prompts so tests
 * can drive it without a terminal. Never prints the password or the hash.
 * Returns the process exit code.
 */
export async function runSetLogin(deps: SetLoginDeps): Promise<number> {
	const { write } = deps;
	if (!deps.isTty) {
		write(REFUSE_NO_TTY);
		return 1;
	}
	if (loginFileExists(deps.loginPath)) {
		write(`A login file already exists at ${deps.loginPath}.\n`);
		const answer = await deps.ask('Type "replace" to overwrite it: ');
		if (answer !== "replace") {
			write("Not replaced. Nothing was changed.\n");
			return 1;
		}
	}
	const username = await deps.ask("User name: ");
	const password = await deps.askHidden("Password: ");
	const again = await deps.askHidden("Password again: ");
	if (password !== again) {
		write("The two passwords differ. Nothing was changed.\n");
		return 1;
	}
	const problem = validateLoginValues(username, password);
	if (problem !== undefined) {
		write(`${problem} Nothing was changed.\n`);
		return 1;
	}
	const record: AdminLogin = await hashNewLogin(
		username,
		password,
		deps.cost ?? SCRYPT_COST,
	);
	writeLoginFile(deps.loginPath, record);
	write(`Login saved to ${deps.loginPath} for user ${username}.\n`);
	return 0;
}

/** Anything other than "missing" (valid, invalid, unreadable, insecure) counts as existing. */
function loginFileExists(path: string): boolean {
	const result = readLoginFile(path);
	return result.ok || result.reason !== "missing";
}

const CTRL_C = "\u0003";
const BACKSPACES = new Set(["\u007f", "\b"]);

/** Raw-mode line reader. With echo off no character is ever written back. Ctrl-C restores the terminal and exits 130. */
function readLine(prompt: string, echo: boolean): Promise<string> {
	const { stdin, stdout } = process;
	return new Promise((resolvePromise) => {
		let chars: string[] = [];
		stdout.write(prompt);
		stdin.setRawMode(true);
		stdin.setEncoding("utf8");
		stdin.resume();
		const restore = (): void => {
			stdin.removeListener("data", onData);
			stdin.setRawMode(false);
			stdin.pause();
		};
		const onData = (chunk: string): void => {
			for (const ch of chunk) {
				if (ch === CTRL_C) {
					restore();
					stdout.write("\n");
					process.exit(130);
				}
				if (ch === "\r" || ch === "\n") {
					restore();
					stdout.write("\n");
					resolvePromise(chars.join(""));
					return;
				}
				if (BACKSPACES.has(ch)) {
					if (chars.length > 0) {
						chars = chars.slice(0, -1);
						if (echo) stdout.write("\b \b");
					}
					continue;
				}
				if (ch < " " || ch === "\u007f") continue;
				chars = [...chars, ch];
				if (echo) stdout.write(ch);
			}
		};
		stdin.on("data", onData);
	});
}

/** `pnpm admin:set-login`: Bobby runs this himself in a terminal. */
async function main(): Promise<void> {
	const env = loadEnv(process.env);
	const code = await runSetLogin({
		isTty: process.stdin.isTTY === true && process.stdout.isTTY === true,
		loginPath: resolve(env.ADMIN_LOGIN_FILE),
		ask: (prompt) => readLine(prompt, true),
		askHidden: (prompt) => readLine(prompt, false),
		write: (text) => void process.stdout.write(text),
	});
	process.exitCode = code;
}

if (isDirectRun(import.meta.url)) await runCli("admin:set-login", main);
