import { isVaultBusy } from "../../adapters/oauth/port.js";
import {
	CONNECTIONS,
	type ConnectionName,
} from "../../domain/connections/index.js";
import type { ServiceDeps } from "../deps.js";
import { authOf, type ConnectionsKit, vendorOf } from "./kit.js";
import { connectionRow, recordDisconnected } from "./records.js";

/*
 * Disconnect (D-157): revoke the grant at the provider, delete it here whatever the provider said,
 * and delete what was read through it. Revoking at Google ends the refresh token and every access
 * token made from it. Done only by an owner process that holds the vault.
 */

export type Revoked =
	| "revoked"
	/** Gmail or Calendar while the other is still connected: Google's permission is shared (F-5). */
	| "shared_grant_kept"
	| "already_gone"
	| "failed"
	| "no_grant"
	| "not_set_up";

export type DisconnectResult =
	| { readonly ok: true; readonly revoked: Revoked; readonly note: string }
	| { readonly ok: false; readonly code: "not_connected" | "no_kit" }
	/**
	 * Another program held the sign-in's lock (or Google's) longer than the wait (final check V-3,
	 * D-168): nothing was revoked, removed or recorded. `message` says to try again in a minute.
	 */
	| { readonly ok: false; readonly code: "busy"; readonly message: string };

/** What the owner is told when the lock could not be had in time (V-3). */
export const DISCONNECT_BUSY =
	"Another Gandalf program is using this sign-in right now (a refresh, or the other Google connection being disconnected). Nothing was changed. Try again in a minute.";

const WHERE: Record<"google" | "intuit", string> = {
	google:
		"your Google Account's security page, under third-party connections (myaccount.google.com/permissions)",
	intuit: "your Intuit account, under connected apps",
};

/**
 * The other Google connection that is still connected, if any. Google's revocation "removes all
 * OAuth 2.0 scopes previously granted to a project" (developers.google.com/identity/protocols/oauth2/
 * native-app, Token revocation, read 2026-12-13), so revoking Gmail's grant would end Calendar's as
 * well when both were given by one Google account to the owner's one OAuth client (review F-5).
 */
export async function googleSibling(
	deps: ServiceDeps,
	name: ConnectionName,
): Promise<ConnectionName | undefined> {
	for (const other of googleOthers(name)) {
		const row = await connectionRow(deps.db, other);
		if (row !== undefined && row.state !== "disconnected") return other;
	}
	return undefined;
}

/** The other Google connections (Gmail, Calendar and, since D-167, Google reviews). */
function googleOthers(name: ConnectionName): ConnectionName[] {
	if (vendorOf(name) !== "google") return [];
	return CONNECTIONS.filter((c) => c !== name && vendorOf(c) === "google");
}

const LABEL: Record<ConnectionName, string> = {
	gmail: "Gmail",
	calendar: "Google Calendar",
	quickbooks: "QuickBooks",
	google_business: "Google reviews",
};

/**
 * The other Google connection that keeps the shared permission alive while this one goes (re-review
 * N-1, D-163): only one that is `connected` and whose saved sign-in reads back. A sibling that needs
 * reconnecting, or whose grant file is gone or unreadable, keeps nothing alive, so this one revokes.
 * Read under the Google-wide lock (see disconnectConnection).
 */
export async function liveGoogleSibling(
	deps: ServiceDeps,
	kit: ConnectionsKit,
	name: ConnectionName,
): Promise<ConnectionName | undefined> {
	for (const other of googleOthers(name)) {
		const row = await connectionRow(deps.db, other);
		if (row === undefined || row.state !== "connected") continue;
		if ((await kit.vault.read(other)).ok) return other;
	}
	return undefined;
}

/**
 * The vault lock that serializes both Google disconnects (re-review N-1) and a Google connect's
 * grant write and record (final check V-2, D-168); not a connection name. Always taken before a
 * connection's own lock.
 */
export const GOOGLE_LOCK = "google";

export async function disconnectConnection(
	deps: ServiceDeps,
	kit: ConnectionsKit | undefined,
	name: ConnectionName,
): Promise<DisconnectResult> {
	const row = await connectionRow(deps.db, name);
	if (row === undefined || row.state === "disconnected")
		return { ok: false, code: "not_connected" };
	if (kit === undefined) return { ok: false, code: "no_kit" };
	const auth = authOf(kit, name);
	const client = auth.client();
	let sibling: ConnectionName | undefined;
	// Under the connection's lock (review F-5, D-161): a refresh under way finishes first, and one
	// that starts after finds no grant and writes none.
	const run = () =>
		kit.vault.exclusive(name, async (): Promise<Revoked | "not_connected"> => {
			// Looked at again inside the locks: another program may have disconnected it meanwhile.
			const now = await connectionRow(deps.db, name);
			if (now === undefined || now.state === "disconnected")
				return "not_connected";
			sibling = await liveGoogleSibling(deps, kit, name);
			const read = await kit.vault.read(name);
			let outcome: Revoked;
			if (!read.ok) outcome = "no_grant";
			else if (sibling !== undefined) outcome = "shared_grant_kept";
			else if (client === undefined) outcome = "not_set_up";
			else {
				try {
					outcome = await auth.provider.revoke(
						client,
						read.grant.refresh_token,
					);
				} catch {
					outcome = "failed";
				}
			}
			try {
				await kit.vault.remove(name);
			} catch {
				// The grant file stays only if the disk refuses; the row still says disconnected, and nothing reads it.
			}
			await recordDisconnected(deps, name, outcome);
			return outcome;
		});
	// Re-review N-1 (D-163): Gmail and Calendar share one Google permission, so their disconnects
	// take one Google-wide lock around the sibling check, the revoke, the remove and the record.
	// The second to go then sees the first one disconnected and revokes. Always taken before the
	// connection's own lock, and nothing takes them the other way round, so they cannot deadlock.
	let revoked: Revoked | "not_connected";
	try {
		revoked =
			vendorOf(name) === "google"
				? await kit.vault.exclusive(GOOGLE_LOCK, run)
				: await run();
	} catch (error) {
		// V-3 (D-168): a lock that could not be had in time is "busy", never a generic failure. The
		// work had not started (the locks are taken before anything is read or revoked).
		if (isVaultBusy(error))
			return { ok: false, code: "busy", message: DISCONNECT_BUSY };
		throw error;
	}
	if (revoked === "not_connected") return { ok: false, code: "not_connected" };
	const where = WHERE[vendorOf(name)];
	const note =
		revoked === "revoked" || revoked === "already_gone"
			? "Disconnected. The provider no longer lets Gandalf in, and what was read through it is deleted here."
			: revoked === "shared_grant_kept" && sibling !== undefined
				? `Disconnected here: the saved sign-in for ${LABEL[name]} and what was read through it are deleted. Google was not told, because ${LABEL[sibling]} uses the same Google permission and would stop working too. Gandalf no longer reads ${LABEL[name]}. To end Google's permission completely, disconnect ${LABEL[sibling]} as well, or remove Gandalf in ${where}.`
				: `Disconnected here: the saved sign-in and what was read are deleted, but the provider could not be told. To be sure, remove Gandalf in ${where}.`;
	return { ok: true, revoked, note };
}
