import { describeFailure } from "../../db/describe_failure.js";
import { type CheckId, type CheckResult, result } from "./report.js";

/*
 * `pnpm preflight`: every check runs under a bound and fails closed. A check that throws, does
 * not answer within its limit, or answers without a line for one of its ids is reported as
 * `fail` or `unknown` (the check says which), never as pass, and never ends the run.
 */

/** The timer a bound waits on; injected so a test decides when it fires. */
export interface Timers {
	/** Calls `fn` after `ms`; the returned function cancels it. */
	set(fn: () => void, ms: number): () => void;
}

export const SYSTEM_TIMERS: Timers = {
	set(fn, ms) {
		const timer = setTimeout(fn, ms);
		return () => clearTimeout(timer);
	},
};

export interface BoundedCheck {
	/** The lines this check owes, in order. */
	readonly ids: readonly CheckId[];
	readonly timeoutMs: number;
	/** What a line is when the check could not run. */
	readonly unrunnable: "fail" | "unknown";
	/** `signal` aborts when the bound passes; a check that can stop early should. */
	run(signal: AbortSignal): Promise<CheckResult[]> | CheckResult[];
}

const TIMED_OUT = Symbol("timed out");

export async function runBounded(
	check: BoundedCheck,
	timers: Timers,
): Promise<CheckResult[]> {
	const every = (
		code: string,
		message: string,
		details: Record<string, string | number>,
	) =>
		check.ids.map((id) =>
			result(id, check.unrunnable, code, message, { details }),
		);
	const controller = new AbortController();
	let cancel: () => void = () => undefined;
	const bound = new Promise<typeof TIMED_OUT>((resolve) => {
		cancel = timers.set(() => resolve(TIMED_OUT), check.timeoutMs);
	});
	let answer: CheckResult[] | typeof TIMED_OUT;
	try {
		// Started inside the promise chain, so a synchronous throw is caught like a rejection.
		const work = Promise.resolve().then(() => check.run(controller.signal));
		// A rejection after the bound passed has nowhere to go; it must not be unhandled.
		work.catch(() => undefined);
		answer = await Promise.race([work, bound]);
	} catch (error) {
		// The class and a plain code only (DR-1): a message can carry a host or a caller's data.
		return every("check_threw", "The check could not run: it threw an error.", {
			error: describeFailure(error),
		});
	} finally {
		cancel();
	}
	if (answer === TIMED_OUT) {
		controller.abort();
		return every(
			"timed_out",
			"The check did not answer within its time limit.",
			{ limit_ms: check.timeoutMs },
		);
	}
	const lines = Array.isArray(answer) ? answer : [];
	// Exactly one line per owed id, in the owed order; a line for another id is dropped.
	return check.ids.map(
		(id) =>
			lines.find((line) => line?.id === id) ??
			result(
				id,
				check.unrunnable,
				"no_result",
				"The check ended without a result for this line.",
			),
	);
}
