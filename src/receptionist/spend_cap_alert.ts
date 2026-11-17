import {
	isSpendCap,
	raiseSpendCapAlert,
	SpendCapAlertAbandoned,
} from "../services/spend_cap_alerts.js";
import type { SpendCap } from "../services/spend_caps.js";
import { errorClass, type SpendCapEntry } from "./fallback_flow.js";
import type { OwnerAlertSignal } from "./owner_alerts.js";
import type { SessionCore } from "./session_core.js";

/**
 * D-030: after the cap decision (and markSpendCapFallback), one owner alert per cap this call
 * is over, at most one per cap per rolling 24 hours (src/services/spend_cap_alerts.ts).
 * Nothing for a call on the model path, for a failed cap check (a logged, audited event only),
 * or for a simulated call (D-041: only a stored `is_simulated` of exactly false is real).
 *
 * Round 2 (CR-3) and round 3 (item 4): the call never waits on its alert, neither in the
 * greeting nor in `end()`. The alert is started through the process's owner-alerts tracker
 * (`CallSessionDeps.owner_alerts`, src/receptionist/owner_alerts.ts), which drains it, or
 * abandons it at close. Without a tracker (a session built directly, outside the brain app) it
 * runs untracked, with the same handling. Every failure, a connection the server ended or an
 * outage included, is logged (event, cap and class only) and swallowed: it never changes the
 * call's mode; the call's own writes meet an outage and spool on their own.
 */

const NOT_ABANDONED: OwnerAlertSignal = Object.freeze({ abandoned: false });

async function raiseAll(
	core: SessionCore,
	startedAt: Date,
	caps: ReadonlySet<SpendCap>,
	signal: OwnerAlertSignal,
): Promise<void> {
	for (const cap of caps) {
		if (signal.abandoned) return;
		try {
			await raiseSpendCapAlert(
				core.services,
				{ cap, started_at: startedAt },
				signal,
			);
		} catch (error) {
			if (error instanceof SpendCapAlertAbandoned) return;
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
	try {
		if (entry === undefined || entry.over === "check_failed") return;
		if (call.isSimulated !== false) return;
		const listed: readonly unknown[] = Array.isArray(entry.caps_over)
			? entry.caps_over
			: [];
		const caps = new Set<SpendCap>([entry.over]);
		for (const cap of listed) if (isSpendCap(cap)) caps.add(cap);
		const { startedAt } = call;
		const job = (signal: OwnerAlertSignal) =>
			raiseAll(core, startedAt, caps, signal);
		const tracker = core.deps.owner_alerts;
		if (tracker !== undefined && typeof tracker.start === "function") {
			// false: the process is closing; no new alert starts (the next process's first
			// capped call writes it).
			tracker.start(job);
			return;
		}
		void job(NOT_ABANDONED).catch(() => {});
	} catch {
		// starting an alert never costs the caller anything
	}
}
