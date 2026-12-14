import {
	chmodSync,
	mkdtempSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { runConnect } from "../../../src/cli/connect.js";
import {
	googleClient,
	intuitClient,
} from "../../../src/cli/connections_kit.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	START,
	type TestDeps,
} from "../services/support.js";
import { browser, type FakeWorld, fakeWorld, random } from "./support.js";

let deps: TestDeps;
let w: FakeWorld;
let dir = "";
let out = "";
let err = "";

beforeEach(async () => {
	deps = await createTestDeps({
		...SCHEDULING_CONFIG,
		business: { name: "Birchline Builders" },
	});
	deps.clock.set(START);
	w = fakeWorld();
	dir = mkdtempSync(join(tmpdir(), "connect-cli-"));
	out = "";
	err = "";
});
afterEach(async () => {
	await deps.close();
	rmSync(dir, { recursive: true, force: true });
});

function run(
	argv: string[],
	env: Record<string, string> = {},
	vendor: "google" | "intuit" = "google",
) {
	const b = browser(w, vendor);
	return runConnect(argv, {
		deps,
		kit: w.kit,
		env: {
			CONNECTIONS_KEY_FILE: join(dir, "connections.key"),
			GOOGLE_OAUTH_CLIENT_ID: "test-client.apps.example.test",
			...env,
		},
		random,
		start_loopback: b.start,
		stdout: (t) => {
			out += t;
			// The address line: the owner opens it and says yes.
			if (t.startsWith("  https://")) b.show(t.trim());
		},
		stderr: (t) => {
			err += t;
		},
	});
}

describe("pnpm connect", () => {
	test("connect, status, on, narrow, label, sync, disconnect: and no token is ever printed", async () => {
		expect(await run(["gmail"])).toBe(0);
		expect(statSync(join(dir, "connections.key")).mode & 0o777).toBe(0o600);
		expect(out).toContain("Gmail is connected (owner@example.test) and OFF");
		out = "";
		expect(await run(["status"])).toBe(0);
		expect(out).toContain(
			"Gmail: off, owner@example.test, uses read_inquiries, draft_replies",
		);
		expect(out).toContain("Google Calendar: not connected");
		expect(await run(["on", "gmail"])).toBe(0);
		expect(await run(["uses", "gmail", "read_inquiries"])).toBe(0);
		expect(await run(["uses", "gmail", "send_mail"])).toBe(2);
		expect(await run(["label", "Gandalf"])).toBe(0);
		expect(out).toContain('only mail labelled "Gandalf" is read');
		expect(await run(["label", "Nope"])).toBe(1);
		expect(await run(["sync", "gmail"])).toBe(0);
		expect(out).toContain("Gmail: 0 new messages read.");
		expect(await run(["disconnect", "gmail"])).toBe(0);
		expect(out).toContain("Disconnected.");
		expect(await run(["disconnect", "gmail"])).toBe(1);
		for (const text of [out, err]) {
			expect(text).not.toMatch(/fake-(refresh|access|code)/);
		}
	});

	test("without his OAuth client nothing starts, and he is told how to make one", async () => {
		expect(await run(["gmail"], { GOOGLE_OAUTH_CLIENT_ID: "" })).toBe(1);
		expect(err).toContain("Desktop app client");
		expect(await run(["quickbooks"], {}, "intuit")).toBe(1);
		expect(err).toContain("developer.intuit.com");
		expect(w.google.asked).toEqual([]);
	});

	test("calendars: listed, picked; visits only to a calendar he owns", async () => {
		expect(await run(["calendar"])).toBe(0);
		out = "";
		expect(await run(["calendars"])).toBe(0);
		expect(out).toContain("primary-cal  Work (main) [busy times] [visits]");
		w.calendar.calendarList.push({
			id: "shared-cal",
			name: "Shared",
			primary: false,
			access: "reader",
		});
		expect(
			await run([
				"calendars",
				"primary-cal,family-cal",
				"--visits",
				"shared-cal",
			]),
		).toBe(1);
		expect(err).toContain("only be added to a calendar you own");
		expect(
			await run([
				"calendars",
				"primary-cal,family-cal",
				"--visits",
				"family-cal",
			]),
		).toBe(0);
		expect(await run(["calendars", "nope"])).toBe(1);
	});

	test("locations: Google reviews lists his businesses and picks one (D-167)", async () => {
		w.business.locationList.set("accounts/1001", [
			{ name: "locations/2002", title: "Birchline North" },
			{ name: "locations/2003", title: "Birchline South" },
		]);
		expect(await run(["google_business"])).toBe(0);
		expect(out).toContain("OFF");
		out = "";
		expect(await run(["locations"])).toBe(0);
		expect(out).toMatch(/accounts\/1001\/locations\/2002 .*Birchline North\n/);
		expect(out).not.toContain("[picked]");
		expect(await run(["locations", "accounts/1001/locations/9999"])).toBe(1);
		expect(err).toContain("there is no business");
		out = "";
		expect(await run(["locations", "accounts/1001/locations/2003"])).toBe(0);
		expect(out).toContain('the reviews of "Birchline South" are read');
		out = "";
		expect(await run(["locations"])).toBe(0);
		expect(out).toMatch(/locations\/2003 .*\[picked\]/);
		expect(out).not.toMatch(/token|ya29/i);
	});

	test("usage", async () => {
		expect(await run(["frobnicate"])).toBe(2);
		expect(err).toContain("pnpm connect status");
		// Re-review N-5 (D-163): since F-6 the default is the "Gandalf" label, or nothing is read.
		expect(err).not.toContain("default INBOX");
		expect(err).toContain(
			'default: a label named "Gandalf"; none means nothing is read',
		);
	});
});

describe("his OAuth client, from a file only he can read or the environment", () => {
	test("a Google Desktop client JSON at 0600; refused when others may read it", () => {
		const file = join(dir, "client.json");
		writeFileSync(
			file,
			JSON.stringify({
				installed: {
					client_id: "abc.apps.googleusercontent.com",
					client_secret: "made-up",
				},
			}),
			{ mode: 0o600 },
		);
		expect(googleClient({ GOOGLE_OAUTH_CLIENT_FILE: file })).toEqual({
			ok: true,
			client: {
				client_id: "abc.apps.googleusercontent.com",
				client_secret: "made-up",
			},
		});
		chmodSync(file, 0o644);
		expect(googleClient({ GOOGLE_OAUTH_CLIENT_FILE: file })).toEqual({
			ok: false,
			reason: "insecure_permissions",
		});
		expect(googleClient({})).toEqual({ ok: false, reason: "missing" });
		expect(googleClient({ GOOGLE_OAUTH_CLIENT_ID: "abcd.apps" })).toEqual({
			ok: true,
			client: { client_id: "abcd.apps", client_secret: null },
		});
	});
	test("QuickBooks needs its secret", () => {
		expect(intuitClient({ QUICKBOOKS_CLIENT_ID: "ABCDEF" })).toEqual({
			ok: false,
			reason: "invalid",
		});
		expect(
			intuitClient({
				QUICKBOOKS_CLIENT_ID: "ABCDEF",
				QUICKBOOKS_CLIENT_SECRET: "made-up",
			}).ok,
		).toBe(true);
	});
});
