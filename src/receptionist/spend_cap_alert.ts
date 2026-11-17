import {
	isSpendCap,
	raiseSpendCapAlert,
} from "../services/spend_cap_alerts.js";
import type { SpendCap } from "../services/spend_caps.js";
import { errorClass, type SpendCapEntry } from "./fallback_flow.js";
import type { SessionCore } from "./session_core.js";

/**
 * D-030: after the cap decision (and markSpendCapFallback), one owner alert per cap this call
 * is over, at most one per cap per rolling 24 hours (src/services/spend_cap_alerts.ts).
 * Nothing for a call on the model path, for a failed cap check (a logged, audited event only),
 * or for a simulated call (D-041: only a stored `is_simulated` of exactly false is real).
 *
 * Round 2 (CR-3): the greeting never waits on the alert. `startSpendCapAlerts` starts it and
 * returns at once, so the first sentence is not delayed; `afterSpendCapAlerts` is where the call
 * waits for it, when `end()` resolves. Every failure of the alert, an outage included, is logged
 * (class only) and swallowed: it never changes the call's mode, and the call's own writes meet
 * an outage and spool on their own.
 *
 * The wait at the end is bounded twice. First by the database: the alert's transaction sets its
 * own lock, statement and idle-in-transaction timeouts, so on a reachable server it ends, written
 * or rolled back, within that bound. Second, for a server that goes silent (no answer at all, so
 * no server-side timeout can help), `end()` stops waiting after `ALERT_WAIT_BACKSTOP_MS` and the
 * alert carries on alone; that timer is unref'd and cleared as soon as the alert settles, so in
 * tests, where every alert settles, it never fires and no test depends on it.
 */

/** Longer than the database's own bound (src/services/spend_cap_alerts.ts), so that one acts first. */
export const ALERT_WAIT_BACKSTOP_MS = 30_000;

/** The alert started for each session; absent when none was started. */
const pending = new WeakMap<SessionCore, Promise<void>>();

async function raiseAll(
	core: SessionCore,
	call: { readonly startedAt: Date },
	caps: ReadonlySet<SpendCap>,
): Promise<void> {
	for (const cap of caps) {
		try {
			await raiseSpendCapAlert(core.services, {
				cap,
				started_at: call.startedAt,
			});
		} catch (error) {
			// An outage included: logged and swallowed; the call's mode is never changed here.
			try {
				core.deps.logger?.warn(
					{
						call_id: core.callId,
						event: "spend_cap_alert_failed",
						cap,
						error_class: errorClass(error),
					},
					"owner alert for a call cap could not be written",
				);
			} catch {
				// a failing logger never breaks the call
			}
		}
	}
}

/** Starts the owner alerts for this call's caps, without waiting for them. Never throws. */
export function startSpendCapAlerts(
	core: SessionCore,
	call: { readonly isSimulated: boolean; readonly startedAt: Date },
	entry: SpendCapEntry | undefined,
): void {
	if (entry === undefined || entry.over === "check_failed") return;
	if (call.isSimulated !== false) return;
	const listed: readonly unknown[] = Array.isArray(entry.caps_over)
		? entry.caps_over
		: [];
	const caps = new Set<SpendCap>([entry.over]);
	for (const cap of listed) if (isSpendCap(cap)) caps.add(cap);
	const run = raiseAll(core, call, caps).catch(() => {});
	const previous = pending.get(core);
	pending.set(
		core,
		previous === undefined ? run : Promise.all([previous, run]).then(() => {}),
	);
}

/** Waits for this session's alerts, bounded (see above). Never rejects. */
function settled(core: SessionCore): Promise<void> {
	const alert = pending.get(core);
	if (alert === undefined) return Promise.resolve();
	return new Promise<void>((resolve) => {
		const timer = setTimeout(resolve, ALERT_WAIT_BACKSTOP_MS);
		timer.unref?.();
		void alert.then(() => {
			clearTimeout(timer);
			resolve();
		});
	});
}

/** `end()`'s result, resolved once the call's owner alerts are written or have given up. */
export async function afterSpendCapAlerts<T>(
	core: SessionCore,
	ending: Promise<T>,
): Promise<T> {
	const [result] = await Promise.all([ending, settled(core)]);
	return result;
}
