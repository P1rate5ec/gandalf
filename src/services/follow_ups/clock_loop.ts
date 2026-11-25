import {
	describeFailure,
	isDependencyFailure,
} from "../../db/describe_failure.js";
import type { BeatErrorKind } from "../../db/schema_heartbeats.js";
import type { BeatResult } from "../heartbeats.js";
import type { RunReport } from "./run.js";

/*
 * The clock's loop (F-02): one pass of the engine a minute, and again at once while it says there
 * is more. Everything it touches is a port, so it is proved with fakes. A failed pass waits longer
 * each time and never ends it; a lock that is not held any more does.
 */

export const PASS_EVERY_MS = 60_000;
export const MAX_BACKOFF_MS = 600_000;
export const MAX_AGAIN = 10;

export interface ClockPorts {
	pass(): Promise<RunReport>;
	/** Whether this session still holds the lock. */
	held(): Promise<boolean>;
	beat(result: BeatResult): Promise<void>;
	/** false: stop. */
	wait(ms: number): Promise<boolean>;
	stopped(): boolean;
	log(line: string): void;
}

/** 60 s, 120 s, 240 s ... 600 s. */
const backoff = (failures: number): number =>
	Math.min(PASS_EVERY_MS * 2 ** Math.min(failures - 1, 10), MAX_BACKOFF_MS);

type Passed =
	| { readonly report: RunReport }
	| { readonly kind: BeatErrorKind; readonly why: string };

/** Rows were taken, every one threw, none ended: nobody's follow-up went, so it did not run well. */
function everyRowThrew(totals: RunReport["totals"]): boolean {
	const { errors, queued: _queued, ...ended } = totals;
	return errors > 0 && Object.values(ended).every((n) => n === 0);
}

/** The totals that are not zero, in their order. */
const said = (totals: RunReport["totals"]): string =>
	Object.entries(totals)
		.filter(([, n]) => n > 0)
		.map(([name, n]) => `${name} ${n}`)
		.join(", ");

async function onePass(ports: ClockPorts): Promise<Passed> {
	try {
		const report = await ports.pass();
		if (!report.switches_readable)
			return { kind: "switches_unreadable", why: "" };
		return everyRowThrew(report.totals)
			? { kind: "unexpected", why: `: ${said(report.totals)}` }
			: { report };
	} catch (error) {
		// The class and the code only: a message can hold a name, a number or a host.
		return {
			kind: isDependencyFailure(error) ? "database" : "unexpected",
			why: `: ${describeFailure(error)}`,
		};
	}
}

async function record(ports: ClockPorts, result: BeatResult): Promise<void> {
	try {
		await ports.beat(result);
	} catch {
		ports.log("clock: heartbeat_failed");
	}
}

/** Not known is not held. */
async function holdsLock(ports: ClockPorts): Promise<boolean> {
	try {
		return await ports.held();
	} catch {
		return false;
	}
}

function logTotals(ports: ClockPorts, totals: RunReport["totals"]): void {
	const did = said(totals);
	if (did !== "") ports.log(`clock: ${did}`);
}

export async function runClock(
	ports: ClockPorts,
): Promise<"stopped" | "lock_lost"> {
	let failures = 0;
	let again = 0;
	while (!ports.stopped()) {
		if (!(await holdsLock(ports))) return "lock_lost";
		const done = await onePass(ports);
		let wait = PASS_EVERY_MS;
		if ("kind" in done) {
			failures++;
			again = 0;
			wait = backoff(failures);
			ports.log(
				`clock: pass failed (${done.kind}${done.why}); next in ${wait / 1000} s`,
			);
			await record(ports, { ok: false, kind: done.kind });
		} else {
			failures = 0;
			logTotals(ports, done.report.totals);
			await record(ports, { ok: true });
			if (done.report.more && again < MAX_AGAIN) {
				again++;
				continue;
			}
			again = 0;
		}
		if (!(await ports.wait(wait))) return "stopped";
	}
	return "stopped";
}
