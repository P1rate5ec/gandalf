/**
 * `pnpm owner:pair`: Bobby pairs his phone, at this Mac's terminal (D-141, invariant 12). Only a
 * person at a terminal starts a pairing: with its input or output not a TTY (an agent, a pipe, a
 * log) it refuses before any database is opened. The one-time code and its link go to that
 * terminal only, through one writer: never to a file, a log line or the audit trail. A QR code in
 * the terminal is a follow-up (docs/limitations.md); today the link is printed as text.
 */
import { parseBusinessConfig } from "../config/business.js";
import { EnvError } from "../config/env.js";
import { anyLiveTask } from "../services/owner/agent_tasks.js";
import { PAIR_CODE_MS, startPairing } from "../services/owner/phone_devices.js";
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

export interface OwnerPairDeps extends ComputerOffHoldDeps {
	/** stdin and stdout are both a terminal. */
	readonly isTty: boolean;
	readonly start: () => Promise<{
		code: string;
		expires_at: Date;
		qr_url: string;
	}>;
}

const REFUSE_NO_TTY =
	"owner:pair: only a person at a terminal pairs a phone (stdin and stdout must both be a terminal). Nothing was started.\n";

/**
 * Starts one pairing and shows it on the terminal, only while the agent's Mac control is off
 * (D-148). Returns the exit code.
 */
export async function runOwnerPair(deps: OwnerPairDeps): Promise<number> {
	if (!deps.isTty) {
		deps.write(REFUSE_NO_TTY);
		return 1;
	}
	return whileComputerOff(
		"owner:pair",
		{ title: "pairing a phone", nothing: "Nothing was started." },
		deps,
		async () => {
			const started = await deps.start();
			const minutes = PAIR_CODE_MS / 60_000;
			deps.write(
				[
					"Pair your phone: open this link on it, or type the code in the app.",
					"",
					`  ${started.qr_url}`,
					"",
					`  Code: ${started.code}`,
					"",
					`It works once, for ${minutes} minutes (until ${started.expires_at.toISOString()} UTC).`,
					"A phone that is already paired must be removed at this Mac first.",
					"",
					"Once paired, the phone shows its key's fingerprint; this Mac records the fingerprint it stored (key_id, in the owner_phone_paired audit line). They must match: if they do not, run pnpm owner:unpair at once.",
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
		process.exitCode = await runOwnerPair({
			isTty,
			write,
			computerOff: NOT_CONSULTED,
			tasksRunning: () => Promise.reject(new Error("not consulted")),
			presence: () => Promise.reject(new Error("not consulted")),
			start: () => Promise.reject(new Error("not started")),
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
		process.exitCode = await runOwnerPair({
			isTty,
			write,
			computerOff,
			tasksRunning: () => anyLiveTask(deps),
			presence: sudoPresence("owner:pair"),
			start: () => startPairing(deps),
		});
	} finally {
		await handle.close();
	}
}

if (isDirectRun(import.meta.url)) await runCli("owner:pair", main);
