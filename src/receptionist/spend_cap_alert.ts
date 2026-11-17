import {
	isSpendCap,
	raiseSpendCapAlert,
} from "../services/spend_cap_alerts.js";
import type { SpendCap } from "../services/spend_caps.js";
import { isDatabaseUnavailable } from "./dependency_error.js";
import { errorClass, type SpendCapEntry } from "./fallback_flow.js";
import type { SessionCore } from "./session_core.js";

/**
 * D-030: after the cap decision (and markSpendCapFallback), one owner alert per cap this call
 * is over, at most one per cap per rolling 24 hours (src/services/spend_cap_alerts.ts).
 * Nothing for a call on the model path, for a failed cap check (a logged, audited event only),
 * or for a simulated call (D-041: only a stored `is_simulated` of exactly false is real).
 *
 * The caller is never the price of a failed alert: an error other than an outage is logged
 * (class only) and the call goes on on the fallback; an outage propagates like every other
 * outage in the greeting, to spool mode, which still answers and keeps the lead.
 */
export async function raiseSpendCapAlerts(
	core: SessionCore,
	call: { readonly isSimulated: boolean; readonly startedAt: Date },
	entry: SpendCapEntry | undefined,
): Promise<void> {
	if (entry === undefined || entry.over === "check_failed") return;
	if (call.isSimulated !== false) return;
	const listed: readonly unknown[] = Array.isArray(entry.caps_over)
		? entry.caps_over
		: [];
	const caps = new Set<SpendCap>([entry.over]);
	for (const cap of listed) if (isSpendCap(cap)) caps.add(cap);
	for (const cap of caps) {
		try {
			await raiseSpendCapAlert(core.services, {
				cap,
				started_at: call.startedAt,
			});
		} catch (error) {
			if (isDatabaseUnavailable(error)) throw error;
			core.deps.logger?.warn(
				{
					call_id: core.callId,
					event: "spend_cap_alert_failed",
					cap,
					error_class: errorClass(error),
				},
				"owner alert for a call cap could not be written",
			);
		}
	}
}
