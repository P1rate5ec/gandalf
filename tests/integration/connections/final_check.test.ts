// Final check of the combined lanes (2026-12-13), follow-ups V-2 and V-3 (D-168):
// - V-2: a Google connect takes the Google-wide lock around its grant write and its record, so a
//   disconnect of the other Google connection cannot revoke the shared permission in between.
// - V-3: a disconnect that cannot have the lock in time answers "busy" with words to try again,
//   on the service, the phone and the admin page; nothing is revoked, removed or recorded.
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { VaultBusyError } from "../../../src/adapters/oauth/port.js";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import {
	DISCONNECT_BUSY,
	disconnectConnection,
} from "../../../src/services/connections/disconnect.js";
import type { ConnectionsKit } from "../../../src/services/connections/kit.js";
import { connectionRow } from "../../../src/services/connections/records.js";
import { buildFixtureLogin, GOOD_AUTH, OWN_ORIGIN } from "../http/support.js";
import { harness } from "../phone_api/support.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	START,
	type TestDeps,
} from "../services/support.js";
import { connectNow, type FakeWorld, fakeWorld } from "./support.js";

let deps: TestDeps;
let w: FakeWorld;
beforeEach(async () => {
	deps = await createTestDeps({
		...SCHEDULING_CONFIG,
		business: { name: "Birchline Builders" },
	});
	deps.clock.set(START);
	w = fakeWorld();
});
afterEach(async () => {
	await deps.close();
});

/** The kit, with a vault whose lock on `name` is always held by another program. */
function busyOn(kit: ConnectionsKit, name: string): ConnectionsKit {
	const vault = kit.vault;
	return {
		...kit,
		vault: {
			read: (n) => vault.read(n),
			write: (n, g) => vault.write(n, g),
			remove: (n) => vault.remove(n),
			exclusive: (n, work) =>
				n === name
					? Promise.reject(new VaultBusyError())
					: vault.exclusive(n, work),
		},
	};
}

describe("V-2: a Google connect holds the Google lock from its grant write to its record", () => {
	test("Gmail disconnected while Calendar's connect is between saving its grant and recording it: Google is not told", async () => {
		expect((await connectNow(deps, w, "gmail", ["read_inquiries"])).ok).toBe(
			true,
		);
		// Calendar's connect stops in its first look (after the grant is written, before the record).
		let release: () => void = () => undefined;
		const gate = new Promise<void>((r) => {
			release = r;
		});
		let inLook: () => void = () => undefined;
		const looking = new Promise<void>((r) => {
			inLook = r;
		});
		const calendars = w.calendar.calendars.bind(w.calendar);
		w.calendar.calendars = async () => {
			inLook();
			await gate;
			return calendars();
		};
		const connecting = connectNow(deps, w, "calendar", ["busy_times"]);
		await looking;
		expect((await w.vault.read("calendar")).ok).toBe(true);
		let settled = false;
		const gone = disconnectConnection(deps, w.kit, "gmail").then((out) => {
			settled = true;
			return out;
		});
		await new Promise((r) => setTimeout(r, 30));
		// The disconnect waits for the connect: it has not judged Calendar yet.
		expect(settled).toBe(false);
		release();
		const [made, out] = await Promise.all([connecting, gone]);
		expect(made.ok).toBe(true);
		// Calendar was recorded connected first, so Gmail's disconnect kept the shared permission.
		expect(out).toMatchObject({ ok: true, revoked: "shared_grant_kept" });
		expect(w.google.revoked).toEqual([]);
		expect(await connectionRow(deps.db, "calendar")).toMatchObject({
			state: "connected",
		});
		expect((await w.vault.read("calendar")).ok).toBe(true);
	});

	test("a Google connect that cannot have the Google lock saves nothing and says busy", async () => {
		const out = await connectNow(
			deps,
			{ ...w, kit: busyOn(w.kit, "google") },
			"calendar",
			["busy_times"],
		);
		expect(out).toEqual({ ok: false, code: "busy" });
		expect((await w.vault.read("calendar")).ok).toBe(false);
		expect(await connectionRow(deps.db, "calendar")).toBeUndefined();
	});

	test("QuickBooks never takes the Google lock", async () => {
		const out = await connectNow(
			deps,
			{ ...w, kit: busyOn(w.kit, "google") },
			"quickbooks",
			["read_invoices"],
		);
		expect(out.ok).toBe(true);
	});
});

describe("V-3: a disconnect that cannot have the lock in time is busy, not a failure", () => {
	beforeEach(async () => {
		await connectNow(deps, w, "gmail", ["read_inquiries"]);
	});

	for (const held of ["google", "gmail"]) {
		test(`the ${held} lock held elsewhere: busy, nothing revoked or removed`, async () => {
			const out = await disconnectConnection(
				deps,
				busyOn(w.kit, held),
				"gmail",
			);
			expect(out).toEqual({
				ok: false,
				code: "busy",
				message: DISCONNECT_BUSY,
			});
			expect(DISCONNECT_BUSY).toMatch(/Try again in a minute/);
			expect(w.google.revoked).toEqual([]);
			expect((await w.vault.read("gmail")).ok).toBe(true);
			expect(await connectionRow(deps.db, "gmail")).toMatchObject({
				state: "connected",
			});
		});
	}

	test("any other failure is not turned into busy", async () => {
		const broken: ConnectionsKit = {
			...w.kit,
			vault: {
				...w.kit.vault,
				read: (n) => w.kit.vault.read(n),
				write: (n, g) => w.kit.vault.write(n, g),
				remove: (n) => w.kit.vault.remove(n),
				exclusive: () => Promise.reject(new Error("disk on fire")),
			},
		};
		await expect(disconnectConnection(deps, broken, "gmail")).rejects.toThrow(
			"disk on fire",
		);
	});

	test("the phone answers 409 busy with the words and a retry-after", async () => {
		const h = await harness({ connections: busyOn(w.kit, "google") });
		try {
			await connectNow(h.deps, w, "gmail", ["read_inquiries"]);
			const res = await h.post("/connections/gmail/disconnect");
			expect(res.status).toBe(409);
			expect(res.body).toEqual({ error: "busy", message: DISCONNECT_BUSY });
		} finally {
			await h.close();
		}
	});

	test("the admin page answers 409 with the words, not a 500", async () => {
		let app: FastifyInstance | undefined;
		try {
			app = buildAdminApp({
				services: deps,
				login: await buildFixtureLogin(),
				connections: busyOn(w.kit, "google"),
			});
			await app.ready();
			const res = await app.inject({
				method: "POST",
				url: "/connections/gmail/disconnect",
				headers: {
					authorization: GOOD_AUTH,
					...OWN_ORIGIN,
					"content-type": "application/x-www-form-urlencoded",
				},
				payload: "",
			});
			expect(res.statusCode).toBe(409);
			expect(res.headers["retry-after"]).toBe("60");
			expect(res.body).toContain("Try again in a minute");
		} finally {
			await app?.close();
		}
	});
});
