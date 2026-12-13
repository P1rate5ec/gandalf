import { type ConnectionName, grantedUses } from "./catalog.js";

/*
 * A connection's life (D-157): never connected; connected and off (the state right after
 * `pnpm connect`, so nothing happens until the owner turns it on); on; needs reconnecting (the
 * provider refused the stored grant: it is switched off by that refusal); disconnected (the grant
 * was revoked and deleted here). Only "on" lets anything be read or written at the provider.
 */

export const STORED_STATES = [
	"connected",
	"needs_reconnect",
	"disconnected",
] as const;
export type StoredState = (typeof STORED_STATES)[number];

export type ShownState = "not_connected" | "off" | "on" | "needs_reconnect";

export interface ConnectionRecord {
	readonly name: ConnectionName;
	readonly state: StoredState;
	readonly switched_on: boolean;
	readonly granted_scopes: readonly string[];
	/** The uses the owner has on; always a subset of what the grant allows. */
	readonly uses: readonly string[];
}

export function shownState(record: ConnectionRecord | undefined): ShownState {
	if (record === undefined || record.state === "disconnected")
		return "not_connected";
	if (record.state === "needs_reconnect") return "needs_reconnect";
	return record.switched_on ? "on" : "off";
}

/** True only when the connection is on and this use is both granted and chosen. */
export function useIsOn(
	record: ConnectionRecord | undefined,
	use: string,
): boolean {
	return (
		record !== undefined &&
		shownState(record) === "on" &&
		record.uses.includes(use) &&
		grantedUses(record.name, record.granted_scopes).includes(use)
	);
}

export type SwitchRefusal = "not_connected" | "needs_reconnect" | "no_uses";

/** Whether the owner may turn it on now; off is always allowed. */
export function canSwitchOn(
	record: ConnectionRecord | undefined,
): { ok: true } | { ok: false; why: SwitchRefusal } {
	const state = shownState(record);
	if (state === "not_connected") return { ok: false, why: "not_connected" };
	if (state === "needs_reconnect") return { ok: false, why: "needs_reconnect" };
	if (record === undefined || record.uses.length === 0)
		return { ok: false, why: "no_uses" };
	return { ok: true };
}

export type UsesRefusal = {
	readonly code: "not_granted";
	readonly use: string;
};

/**
 * Uses can be narrowed at any time; a use whose scopes were not granted needs a new
 * `pnpm connect` (installed apps get no incremental consent), so it is refused here.
 */
export function checkGranted(
	name: ConnectionName,
	granted: readonly string[],
	uses: readonly string[],
): { ok: true } | { ok: false; problem: UsesRefusal } {
	const allowed = grantedUses(name, granted);
	for (const use of uses)
		if (!allowed.includes(use))
			return { ok: false, problem: { code: "not_granted", use } };
	return { ok: true };
}
