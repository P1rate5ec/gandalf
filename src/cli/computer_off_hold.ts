/**
 * D-148: `owner:pair` and `owner:unpair` run only while the owner agent's Mac control is off.
 * Before any phone is paired a spoken yes approves terminal typing, so the agent could start a
 * pairing, read the code off the screen and pair its own key (FL-211). So they refuse while the
 * computer-off flag is absent or an owner task is live (a check that cannot answer refuses), hold
 * the flag while they work (putting it back if it went missing after the check, and removing it at
 * exit only because they set it), and title their terminal as an approval surface (OWN_NAME, which
 * `isOwnPage` and `touchesApprovalSurface` refuse to the agent).
 */
import { realpathSync } from "node:fs";
import { OWN_NAME } from "../domain/computer_use/mac_policy.js";
import {
	COMPUTER_OFF_FILE,
	type ComputerOffFlag,
	computerOffFlag,
} from "../owner/computer_off.js";

export interface ComputerOffHoldDeps {
	/** The terminal, and nothing else. */
	readonly write: (text: string) => void;
	/** The computer-off flag (`var/owner_computer_off`). */
	readonly computerOff: ComputerOffFlag;
	/** Whether any owner task is live; a rejection refuses (fail closed). */
	readonly tasksRunning: () => Promise<boolean>;
}

/** For the no-terminal path, which refuses before the flag is consulted: it never touches a file. */
export const NOT_CONSULTED: ComputerOffFlag = {
	isSet: () => false,
	set() {
		throw new Error(
			"the computer-off flag is not consulted without a terminal",
		);
	},
	clear() {},
};

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);

/** OSC 0: the terminal's window (and icon) title. */
export function approvalTitle(what: string): string {
	return `${ESC}]0;${OWN_NAME}: ${what}${BEL}`;
}

/**
 * Runs `work` while the flag is held, after the D-148 checks. Returns the exit code; a thrown
 * error in `work` (or in a write) rejects, after a flag this run set is removed.
 */
export async function whileComputerOff(
	command: string,
	what: { readonly title: string; readonly nothing: string },
	deps: ComputerOffHoldDeps,
	work: () => Promise<number>,
): Promise<number> {
	const refuse = (why: string): number => {
		deps.write(`${command}: ${why} ${what.nothing}\n`);
		return 1;
	};
	if (!deps.computerOff.isSet())
		return refuse(
			`the assistant's Mac control is on, so it could read this screen. Say "stop" to the assistant, turn its Mac control off (touch ${COMPUTER_OFF_FILE} in this folder), then run this again.`,
		);
	let running: boolean;
	try {
		running = await deps.tasksRunning();
	} catch {
		return refuse(
			`could not tell whether an owner task is running. Say "stop" to the assistant and run this again once the database answers.`,
		);
	}
	if (running)
		return refuse(
			`an owner task is running. Say "stop" to the assistant (or let the task finish), then run this again.`,
		);
	// Read again when taking the hold: a flag removed after the check is put back, and only a
	// flag this run set is removed at exit.
	const setHere = !deps.computerOff.isSet();
	if (setHere) deps.computerOff.set();
	try {
		deps.write(approvalTitle(what.title));
		return await work();
	} finally {
		if (setHere) deps.computerOff.clear();
	}
}

/**
 * The real flag for a command's `main`, under the repository it runs in (the owner server reads
 * the same file), and SIGINT, SIGTERM and SIGHUP handlers that remove the flag on the way out
 * only if this run set it.
 */
export function heldFlagForMain(): ComputerOffFlag {
	const real = computerOffFlag(realpathSync(process.cwd()));
	let setHere = false;
	const flag: ComputerOffFlag = {
		isSet: () => real.isSet(),
		set() {
			setHere = true;
			real.set();
		},
		clear() {
			real.clear();
			setHere = false;
		},
	};
	const leave = (code: number) => (): void => {
		if (setHere) real.clear();
		process.exit(code);
	};
	process.once("SIGINT", leave(130));
	process.once("SIGTERM", leave(143));
	process.once("SIGHUP", leave(129));
	return flag;
}
