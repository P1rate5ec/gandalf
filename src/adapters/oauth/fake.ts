import { challengeOf } from "./pkce.js";
import type {
	AuthorizeParams,
	OAuthClient,
	OAuthProvider,
	RevokeOutcome,
	TokenAnswer,
} from "./port.js";

/**
 * An authorization server in memory, for tests and the practice drive: it keeps each code's PKCE
 * challenge and redirect, and an exchange succeeds only with the verifier whose S256 is that
 * challenge, the same redirect and the same client. Refresh tokens can be revoked or made to fail.
 * The values it hands out are made-up words, never real tokens.
 */
export class FakeOAuthProvider implements OAuthProvider {
	private seq = 0;
	private readonly codes = new Map<
		string,
		{
			challenge: string;
			redirect: string;
			client: string;
			scopes: readonly string[];
			used: boolean;
		}
	>();
	readonly live = new Map<string, { scopes: readonly string[] }>();
	readonly revoked: string[] = [];
	/** Grant fewer scopes than were asked (the owner unticked one on the consent page). */
	grantOnly: readonly string[] | null = null;
	/** Rotate the refresh token on every refresh (Intuit does). */
	rotate = false;
	unreachable = false;
	/** Each authorize URL made, newest last. */
	readonly asked: AuthorizeParams[] = [];

	constructor(readonly vendor: "google" | "intuit" = "google") {}

	authorizeUrl(client: OAuthClient, params: AuthorizeParams): string {
		this.asked.push(params);
		return `https://auth.example.test/authorize?client_id=${encodeURIComponent(client.client_id)}&state=${encodeURIComponent(params.state)}`;
	}

	/** The browser's part: the owner says yes, and the server makes a code for the last request. */
	consent(client: OAuthClient): {
		code: string;
		state: string;
		redirect_uri: string;
	} {
		const asked = this.asked.at(-1);
		if (asked === undefined) throw new Error("fake oauth: nothing was asked");
		const code = `fake-code-${++this.seq}`;
		this.codes.set(code, {
			challenge: asked.code_challenge,
			redirect: asked.redirect_uri,
			client: client.client_id,
			scopes: this.grantOnly ?? asked.scopes,
			used: false,
		});
		return { code, state: asked.state, redirect_uri: asked.redirect_uri };
	}

	private issue(scopes: readonly string[]): TokenAnswer {
		const refresh = `fake-refresh-${++this.seq}`;
		this.live.set(refresh, { scopes });
		return {
			ok: true,
			access_token: `fake-access-${++this.seq}`,
			expires_in: 3600,
			refresh_token: refresh,
			scopes,
		};
	}

	async exchange(
		client: OAuthClient,
		input: { code: string; code_verifier: string; redirect_uri: string },
	): Promise<TokenAnswer> {
		if (this.unreachable) return { ok: false, code: "unreachable" };
		const found = this.codes.get(input.code);
		if (found === undefined || found.used)
			return { ok: false, code: "invalid_grant" };
		found.used = true;
		let challenge: string;
		try {
			challenge = challengeOf(input.code_verifier);
		} catch {
			return { ok: false, code: "invalid_grant" };
		}
		if (
			challenge !== found.challenge ||
			input.redirect_uri !== found.redirect ||
			client.client_id !== found.client
		)
			return { ok: false, code: "invalid_grant" };
		return this.issue(found.scopes);
	}

	async refresh(
		_client: OAuthClient,
		refresh_token: string,
	): Promise<TokenAnswer> {
		if (this.unreachable) return { ok: false, code: "unreachable" };
		const found = this.live.get(refresh_token);
		if (found === undefined) return { ok: false, code: "invalid_grant" };
		if (!this.rotate)
			return {
				ok: true,
				access_token: `fake-access-${++this.seq}`,
				expires_in: 3600,
				refresh_token: null,
				scopes: found.scopes,
			};
		this.live.delete(refresh_token);
		return this.issue(found.scopes);
	}

	async revoke(_client: OAuthClient, token: string): Promise<RevokeOutcome> {
		if (this.unreachable) return "failed";
		this.revoked.push(token);
		return this.live.delete(token) ? "revoked" : "already_gone";
	}
}
