/*
 * OAuth 2.0 for the owner's connections (D-157): the provider's endpoints, the grant kept for each
 * connection, and where it is kept. Only owner processes hold these (invariant 1): the connect
 * command, the phone API and the inspection pages; no public process imports this folder
 * (tests/security/connections_owner_only.test.ts). A token never appears in a log, an answer, an
 * error message or the database.
 */

/** What is kept for one connection, encrypted at rest (vault_file.ts). */
export interface OAuthGrant {
	readonly refresh_token: string;
	readonly access_token: string | null;
	/** Epoch milliseconds; null when unknown (treated as expired). */
	readonly access_expires_at: number | null;
	/** What the provider says it granted (space-separated in its answer). */
	readonly scopes: readonly string[];
	/** QuickBooks: the company (realmId) the grant is for; not secret. */
	readonly realm_id?: string;
	/** QuickBooks: "sandbox" or "production" base URL. */
	readonly environment?: "sandbox" | "production";
}

export type VaultFailure =
	| "missing"
	| "no_key"
	| "insecure_permissions"
	| "unreadable"
	| "tampered";

export type VaultRead =
	| { readonly ok: true; readonly grant: OAuthGrant }
	| { readonly ok: false; readonly reason: VaultFailure };

/**
 * Thrown by `exclusive` when another program kept the lock longer than the wait (final check V-3,
 * D-168): nothing was done, and trying again later is safe. Callers answer "busy", never a 500.
 */
export class VaultBusyError extends Error {
	readonly code = "vault_busy";
	constructor() {
		super(
			"vault: busy (another Gandalf program is using this connection's sign-in)",
		);
		this.name = "VaultBusyError";
	}
}

export const isVaultBusy = (error: unknown): error is VaultBusyError =>
	error instanceof VaultBusyError;

/** Where grants are kept. `name` is a connection name (gmail, calendar, quickbooks). */
export interface GrantVault {
	read(name: string): Promise<VaultRead>;
	write(name: string, grant: OAuthGrant): Promise<void>;
	/** True when there was something to remove. */
	remove(name: string): Promise<boolean>;
	/**
	 * Runs `work` alone for this name, across every process that shares the vault (review F-5,
	 * D-161): a refresh's read, refresh and write, a connect's write, and a disconnect's revoke and
	 * remove never interleave. Throws VaultBusyError when the wait is too long.
	 */
	exclusive<T>(name: string, work: () => Promise<T>): Promise<T>;
}

/** The owner's own OAuth client, which he made at the provider and gave in a file or the environment. */
export interface OAuthClient {
	readonly client_id: string;
	/** Google desktop clients are public (the secret is optional there); Intuit needs it. */
	readonly client_secret: string | null;
}

export type TokenFailure =
	/** The grant or code is no longer good: reconnect. */
	| "invalid_grant"
	/** The provider refused the client or request (a wrong client id or secret, a redirect mismatch). */
	| "refused"
	| "unreachable"
	| "bad_answer";

export type TokenAnswer =
	| {
			readonly ok: true;
			readonly access_token: string;
			readonly expires_in: number | null;
			readonly refresh_token: string | null;
			readonly scopes: readonly string[] | null;
	  }
	| { readonly ok: false; readonly code: TokenFailure };

export type RevokeOutcome = "revoked" | "already_gone" | "failed";

export interface AuthorizeParams {
	readonly redirect_uri: string;
	readonly scopes: readonly string[];
	readonly state: string;
	readonly code_challenge: string;
}

/** One provider's authorization server. */
export interface OAuthProvider {
	readonly vendor: "google" | "intuit";
	authorizeUrl(client: OAuthClient, params: AuthorizeParams): string;
	exchange(
		client: OAuthClient,
		input: { code: string; code_verifier: string; redirect_uri: string },
	): Promise<TokenAnswer>;
	refresh(client: OAuthClient, refresh_token: string): Promise<TokenAnswer>;
	revoke(client: OAuthClient, token: string): Promise<RevokeOutcome>;
}

/** What an API call to a connected service answers when it fails, by kind; never the provider's words. */
export type ApiFailure =
	| "unauthorized"
	| "forbidden"
	| "not_found"
	| "rate_limited"
	| "unreachable"
	| "bad_answer";

export type ApiResult<T> =
	| { readonly ok: true; readonly value: T }
	| { readonly ok: false; readonly code: ApiFailure };

/** The access token for one call; the service refreshes it when it has expired. */
export type AccessToken = () => Promise<string>;

/** What the browser brought back to the loopback listener (loopback.ts). */
export type CallbackResult =
	| {
			readonly ok: true;
			readonly code: string;
			readonly realm_id: string | null;
	  }
	| { readonly ok: false; readonly reason: "denied" | "timeout" | "closed" };

export interface Loopback {
	readonly redirect_uri: string;
	wait(): Promise<CallbackResult>;
	close(): Promise<void>;
}

export interface LoopbackOptions {
	readonly state: string;
	/** 0 (the default) asks the system for a free port. */
	readonly port?: number;
	/** The host name in the redirect address; the listener is on 127.0.0.1 either way. */
	readonly redirect_host?: "127.0.0.1" | "localhost";
	readonly timeout_ms?: number;
}

export type StartLoopback = (options: LoopbackOptions) => Promise<Loopback>;
