import { type FetchImpl, field, form, request, text } from "./http.js";
import type {
	AuthorizeParams,
	OAuthClient,
	OAuthProvider,
	RevokeOutcome,
	TokenAnswer,
} from "./port.js";

/*
 * The two authorization servers (sources and dates in docs/research/2026-12-13-connections.md).
 *
 * Google, "OAuth 2.0 for iOS & Desktop Apps": authorize at accounts.google.com/o/oauth2/v2/auth with
 * code_challenge and code_challenge_method=S256; exchange and refresh at oauth2.googleapis.com/token
 * (client_secret optional: a desktop client is public); revoke at oauth2.googleapis.com/revoke
 * (revoking either token revokes the grant).
 *
 * Intuit (QuickBooks Online), the endpoints of Intuit's own OAuth client libraries: authorize at
 * appcenter.intuit.com/connect/oauth2, tokens at oauth.platform.intuit.com/oauth2/v1/tokens/bearer
 * with HTTP Basic client authentication, revoke at developer.api.intuit.com/v2/oauth2/tokens/revoke.
 * The redirect brings realmId (the company). PKCE is sent too; Intuit's pages do not document it
 * (FL-193), and the state check stands on its own either way.
 */

export interface ProviderEndpoints {
	readonly authorize: string;
	readonly token: string;
	readonly revoke: string;
}

export const GOOGLE_ENDPOINTS: ProviderEndpoints = {
	authorize: "https://accounts.google.com/o/oauth2/v2/auth",
	token: "https://oauth2.googleapis.com/token",
	revoke: "https://oauth2.googleapis.com/revoke",
};

export const INTUIT_ENDPOINTS: ProviderEndpoints = {
	authorize: "https://appcenter.intuit.com/connect/oauth2",
	token: "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer",
	revoke: "https://developer.api.intuit.com/v2/oauth2/tokens/revoke",
};

const basic = (client: OAuthClient) =>
	`Basic ${Buffer.from(`${client.client_id}:${client.client_secret ?? ""}`, "utf8").toString("base64")}`;

function tokenAnswer(status: number, json: unknown): TokenAnswer {
	if (status >= 200 && status < 300) {
		const access = text(json, "access_token");
		if (access === null || access === "")
			return { ok: false, code: "bad_answer" };
		const expires = field(json, "expires_in");
		const scope = text(json, "scope");
		return {
			ok: true,
			access_token: access,
			expires_in:
				typeof expires === "number" && Number.isFinite(expires) && expires > 0
					? expires
					: null,
			refresh_token: text(json, "refresh_token"),
			scopes:
				scope === null ? null : scope.split(/\s+/).filter((s) => s !== ""),
		};
	}
	return {
		ok: false,
		code: text(json, "error") === "invalid_grant" ? "invalid_grant" : "refused",
	};
}

export class HttpOAuthProvider implements OAuthProvider {
	constructor(
		readonly vendor: "google" | "intuit",
		private readonly endpoints: ProviderEndpoints,
		private readonly fetchImpl: FetchImpl = fetch,
	) {}

	authorizeUrl(client: OAuthClient, params: AuthorizeParams): string {
		const url = new URL(this.endpoints.authorize);
		url.search = new URLSearchParams({
			client_id: client.client_id,
			redirect_uri: params.redirect_uri,
			response_type: "code",
			scope: params.scopes.join(" "),
			state: params.state,
			code_challenge: params.code_challenge,
			code_challenge_method: "S256",
			// Google: always give a refresh token, also when the owner connects again.
			...(this.vendor === "google"
				? { access_type: "offline", prompt: "consent" }
				: {}),
		}).toString();
		return url.toString();
	}

	private async token(
		client: OAuthClient,
		fields: Record<string, string>,
	): Promise<TokenAnswer> {
		const headers: Record<string, string> = {
			"content-type": "application/x-www-form-urlencoded",
		};
		const body: Record<string, string> = { ...fields };
		if (this.vendor === "intuit") headers.authorization = basic(client);
		else {
			body.client_id = client.client_id;
			if (client.client_secret !== null)
				body.client_secret = client.client_secret;
		}
		const answer = await request(this.fetchImpl, this.endpoints.token, {
			method: "POST",
			headers,
			body: form(body),
		});
		return answer.ok
			? tokenAnswer(answer.status, answer.json)
			: { ok: false, code: answer.code };
	}

	exchange(
		client: OAuthClient,
		input: { code: string; code_verifier: string; redirect_uri: string },
	): Promise<TokenAnswer> {
		return this.token(client, {
			grant_type: "authorization_code",
			code: input.code,
			code_verifier: input.code_verifier,
			redirect_uri: input.redirect_uri,
		});
	}

	refresh(client: OAuthClient, refresh_token: string): Promise<TokenAnswer> {
		return this.token(client, { grant_type: "refresh_token", refresh_token });
	}

	async revoke(client: OAuthClient, token: string): Promise<RevokeOutcome> {
		const answer =
			this.vendor === "intuit"
				? await request(this.fetchImpl, this.endpoints.revoke, {
						method: "POST",
						headers: {
							authorization: basic(client),
							"content-type": "application/json",
						},
						body: JSON.stringify({ token }),
					})
				: await request(this.fetchImpl, this.endpoints.revoke, {
						method: "POST",
						headers: { "content-type": "application/x-www-form-urlencoded" },
						body: form({ token }),
					});
		if (!answer.ok) return "failed";
		if (answer.status >= 200 && answer.status < 300) return "revoked";
		// Google answers 400 invalid_token for a token it no longer knows.
		if (answer.status === 400 && text(answer.json, "error") === "invalid_token")
			return "already_gone";
		return "failed";
	}
}
