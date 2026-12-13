import type {
	AccessToken,
	ApiFailure,
	ApiResult,
	OAuthGrant,
} from "../../adapters/oauth/port.js";
import type { ConnectionName } from "../../domain/connections/index.js";
import type { ServiceDeps } from "../deps.js";
import { authOf, type ConnectionsKit } from "./kit.js";
import { connectionRow, markNeedsReconnect } from "./records.js";

/*
 * A usable access token for one connection (D-157): the stored one while it has a minute left,
 * else a refresh, whose answer is stored again (Intuit hands out a new refresh token each time).
 * A refused refresh (invalid_grant) marks the connection "needs reconnecting" and switches it off.
 * No token leaves this module except into the adapter's Authorization header.
 */

export type TokenProblem =
	| "not_set_up"
	| "no_grant"
	| "vault_problem"
	| "needs_reconnect"
	| "unreachable"
	| "refused";

export type CallResult<T> =
	| ApiResult<T>
	| { readonly ok: false; readonly code: TokenProblem };

const MARGIN_MS = 60_000;

class TokenUnavailable extends Error {
	constructor(readonly problem: TokenProblem) {
		super("token unavailable");
		this.name = "TokenUnavailable";
	}
}

export async function grantOf(
	kit: ConnectionsKit,
	name: ConnectionName,
): Promise<
	{ ok: true; grant: OAuthGrant } | { ok: false; code: TokenProblem }
> {
	const read = await kit.vault.read(name);
	if (read.ok) return { ok: true, grant: read.grant };
	return {
		ok: false,
		code: read.reason === "missing" ? "no_grant" : "vault_problem",
	};
}

async function fresh(
	deps: ServiceDeps,
	kit: ConnectionsKit,
	name: ConnectionName,
	force: boolean,
): Promise<string> {
	const auth = authOf(kit, name);
	const client = auth.client();
	if (client === undefined) throw new TokenUnavailable("not_set_up");
	const usable = (grant: OAuthGrant) =>
		grant.access_token !== null &&
		grant.access_expires_at !== null &&
		grant.access_expires_at - MARGIN_MS > deps.clock.now().getTime();
	const first = await grantOf(kit, name);
	if (!first.ok) throw new TokenUnavailable(first.code);
	if (!force && usable(first.grant) && first.grant.access_token !== null)
		return first.grant.access_token;
	// Review F-5 (D-161): read, refresh and write under the connection's lock, so two programs never
	// refresh at once (Intuit hands out a new refresh token each time and ends the old one), and a
	// disconnect never runs in the middle of one.
	let locked: string;
	try {
		locked = await kit.vault.exclusive(name, async () => {
			const read = await grantOf(kit, name);
			if (!read.ok) throw new TokenUnavailable(read.code);
			const { grant } = read;
			// Another program refreshed while this one waited: its token is used, not a second refresh.
			if (
				usable(grant) &&
				grant.access_token !== null &&
				(!force || grant.access_token !== first.grant.access_token)
			)
				return grant.access_token;
			const answer = await auth.provider.refresh(client, grant.refresh_token);
			if (!answer.ok) {
				if (answer.code === "invalid_grant") {
					await markNeedsReconnect(deps, name);
					throw new TokenUnavailable("needs_reconnect");
				}
				throw new TokenUnavailable(
					answer.code === "unreachable" ? "unreachable" : "refused",
				);
			}
			// A grant is written back only while its connection is still connected here.
			const row = await connectionRow(deps.db, name);
			if (row === undefined || row.state !== "connected")
				throw new TokenUnavailable("no_grant");
			const now = deps.clock.now().getTime();
			await kit.vault.write(name, {
				...grant,
				access_token: answer.access_token,
				access_expires_at:
					answer.expires_in === null ? null : now + answer.expires_in * 1000,
				refresh_token: answer.refresh_token ?? grant.refresh_token,
				scopes: answer.scopes ?? grant.scopes,
			});
			return answer.access_token;
		});
	} catch (error) {
		if (error instanceof TokenUnavailable) throw error;
		// The lock could not be had in time, or the vault refused the write.
		throw new TokenUnavailable("vault_problem");
	}
	return locked;
}

/**
 * Runs `work` with a token; an "unauthorized" answer is tried once more with a refreshed token.
 * A token that cannot be had is the answer's code, never a throw.
 */
export async function withToken<T>(
	deps: ServiceDeps,
	kit: ConnectionsKit,
	name: ConnectionName,
	work: (token: AccessToken) => Promise<ApiResult<T>>,
): Promise<CallResult<T>> {
	const attempt = async (force: boolean): Promise<CallResult<T>> => {
		let first = force;
		const token: AccessToken = async () => {
			const got = await fresh(deps, kit, name, first);
			first = false;
			return got;
		};
		try {
			return await work(token);
		} catch (error) {
			if (error instanceof TokenUnavailable)
				return { ok: false, code: error.problem };
			// An adapter that threw is a failed read, never a crash of the caller.
			return { ok: false, code: "bad_answer" as ApiFailure };
		}
	};
	const once = await attempt(false);
	if (once.ok || once.code !== "unauthorized") return once;
	return attempt(true);
}

/** Plain words for the owner about why a connection could not be used now. */
export function problemWords(code: TokenProblem | ApiFailure): string {
	switch (code) {
		case "not_set_up":
			return "The OAuth client is not set up on the computer (see docs/runbooks/connections.md).";
		case "no_grant":
			return "There is no saved sign-in. Connect it again on the computer.";
		case "vault_problem":
			return "The saved sign-in cannot be read safely (its key or file is missing, changed or readable by others).";
		case "needs_reconnect":
			return "The provider no longer accepts this connection. Connect it again on the computer.";
		case "unreachable":
			return "The provider could not be reached. It will be tried again.";
		case "refused":
		case "forbidden":
			return "The provider refused. The OAuth client or the permissions may have changed.";
		case "unauthorized":
			return "The provider did not accept the sign-in.";
		case "not_found":
			return "Something it needs was not found (a label or a calendar may have been removed).";
		case "rate_limited":
			return "The provider asked to slow down. It will be tried again later.";
		default:
			return "The provider's answer could not be read.";
	}
}
