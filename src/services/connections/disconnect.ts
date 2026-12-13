import type { ConnectionName } from "../../domain/connections/index.js";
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
	| "already_gone"
	| "failed"
	| "no_grant"
	| "not_set_up";

export type DisconnectResult =
	| { readonly ok: true; readonly revoked: Revoked; readonly note: string }
	| { readonly ok: false; readonly code: "not_connected" | "no_kit" };

const WHERE: Record<"google" | "intuit", string> = {
	google:
		"your Google Account's security page, under third-party connections (myaccount.google.com/permissions)",
	intuit: "your Intuit account, under connected apps",
};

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
	const read = await kit.vault.read(name);
	let revoked: Revoked;
	if (!read.ok) revoked = "no_grant";
	else if (client === undefined) revoked = "not_set_up";
	else {
		try {
			revoked = await auth.provider.revoke(client, read.grant.refresh_token);
		} catch {
			revoked = "failed";
		}
	}
	try {
		await kit.vault.remove(name);
	} catch {
		// The grant file stays only if the disk refuses; the row still says disconnected, and nothing reads it.
	}
	await recordDisconnected(deps, name, revoked);
	const where = WHERE[vendorOf(name)];
	const note =
		revoked === "revoked" || revoked === "already_gone"
			? "Disconnected. The provider no longer lets Gandalf in, and what was read through it is deleted here."
			: `Disconnected here: the saved sign-in and what was read are deleted, but the provider could not be told. To be sure, remove Gandalf in ${where}.`;
	return { ok: true, revoked, note };
}
