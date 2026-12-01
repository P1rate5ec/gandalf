/**
 * The owner's computer-off switch: while this file exists under the repository the owner agent
 * neither uses the computer (look, click, type, open) nor runs a shell command. The owner server
 * reads it (compose.ts, as the runner's `computerKilled`); `owner:pair` and `owner:unpair` hold it
 * while they run (D-148). One store, so the path cannot drift between them.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

export const COMPUTER_OFF_FILE = "var/owner_computer_off";

export interface ComputerOffFlag {
	/** Whether the file exists. */
	isSet(): boolean;
	/** Creates the file (and `var/`); a file already there is left as it is. */
	set(): void;
	/** Removes the file; never throws when it is already gone. */
	clear(): void;
}

export function computerOffFlag(repo: string): ComputerOffFlag {
	const file = resolve(repo, COMPUTER_OFF_FILE);
	return {
		isSet: () => existsSync(file),
		set() {
			mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
			writeFileSync(file, "", { flag: "a", mode: 0o600 });
		},
		clear() {
			rmSync(file, { force: true });
		},
	};
}
