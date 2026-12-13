import { randomBytes } from "node:crypto";
import {
	chmodSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { startLoopback } from "../../../src/adapters/oauth/loopback.js";
import {
	challengeOf,
	makePkce,
	makeState,
	sameState,
} from "../../../src/adapters/oauth/pkce.js";
import {
	GOOGLE_ENDPOINTS,
	HttpOAuthProvider,
	INTUIT_ENDPOINTS,
} from "../../../src/adapters/oauth/providers.js";
import {
	breakerName,
	breakStaleLock,
	ensureVaultKey,
	FileGrantVault,
	openGrant,
	readVaultKey,
	sealGrant,
} from "../../../src/adapters/oauth/vault_file.js";

const random = (n: number) => new Uint8Array(randomBytes(n));

describe("PKCE and state", () => {
	test("S256 of the RFC 7636 appendix B verifier", () => {
		expect(challengeOf("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
			"E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
		);
	});
	test("a fresh verifier is 43 unreserved characters and S256 only", () => {
		const pair = makePkce(random);
		expect(pair.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(pair.method).toBe("S256");
		expect(pair.challenge).toBe(challengeOf(pair.verifier));
		expect(makePkce(random).verifier).not.toBe(pair.verifier);
		expect(() => challengeOf("short")).toThrow();
		expect(() => makePkce(() => new Uint8Array(4))).toThrow();
	});
	test("state is compared whole", () => {
		const state = makeState(random);
		expect(sameState(state, state)).toBe(true);
		expect(sameState(state, `${state}x`)).toBe(false);
		expect(sameState(state, state.slice(1))).toBe(false);
		expect(sameState(state, null)).toBe(false);
	});
});

describe("the loopback listener", () => {
	test("a wrong state is refused and the wait goes on; the right one ends it", async () => {
		const loop = await startLoopback({ state: "the-state", timeout_ms: 5000 });
		expect(loop.redirect_uri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
		const wrong = await fetch(`${loop.redirect_uri}?state=other&code=abc`);
		expect(wrong.status).toBe(400);
		const body = await wrong.text();
		expect(body).not.toContain("abc");
		const elsewhere = await fetch(
			loop.redirect_uri.replace("/callback", "/x?state=the-state&code=abc"),
		);
		expect(elsewhere.status).toBe(404);
		const right = await fetch(
			`${loop.redirect_uri}?state=the-state&code=the-code`,
		);
		expect(right.status).toBe(200);
		expect(right.headers.get("content-security-policy")).toContain(
			"default-src 'none'",
		);
		expect(await loop.wait()).toEqual({
			ok: true,
			code: "the-code",
			realm_id: null,
		});
		await loop.close();
	});
	test("realmId is read for QuickBooks, and the redirect may say localhost", async () => {
		const loop = await startLoopback({
			state: "s",
			redirect_host: "localhost",
			timeout_ms: 5000,
		});
		expect(loop.redirect_uri).toMatch(/^http:\/\/localhost:\d+\/callback$/);
		const port = new URL(loop.redirect_uri).port;
		await fetch(
			`http://127.0.0.1:${port}/callback?state=s&code=c&realmId=9130`,
		);
		expect(await loop.wait()).toEqual({
			ok: true,
			code: "c",
			realm_id: "9130",
		});
		await loop.close();
	});
	test("a no in the browser is 'denied'; no answer is 'timeout'", async () => {
		const loop = await startLoopback({ state: "s", timeout_ms: 5000 });
		await fetch(`${loop.redirect_uri}?state=s&error=access_denied`);
		expect(await loop.wait()).toEqual({ ok: false, reason: "denied" });
		await loop.close();
		const slow = await startLoopback({ state: "s", timeout_ms: 30 });
		expect(await slow.wait()).toEqual({ ok: false, reason: "timeout" });
		await slow.close();
	});
});

describe("the encrypted vault", () => {
	let dir = "";
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "vault-"));
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));
	const grant = {
		refresh_token: "refresh-word-123",
		access_token: "access-word-456",
		access_expires_at: 1,
		scopes: ["a"],
	};

	test("the key is made 0600 once, and grants are stored 0600 without the token in plain text", async () => {
		const key_path = join(dir, "k", "connections.key");
		expect(readVaultKey(key_path)).toEqual({ ok: false, reason: "missing" });
		const made = ensureVaultKey(key_path, random);
		expect(made.ok).toBe(true);
		expect(statSync(key_path).mode & 0o777).toBe(0o600);
		const again = ensureVaultKey(key_path, random);
		expect(again).toEqual(made);
		const vault = new FileGrantVault({ dir: join(dir, "g"), key_path, random });
		expect(await vault.read("gmail")).toEqual({ ok: false, reason: "missing" });
		await vault.write("gmail", grant);
		const file = join(dir, "g", "gmail.grant");
		expect(statSync(file).mode & 0o777).toBe(0o600);
		const text = readFileSync(file, "utf8");
		expect(text).not.toContain("refresh-word");
		expect(text).not.toContain("access-word");
		expect(await vault.read("gmail")).toEqual({ ok: true, grant });
		expect(await vault.remove("gmail")).toBe(true);
		expect(await vault.remove("gmail")).toBe(false);
	});

	test("a key others may read is refused; a changed or renamed grant is refused", async () => {
		const key_path = join(dir, "connections.key");
		ensureVaultKey(key_path, random);
		const vault = new FileGrantVault({ dir, key_path, random });
		await vault.write("gmail", grant);
		const sealed = readFileSync(join(dir, "gmail.grant"), "utf8");
		// Renamed into another connection: the associated data no longer matches.
		writeFileSync(join(dir, "calendar.grant"), sealed, { mode: 0o600 });
		expect(await vault.read("calendar")).toEqual({
			ok: false,
			reason: "tampered",
		});
		const parsed = JSON.parse(sealed);
		parsed.data = Buffer.from("x".repeat(40)).toString("base64");
		writeFileSync(join(dir, "gmail.grant"), JSON.stringify(parsed), {
			mode: 0o600,
		});
		expect(await vault.read("gmail")).toEqual({
			ok: false,
			reason: "tampered",
		});
		chmodSync(key_path, 0o644);
		expect(await vault.read("gmail")).toEqual({
			ok: false,
			reason: "insecure_permissions",
		});
		await expect(vault.write("gmail", grant)).rejects.toThrow(
			/key cannot be used/,
		);
	});

	test("without a key there is nothing to read, and the vault never makes one itself", async () => {
		const vault = new FileGrantVault({
			dir,
			key_path: join(dir, "none.key"),
			random,
		});
		expect(await vault.read("gmail")).toEqual({ ok: false, reason: "no_key" });
		await expect(vault.write("gmail", grant)).rejects.toThrow();
		expect(() => readFileSync(join(dir, "none.key"))).toThrow();
	});

	// Review F-5 (2026-12-13, D-161): the phone API, the admin pages and `pnpm connect` are separate
	// processes, each with its own vault object; one lock file per connection serializes them.
	test("exclusive: two vaults on one folder take turns, and the lock is gone after, even on a throw", async () => {
		const key_path = join(dir, "connections.key");
		ensureVaultKey(key_path, random);
		const a = new FileGrantVault({ dir, key_path, random });
		const b = new FileGrantVault({ dir, key_path, random });
		const order: string[] = [];
		const slow = (who: string) => async () => {
			order.push(`${who} in`);
			await new Promise((r) => setTimeout(r, 60));
			order.push(`${who} out`);
			return who;
		};
		const [x, y] = await Promise.all([
			a.exclusive("gmail", slow("a")),
			b.exclusive("gmail", slow("b")),
		]);
		expect([x, y]).toEqual(["a", "b"]);
		expect(order).toEqual(["a in", "a out", "b in", "b out"]);
		expect(() => statSync(join(dir, "gmail.lock"))).toThrow();
		// Another connection is not held up by this one's lock.
		await a.exclusive("gmail", async () => {
			expect(await b.exclusive("calendar", async () => "free")).toBe("free");
			expect(statSync(join(dir, "gmail.lock")).mode & 0o777).toBe(0o600);
		});
		await expect(
			a.exclusive("gmail", async () => {
				throw new Error("boom");
			}),
		).rejects.toThrow("boom");
		expect(() => statSync(join(dir, "gmail.lock"))).toThrow();
	});

	test("exclusive: a lock left by a process that died, or older than the stale age, is taken over; a live one makes it wait, then refuse", async () => {
		const key_path = join(dir, "connections.key");
		ensureVaultKey(key_path, random);
		const lock = join(dir, "gmail.lock");
		// A pid that is not running (beyond the usual pid range).
		writeFileSync(lock, `999999999\ndead-one\n${Date.now()}\n`, {
			mode: 0o600,
		});
		const vault = new FileGrantVault({
			dir,
			key_path,
			random,
			lock_wait_ms: 300,
			lock_stale_ms: 60_000,
		});
		expect(await vault.exclusive("gmail", async () => "took over")).toBe(
			"took over",
		);
		// This very process holds it, freshly: wait, then refuse in plain words.
		writeFileSync(lock, `${process.pid}\nlive-one\n${Date.now()}\n`, {
			mode: 0o600,
		});
		await expect(vault.exclusive("gmail", async () => "no")).rejects.toThrow(
			/busy/,
		);
		expect(readFileSync(lock, "utf8")).toContain("live-one");
		// The same lock, older than the stale age: taken over.
		const old = new FileGrantVault({
			dir,
			key_path,
			random,
			lock_wait_ms: 300,
			lock_stale_ms: 0,
		});
		expect(await old.exclusive("gmail", async () => "stale")).toBe("stale");
		expect(() => statSync(lock)).toThrow();
	});

	// Re-review N-2 (2026-12-13, D-163): moving a stale lock aside and putting it back left the lock
	// path free for a moment, so in a three-way race two holders could get in. A stale lock is now
	// removed only by the one waiter that made the breaker file named for exactly that lock, and
	// only after it reads that the lock is still the one judged; nothing is ever renamed.
	test("exclusive: a stale lock is broken only under the breaker file named for it; while another breaker is at work, nobody takes it", async () => {
		const key_path = join(dir, "connections.key");
		ensureVaultKey(key_path, random);
		const lock = join(dir, "gmail.lock");
		const dead = `999999999\ndead-one\n${Date.now()}\n`;
		writeFileSync(lock, dead, { mode: 0o600 });
		// Another waiter (this very process, so alive) is breaking it right now.
		const breaker = breakerName(lock, dead);
		writeFileSync(breaker, `${process.pid}\nother-breaker\n${Date.now()}\n`, {
			mode: 0o600,
		});
		const vault = new FileGrantVault({
			dir,
			key_path,
			random,
			lock_wait_ms: 300,
			lock_stale_ms: 60_000,
		});
		await expect(vault.exclusive("gmail", async () => "no")).rejects.toThrow(
			/busy/,
		);
		expect(readFileSync(lock, "utf8")).toBe(dead);
		// That breaker died before it finished: it is passed over, and the lock is taken.
		writeFileSync(breaker, `999999998\nother-breaker\n${Date.now()}\n`, {
			mode: 0o600,
		});
		expect(await vault.exclusive("gmail", async () => "taken")).toBe("taken");
		// Nothing is left behind: no lock, no breaker files, nothing moved aside.
		expect(readdirSync(dir).filter((f) => f.startsWith("gmail."))).toEqual([]);
	});

	test("breakStaleLock: a lock that changed after it was judged stale is never moved or removed", () => {
		const lock = join(dir, "gmail.lock");
		const judged = `999999999\ndead-one\n${Date.now()}\n`;
		// Between the judging and the break, another waiter broke it and a live holder took the place.
		const live = `${process.pid}\nlive-one\n${Date.now()}\n`;
		writeFileSync(lock, live, { mode: 0o600 });
		const inode = statSync(lock).ino;
		expect(breakStaleLock(lock, judged, 60_000, "me")).toBe("changed");
		expect(readFileSync(lock, "utf8")).toBe(live);
		expect(statSync(lock).ino).toBe(inode);
		expect(readdirSync(dir).filter((f) => f.startsWith("gmail."))).toEqual([
			"gmail.lock",
		]);
		// The judged lock itself, still there: removed, and its breaker file with it.
		writeFileSync(lock, judged, { mode: 0o600 });
		expect(breakStaleLock(lock, judged, 60_000, "me")).toBe("broken");
		expect(readdirSync(dir).filter((f) => f.startsWith("gmail."))).toEqual([]);
	});

	test("exclusive: a lock or breaker file still empty (its maker is between making and writing it) is judged by its age, never as dead", async () => {
		const key_path = join(dir, "connections.key");
		ensureVaultKey(key_path, random);
		const lock = join(dir, "gmail.lock");
		writeFileSync(lock, "", { mode: 0o600 });
		const vault = new FileGrantVault({
			dir,
			key_path,
			random,
			lock_wait_ms: 300,
			lock_stale_ms: 60_000,
		});
		await expect(vault.exclusive("gmail", async () => "no")).rejects.toThrow(
			/busy/,
		);
		expect(readFileSync(lock, "utf8")).toBe("");
		// A dead lock whose breaker file is still empty: that breaker is at work, so nobody else breaks.
		const dead = `999999999\ndead-one\n${Date.now()}\n`;
		writeFileSync(lock, dead, { mode: 0o600 });
		writeFileSync(breakerName(lock, dead), "", { mode: 0o600 });
		await expect(vault.exclusive("gmail", async () => "no")).rejects.toThrow(
			/busy/,
		);
		expect(readFileSync(lock, "utf8")).toBe(dead);
	});

	test("exclusive: a dead-looking pid on another computer or in another container is not taken over until the stale age", async () => {
		const key_path = join(dir, "connections.key");
		ensureVaultKey(key_path, random);
		const lock = join(dir, "gmail.lock");
		const elsewhere = `999999999\nfar-one\n${Date.now()}\nnot-${hostname()}|pid:[1]\n`;
		writeFileSync(lock, elsewhere, { mode: 0o600 });
		const vault = new FileGrantVault({
			dir,
			key_path,
			random,
			lock_wait_ms: 300,
			lock_stale_ms: 60_000,
		});
		await expect(vault.exclusive("gmail", async () => "no")).rejects.toThrow(
			/busy/,
		);
		expect(readFileSync(lock, "utf8")).toBe(elsewhere);
		const old = new FileGrantVault({
			dir,
			key_path,
			random,
			lock_wait_ms: 300,
			lock_stale_ms: 0,
		});
		expect(await old.exclusive("gmail", async () => "stale")).toBe("stale");
	});

	test("seal and open are bound to the key", () => {
		const k1 = random(32);
		const k2 = random(32);
		const sealed = sealGrant(k1, "quickbooks", grant, random);
		expect(openGrant(k1, "quickbooks", sealed)).toEqual(grant);
		expect(openGrant(k2, "quickbooks", sealed)).toBeUndefined();
	});
});

/** A fetch that records each request and answers from a table. */
function recorder(
	answer: (url: string, init: RequestInit) => { status: number; body: unknown },
) {
	const seen: { url: string; init: RequestInit }[] = [];
	const impl = (async (url: string | URL | Request, init?: RequestInit) => {
		const u = String(url);
		seen.push({ url: u, init: init ?? {} });
		const a = answer(u, init ?? {});
		return new Response(a.body === null ? "" : JSON.stringify(a.body), {
			status: a.status,
		});
	}) as typeof fetch;
	return { seen, impl };
}

describe("the authorization servers", () => {
	const google = {
		client_id: "cid.apps.googleusercontent.com",
		client_secret: null,
	};
	const intuit = { client_id: "ABcid", client_secret: "made-up-secret" };

	test("Google: the authorize address asks S256 PKCE, offline, the scopes and the state", () => {
		const p = new HttpOAuthProvider("google", GOOGLE_ENDPOINTS);
		const url = new URL(
			p.authorizeUrl(google, {
				redirect_uri: "http://127.0.0.1:5000/callback",
				scopes: ["s1", "s2"],
				state: "st",
				code_challenge: "ch",
			}),
		);
		expect(url.origin + url.pathname).toBe(
			"https://accounts.google.com/o/oauth2/v2/auth",
		);
		expect(Object.fromEntries(url.searchParams)).toEqual({
			client_id: google.client_id,
			redirect_uri: "http://127.0.0.1:5000/callback",
			response_type: "code",
			scope: "s1 s2",
			state: "st",
			code_challenge: "ch",
			code_challenge_method: "S256",
			access_type: "offline",
			prompt: "consent",
		});
	});

	test("Google: the exchange sends the verifier in the form, no secret when there is none", async () => {
		const r = recorder(() => ({
			status: 200,
			body: {
				access_token: "a",
				expires_in: 3599,
				refresh_token: "r",
				scope: "s1 s2",
			},
		}));
		const p = new HttpOAuthProvider("google", GOOGLE_ENDPOINTS, r.impl);
		const answer = await p.exchange(google, {
			code: "c",
			code_verifier: "v",
			redirect_uri: "http://127.0.0.1:1/callback",
		});
		expect(answer).toEqual({
			ok: true,
			access_token: "a",
			expires_in: 3599,
			refresh_token: "r",
			scopes: ["s1", "s2"],
		});
		expect(r.seen[0]?.url).toBe("https://oauth2.googleapis.com/token");
		const form = Object.fromEntries(
			new URLSearchParams(String(r.seen[0]?.init.body)),
		);
		expect(form).toEqual({
			grant_type: "authorization_code",
			code: "c",
			code_verifier: "v",
			redirect_uri: "http://127.0.0.1:1/callback",
			client_id: google.client_id,
		});
	});

	test("invalid_grant, other refusals and an unreachable server are told apart", async () => {
		const bad = new HttpOAuthProvider(
			"google",
			GOOGLE_ENDPOINTS,
			recorder(() => ({ status: 400, body: { error: "invalid_grant" } })).impl,
		);
		expect(await bad.refresh(google, "r")).toEqual({
			ok: false,
			code: "invalid_grant",
		});
		const client = new HttpOAuthProvider(
			"google",
			GOOGLE_ENDPOINTS,
			recorder(() => ({ status: 401, body: { error: "invalid_client" } })).impl,
		);
		expect(await client.refresh(google, "r")).toEqual({
			ok: false,
			code: "refused",
		});
		const down = new HttpOAuthProvider(
			"google",
			GOOGLE_ENDPOINTS,
			(async () => {
				throw new TypeError("fetch failed");
			}) as typeof fetch,
		);
		expect(await down.refresh(google, "r")).toEqual({
			ok: false,
			code: "unreachable",
		});
		const empty = new HttpOAuthProvider(
			"google",
			GOOGLE_ENDPOINTS,
			recorder(() => ({ status: 200, body: {} })).impl,
		);
		expect(await empty.refresh(google, "r")).toEqual({
			ok: false,
			code: "bad_answer",
		});
	});

	test("Intuit: HTTP Basic client authentication; revoke is JSON", async () => {
		const r = recorder((url) =>
			url.includes("revoke")
				? { status: 200, body: null }
				: {
						status: 200,
						body: { access_token: "a", expires_in: 3600, refresh_token: "r2" },
					},
		);
		const p = new HttpOAuthProvider("intuit", INTUIT_ENDPOINTS, r.impl);
		const got = await p.refresh(intuit, "r1");
		expect(got).toMatchObject({ ok: true, refresh_token: "r2", scopes: null });
		const headers = r.seen[0]?.init.headers as Record<string, string>;
		expect(headers.authorization).toBe(
			`Basic ${Buffer.from("ABcid:made-up-secret").toString("base64")}`,
		);
		expect(String(r.seen[0]?.init.body)).not.toContain("made-up-secret");
		expect(await p.revoke(intuit, "r2")).toBe("revoked");
		expect(r.seen[1]?.url).toBe(
			"https://developer.api.intuit.com/v2/oauth2/tokens/revoke",
		);
		expect(JSON.parse(String(r.seen[1]?.init.body))).toEqual({ token: "r2" });
		expect(
			new URL(
				p.authorizeUrl(intuit, {
					redirect_uri: "http://localhost:8765/callback",
					scopes: ["com.intuit.quickbooks.accounting"],
					state: "s",
					code_challenge: "c",
				}),
			).origin,
		).toBe("https://appcenter.intuit.com");
	});

	test("Google revoke: a token it no longer knows is 'already gone'", async () => {
		const p = new HttpOAuthProvider(
			"google",
			GOOGLE_ENDPOINTS,
			recorder(() => ({ status: 400, body: { error: "invalid_token" } })).impl,
		);
		expect(await p.revoke(google, "t")).toBe("already_gone");
		const r = recorder(() => ({ status: 200, body: null }));
		const ok = new HttpOAuthProvider("google", GOOGLE_ENDPOINTS, r.impl);
		expect(await ok.revoke(google, "t")).toBe("revoked");
		expect(String(r.seen[0]?.init.body)).toBe("token=t");
	});
});
