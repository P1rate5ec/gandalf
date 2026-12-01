/**
 * `pnpm owner:unpair`: Bobby removes the paired phone, at this Mac's terminal (the contract's
 * "removed at the Mac"; security review MINOR-2). Like `owner:pair`, only a person at a terminal
 * runs it: with its input or output not a TTY (an agent, a pipe, a log) it refuses before any
 * database is opened. It removes the phone (its secret and key stop at once) and voids every open
 * approval that waited on the phone (tier 2), in one transaction.
 */
import { parseBusinessConfig } from "../config/business.js";
import { EnvError } from "../config/env.js";
import { anyLiveTask } from "../services/owner/agent_tasks.js";
import { unpairPhone } from "../services/owner/phone_devices.js";
import {
	type ComputerOffHoldDeps,
	heldFlagForMain,
	NOT_CONSULTED,
	sudoPresence,
	whileComputerOff,
} from "./computer_off_hold.js";
import { isDirectRun, openDatabase } from "./open_database.js";
import { runCli } from "./run_cli.js";
import { serviceDeps } from "./service_deps.js";

export interface OwnerUnpairDeps extends ComputerOffHoldDeps {
	/** stdin and stdout are both a terminal. */
	readonly isTty: boolean;
	readonly unpair: () => Promise<{ removed: boolean; voided: number }>;
}

const REFUSE_NO_TTY =
	"owner:unpair: only a person at a terminal removes the phone (stdin and stdout must both be a terminal). Nothing was removed.\n";

/**
 * Removes the paired phone once and says what it did, only while the agent's Mac control is off
 * (D-148). Returns the exit code.
 */
export async function runOwnerUnpair(deps: OwnerUnpairDeps): Promise<number> {
	if (!deps.isTty) {
		deps.write(REFUSE_NO_TTY);
		return 1;
	}
	return whileComputerOff(
		"owner:unpair",
		{ title: "removing the phone", nothing: "Nothing was removed." },
		deps,
		async () => {
			const done = await deps.unpair();
			if (!done.removed) {
				deps.write("No phone is paired. Nothing was removed.\n");
				return 0;
			}
			const voided =
				done.voided === 1
					? "1 open approval that waited on it was voided"
					: `${done.voided} open approvals that waited on it were voided`;
			deps.write(
				[
					"The phone was removed: its secret and its key no longer work.",
					`${voided}; ask again for anything still needed.`,
					"Pair a phone again with pnpm owner:pair.",
					"",
				].join("\n"),
			);
			return 0;
		},
	);
}

async function main(): Promise<void> {
	const write = (text: string): void => void process.stdout.write(text);
	const isTty = process.stdin.isTTY === true && process.stdout.isTTY === true;
	if (!isTty) {
		process.exitCode = await runOwnerUnpair({
			isTty,
			write,
			computerOff: NOT_CONSULTED,
			tasksRunning: () => Promise.reject(new Error("not consulted")),
			presence: () => Promise.reject(new Error("not consulted")),
			unpair: () => Promise.reject(new Error("not started")),
		});
		return;
	}
	const computerOff = heldFlagForMain();
	const database_url = process.env.OWNER_DATABASE_URL ?? "";
	if (database_url === "")
		throw new EnvError(["OWNER_DATABASE_URL is missing"]);
	const handle = await openDatabase({
		...process.env,
		DATABASE_URL: database_url,
		DATABASE_MIGRATE: "off",
	});
	try {
		const deps = serviceDeps(handle.db, parseBusinessConfig({}), undefined);
		process.exitCode = await runOwnerUnpair({
			isTty,
			write,
			computerOff,
			tasksRunning: () => anyLiveTask(deps),
			presence: sudoPresence("owner:unpair"),
			unpair: () => unpairPhone(deps, "mac"),
		});
	} finally {
		await handle.close();
	}
}

if (isDirectRun(import.meta.url)) await runCli("owner:unpair", main);
