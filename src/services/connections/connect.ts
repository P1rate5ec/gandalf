import {
	type AccessToken,
	type ApiFailure,
	isVaultBusy,
	type OAuthGrant,
	type StartLoopback,
} from "../../adapters/oauth/port.js";
import {
	CATALOG,
	type ConnectionName,
	checkUses,
	grantedUses,
	scopesFor,
} from "../../domain/connections/index.js";
import type { ServiceDeps } from "../deps.js";
import { GOOGLE_LOCK, googleSibling } from "./disconnect.js";
import { gandalfLabel } from "./gmail_label.js";
import { authOf, type ConnectionsKit, vendorOf } from "./kit.js";
import {
	type ConnectionRow,
	type ConnectionSettings,
	recordConnected,
} from "./records.js";

/*
 * Connecting (D-157), run only by `pnpm connect` on the owner's computer: the OAuth 2.0
 * authorization-code flow of an installed app with PKCE (S256) and a loopback redirect (RFC 8252),
 * asking exactly the scopes of the uses he picked. Bobby makes the OAuth client at Google or Intuit
 * himself and gives it in a file or the environment (invariant 12); he signs in and consents in his
 * own browser. The grant is stored encrypted; the connection is recorded connected and OFF.
 */

export interface ConnectRun {
	readonly name: ConnectionName;
	readonly uses: readonly string[];
	/** A PKCE pair and a state value, freshly random (src/adapters/oauth/pkce.ts). */
	readonly pkce: { readonly verifier: string; readonly challenge: string };
	readonly state: string;
	readonly start_loopback: StartLoopback;
	/** Shows the address to open (the terminal prints it). */
	readonly show: (url: string) => void;
	readonly environment?: "sandbox" | "production";
	/** Intuit needs the exact redirect it was given: a fixed port and the name "localhost". */
	readonly redirect_port?: number;
	readonly timeout_ms?: number;
}

export type ConnectOutcome =
	| {
			readonly ok: true;
			readonly row: ConnectionRow;
			readonly not_granted: readonly string[];
	  }
	| {
			readonly ok: false;
			readonly code:
				| "bad_uses"
				| "not_set_up"
				| "denied"
				| "timeout"
				| "no_company"
				| "exchange_failed"
				| "no_refresh_token"
				| "nothing_granted"
				/** Another program held the sign-in's lock too long (V-3): nothing was saved; connect again. */
				| "busy";
			readonly detail?: string;
	  };

export async function connect(
	deps: ServiceDeps,
	kit: ConnectionsKit,
	run: ConnectRun,
): Promise<ConnectOutcome> {
	const checked = checkUses(run.name, run.uses);
	if (!checked.ok)
		return { ok: false, code: "bad_uses", detail: checked.problem.code };
	const auth = authOf(kit, run.name);
	const client = auth.client();
	if (client === undefined) return { ok: false, code: "not_set_up" };
	const asked = scopesFor(run.name, checked.uses);
	const intuit = auth.provider.vendor === "intuit";
	const loop = await run.start_loopback({
		state: run.state,
		...(run.redirect_port === undefined ? {} : { port: run.redirect_port }),
		redirect_host: intuit ? "localhost" : "127.0.0.1",
		...(run.timeout_ms === undefined ? {} : { timeout_ms: run.timeout_ms }),
	});
	let back: Awaited<ReturnType<typeof loop.wait>>;
	try {
		run.show(
			auth.provider.authorizeUrl(client, {
				redirect_uri: loop.redirect_uri,
				scopes: asked,
				state: run.state,
				code_challenge: run.pkce.challenge,
			}),
		);
		back = await loop.wait();
	} finally {
		await loop.close();
	}
	if (!back.ok)
		return { ok: false, code: back.reason === "denied" ? "denied" : "timeout" };
	if (intuit && back.realm_id === null)
		return { ok: false, code: "no_company" };
	const answer = await auth.provider.exchange(client, {
		code: back.code,
		code_verifier: run.pkce.verifier,
		redirect_uri: loop.redirect_uri,
	});
	if (!answer.ok)
		return { ok: false, code: "exchange_failed", detail: answer.code };
	if (answer.refresh_token === null) {
		await auth.provider
			.revoke(client, answer.access_token)
			.catch(() => "failed");
		return { ok: false, code: "no_refresh_token" };
	}
	const refresh_token = answer.refresh_token;
	// Final check V-2 (D-168): for Gmail and Calendar, everything from here to the record runs under
	// the Google-wide lock, so a disconnect of the other one cannot judge this one "not connected"
	// and revoke the shared permission in between. Lock order as everywhere: google, then the
	// connection's own lock.
	const google = vendorOf(run.name) === "google";
	const underGoogle = <T>(work: () => Promise<T>): Promise<T> =>
		google ? kit.vault.exclusive(GOOGLE_LOCK, work) : work();
	try {
		return await underGoogle(() =>
			keep(deps, kit, run, {
				answer: {
					access_token: answer.access_token,
					refresh_token,
					expires_in: answer.expires_in,
					scopes: answer.scopes,
				},
				asked,
				checked_uses: checked.uses,
				realm: back.realm_id,
				intuit,
			}),
		);
	} catch (error) {
		if (isVaultBusy(error)) return { ok: false, code: "busy" };
		throw error;
	}
}

/** Checks what was granted, then saves the grant and records the connection (under the locks). */
async function keep(
	deps: ServiceDeps,
	kit: ConnectionsKit,
	run: ConnectRun,
	got: {
		readonly answer: {
			readonly access_token: string;
			readonly refresh_token: string;
			readonly expires_in: number | null;
			readonly scopes: readonly string[] | null;
		};
		readonly asked: readonly string[];
		readonly checked_uses: readonly string[];
		readonly realm: string | null;
		readonly intuit: boolean;
	},
): Promise<ConnectOutcome> {
	const { answer, asked, intuit, realm } = got;
	const auth = authOf(kit, run.name);
	const client = auth.client();
	if (client === undefined) return { ok: false, code: "not_set_up" };
	// Intuit does not list scopes in its answer: what was asked is what its one scope gives.
	const granted = answer.scopes ?? asked;
	const allowed = grantedUses(run.name, granted).filter((u) =>
		got.checked_uses.includes(u),
	);
	if (allowed.length === 0) {
		// Not when the other Google connection is on: Google's revocation ends the whole permission (F-5).
		if ((await googleSibling(deps, run.name)) === undefined)
			await auth.provider
				.revoke(client, answer.refresh_token)
				.catch(() => "failed");
		return { ok: false, code: "nothing_granted" };
	}
	const now = deps.clock.now().getTime();
	const grant: OAuthGrant = {
		refresh_token: answer.refresh_token,
		access_token: answer.access_token,
		access_expires_at:
			answer.expires_in === null ? null : now + answer.expires_in * 1000,
		scopes: [...granted].sort(),
		...(intuit && realm !== null
			? { realm_id: realm, environment: run.environment ?? "sandbox" }
			: {}),
	};
	// Under the connection's lock, so a refresh of the old grant cannot write over the new one (F-5).
	await kit.vault.exclusive(run.name, () => kit.vault.write(run.name, grant));
	const token: AccessToken = async () => answer.access_token;
	const { account, settings } = await firstLook(
		kit,
		run,
		token,
		realm,
		allowed,
	);
	const row = await recordConnected(deps, {
		name: run.name,
		account,
		granted_scopes: granted,
		asked_uses: allowed,
		settings,
	});
	return {
		ok: true,
		row,
		not_granted: got.checked_uses.filter((u) => !allowed.includes(u)),
	};
}

/** The account's name and sensible first settings; a failed look leaves them unknown, never fails the connect. */
async function firstLook(
	kit: ConnectionsKit,
	run: ConnectRun,
	token: AccessToken,
	realm: string | null,
	uses: readonly string[],
): Promise<{ account: string | null; settings: ConnectionSettings }> {
	try {
		if (run.name === "gmail") {
			const gmail = kit.gmail(token);
			const profile = await gmail.profile();
			// Review F-6 (D-161): never the whole inbox; the label named "Gandalf" when there is one.
			const label = await gandalfLabel(gmail);
			return {
				account: profile.ok ? profile.value.email : null,
				settings:
					label === undefined
						? {}
						: { gmail_label: label.id, gmail_label_name: label.name },
			};
		}
		if (run.name === "calendar") {
			const list = await kit.calendar(token).calendars();
			const primary = list.ok ? list.value.find((c) => c.primary) : undefined;
			return {
				account: primary?.name ?? null,
				settings:
					primary === undefined
						? {}
						: {
								...(uses.includes("busy_times")
									? { calendars: [primary.id] }
									: {}),
								...(uses.includes("write_visits") && primary.access === "owner"
									? {
											write_calendar: primary.id,
											write_calendar_name: primary.name,
										}
									: {}),
							},
			};
		}
		if (run.name === "google_business") {
			const found = await onlyLocation(kit, token);
			return {
				account: found?.account ?? null,
				settings:
					found === undefined
						? {}
						: {
								business_location: found.location.name,
								business_location_name: found.location.title,
							},
			};
		}
		const environment = run.environment ?? "sandbox";
		if (realm === null) return { account: null, settings: {} };
		const name = await kit
			.quickbooks(token, { realm_id: realm, environment })
			.companyName();
		return {
			account: name.ok ? name.value : null,
			settings: { realm_id: realm, environment },
		};
	} catch {
		return {
			account: null,
			settings:
				run.name === "quickbooks" && realm !== null
					? { realm_id: realm, environment: run.environment ?? "sandbox" }
					: {},
		};
	}
}

/**
 * The owner's business when his Google account manages exactly one (D-167): with several, none is
 * picked and nothing is read until he picks one (`pnpm connect locations`).
 */
async function onlyLocation(
	kit: ConnectionsKit,
	token: AccessToken,
): Promise<
	{ account: string; location: { name: string; title: string } } | undefined
> {
	const all = await allLocations(kit, token);
	const one = all.ok && all.value.length === 1 ? all.value[0] : undefined;
	return one === undefined ? undefined : { account: one.title, location: one };
}

/** Every business the owner's Google account manages, for him to pick from. */
export async function allLocations(
	kit: ConnectionsKit,
	token: AccessToken,
): Promise<
	| { ok: true; value: { name: string; title: string }[] }
	| { ok: false; code: ApiFailure }
> {
	const api = kit.business_profile(token);
	const accounts = await api.accounts();
	if (!accounts.ok) return accounts;
	const all: { name: string; title: string }[] = [];
	for (const account of accounts.value.slice(0, 10)) {
		const list = await api.locations(account.name);
		if (!list.ok) return list;
		for (const l of list.value)
			all.push({ name: `${account.name}/${l.name}`, title: l.title });
	}
	return { ok: true, value: all };
}

export const ALL_USES = (name: ConnectionName): string[] =>
	CATALOG[name].uses.map((u) => u.key);
