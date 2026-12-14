import { randomBytes } from "node:crypto";
import { closeSync, fstatSync, openSync, readFileSync } from "node:fs";
import { HttpBusinessProfile } from "../adapters/google_business/http.js";
import { HttpCalendar } from "../adapters/google_calendar/http.js";
import { HttpGmail } from "../adapters/google_gmail/http.js";
import type { OAuthClient } from "../adapters/oauth/port.js";
import {
	GOOGLE_ENDPOINTS,
	HttpOAuthProvider,
	INTUIT_ENDPOINTS,
} from "../adapters/oauth/providers.js";
import {
	DEFAULT_CONNECTIONS_DIR,
	DEFAULT_CONNECTIONS_KEY_FILE,
	FileGrantVault,
} from "../adapters/oauth/vault_file.js";
import { HttpQuickBooks } from "../adapters/quickbooks/http.js";
import type { ConnectionsKit } from "../services/connections/kit.js";

/*
 * OWNER ONLY. The connections' kit as the owner's processes build it (D-157): `pnpm connect`,
 * `pnpm phone:api` and `pnpm admin`. Bobby's own OAuth clients come from a file he made or the
 * environment (invariant 12: no agent makes, picks or types one):
 *   GOOGLE_OAUTH_CLIENT_FILE   the JSON Google Cloud gives for a Desktop app client ({"installed": {...}})
 *   GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET (the secret is optional for a desktop client)
 *   QUICKBOOKS_CLIENT_FILE     {"client_id": ..., "client_secret": ...}
 *   QUICKBOOKS_CLIENT_ID, QUICKBOOKS_CLIENT_SECRET
 *   CONNECTIONS_DIR (default var/connections), CONNECTIONS_KEY_FILE (default var/connections.key)
 * A client file must be readable by its owner only (chmod 600), or it is not used. Nothing here
 * prints or logs a value.
 */

type Env = Readonly<Record<string, string | undefined>>;

export type ClientRead =
	| { readonly ok: true; readonly client: OAuthClient }
	| {
			readonly ok: false;
			readonly reason:
				| "missing"
				| "unreadable"
				| "insecure_permissions"
				| "invalid";
	  };

const ID = /^[\x21-\x7e]{4,300}$/;

function privateJson(
	path: string,
):
	| { ok: true; json: unknown }
	| { ok: false; reason: "unreadable" | "insecure_permissions" | "invalid" } {
	let fd: number;
	try {
		fd = openSync(path, "r");
	} catch {
		return { ok: false, reason: "unreadable" };
	}
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile()) return { ok: false, reason: "unreadable" };
		if ((stat.mode & 0o077) !== 0)
			return { ok: false, reason: "insecure_permissions" };
		try {
			return {
				ok: true,
				json: JSON.parse(readFileSync(fd, "utf8")) as unknown,
			};
		} catch {
			return { ok: false, reason: "invalid" };
		}
	} finally {
		closeSync(fd);
	}
}

function clientOf(
	id: unknown,
	secret: unknown,
	secretNeeded: boolean,
): ClientRead {
	if (typeof id !== "string" || !ID.test(id))
		return { ok: false, reason: "invalid" };
	if (
		secret !== undefined &&
		secret !== null &&
		(typeof secret !== "string" || !ID.test(secret))
	)
		return { ok: false, reason: "invalid" };
	if (secretNeeded && typeof secret !== "string")
		return { ok: false, reason: "invalid" };
	return {
		ok: true,
		client: {
			client_id: id,
			client_secret: typeof secret === "string" ? secret : null,
		},
	};
}

export function googleClient(env: Env): ClientRead {
	const file = env.GOOGLE_OAUTH_CLIENT_FILE;
	if (file) {
		const read = privateJson(file);
		if (!read.ok) return read;
		const installed = (
			read.json as {
				installed?: { client_id?: unknown; client_secret?: unknown };
			} | null
		)?.installed;
		if (installed === undefined) return { ok: false, reason: "invalid" };
		return clientOf(installed.client_id, installed.client_secret, false);
	}
	if (!env.GOOGLE_OAUTH_CLIENT_ID) return { ok: false, reason: "missing" };
	return clientOf(
		env.GOOGLE_OAUTH_CLIENT_ID,
		env.GOOGLE_OAUTH_CLIENT_SECRET || undefined,
		false,
	);
}

export function intuitClient(env: Env): ClientRead {
	const file = env.QUICKBOOKS_CLIENT_FILE;
	if (file) {
		const read = privateJson(file);
		if (!read.ok) return read;
		const json = read.json as {
			client_id?: unknown;
			client_secret?: unknown;
		} | null;
		return clientOf(json?.client_id, json?.client_secret, true);
	}
	if (!env.QUICKBOOKS_CLIENT_ID) return { ok: false, reason: "missing" };
	return clientOf(env.QUICKBOOKS_CLIENT_ID, env.QUICKBOOKS_CLIENT_SECRET, true);
}

export const vaultPaths = (env: Env) => ({
	dir: env.CONNECTIONS_DIR || DEFAULT_CONNECTIONS_DIR,
	key_path: env.CONNECTIONS_KEY_FILE || DEFAULT_CONNECTIONS_KEY_FILE,
});

export const systemRandom = (n: number) => new Uint8Array(randomBytes(n));

/** The real kit. The clients are read again each time they are needed, so a fixed file is picked up. */
export function connectionsKit(
	env: Env,
	fetchImpl: typeof fetch = fetch,
): ConnectionsKit {
	const paths = vaultPaths(env);
	return {
		vault: new FileGrantVault({ ...paths, random: systemRandom }),
		google: {
			provider: new HttpOAuthProvider("google", GOOGLE_ENDPOINTS, fetchImpl),
			client: () => {
				const read = googleClient(env);
				return read.ok ? read.client : undefined;
			},
		},
		intuit: {
			provider: new HttpOAuthProvider("intuit", INTUIT_ENDPOINTS, fetchImpl),
			client: () => {
				const read = intuitClient(env);
				return read.ok ? read.client : undefined;
			},
		},
		gmail: (token) => new HttpGmail(token, fetchImpl),
		calendar: (token) => new HttpCalendar(token, fetchImpl),
		quickbooks: (token, where) =>
			new HttpQuickBooks(token, where.realm_id, where.environment, fetchImpl),
		business_profile: (token) => new HttpBusinessProfile(token, fetchImpl),
	};
}
