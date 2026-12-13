import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import { waitingDrafts } from "../../../src/services/connections/drafts.js";
import { connectionRow } from "../../../src/services/connections/records.js";
import { syncConnection } from "../../../src/services/connections/sync.js";
import {
	connectNow,
	type FakeWorld,
	fakeWorld,
} from "../connections/support.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	START,
	type TestDeps,
} from "../services/support.js";
import {
	buildFixtureLogin,
	GOOD_AUTH,
	OWN_ORIGIN,
	XSS_SCRIPT,
} from "./support.js";

/* The desktop Connections page (D-157): the same list, switch, uses and disconnect as the phone. */

let deps: TestDeps;
let app: FastifyInstance;
let w: FakeWorld;

async function build(withKit = true) {
	app = buildAdminApp({
		services: deps,
		login: await buildFixtureLogin(),
		...(withKit ? { connections: w.kit } : {}),
	});
	await app.ready();
}
beforeEach(async () => {
	deps = await createTestDeps({
		...SCHEDULING_CONFIG,
		business: { name: "Birchline Builders" },
	});
	deps.clock.set(START);
	w = fakeWorld();
	await build();
});
afterEach(async () => {
	await app.close();
	await deps.close();
});

const get = (url: string) =>
	app.inject({ method: "GET", url, headers: { authorization: GOOD_AUTH } });
const post = (
	url: string,
	fields: Record<string, string> = {},
	headers: Record<string, string> = OWN_ORIGIN,
) =>
	app.inject({
		method: "POST",
		url,
		headers: {
			authorization: GOOD_AUTH,
			"content-type": "application/x-www-form-urlencoded",
			...headers,
		},
		payload: new URLSearchParams(fields).toString(),
	});

describe("the Connections page", () => {
	test("behind the login; lists the three, each with its command, and no token", async () => {
		expect(
			(await app.inject({ method: "GET", url: "/connections" })).statusCode,
		).toBe(401);
		await connectNow(deps, w, "gmail", ["read_inquiries", "draft_replies"]);
		const page = await get("/connections");
		expect(page.statusCode).toBe(200);
		expect(page.body).toContain("pnpm connect calendar");
		expect(page.body).toContain("Connected, off");
		expect(page.body).toContain("owner@example.test");
		expect(page.body).not.toMatch(/fake-(refresh|access)|test-client/);
		const settings = await get("/settings");
		expect(settings.body).toContain('href="/connections"');
	});

	test("switch on and off, uses by ticks, and a cross-site post is refused", async () => {
		await connectNow(deps, w, "gmail", ["read_inquiries", "draft_replies"]);
		expect(
			(await post("/connections/gmail/switch", { on: "on" }, {})).statusCode,
		).toBe(403);
		expect(
			(await post("/connections/gmail/switch", { on: "on" })).statusCode,
		).toBe(303);
		expect((await connectionRow(deps.db, "gmail"))?.switched_on).toBe(true);
		expect(
			(await post("/connections/gmail/uses", { use_read_inquiries: "on" }))
				.statusCode,
		).toBe(303);
		expect((await connectionRow(deps.db, "gmail"))?.uses).toEqual([
			"read_inquiries",
		]);
		expect(
			(await post("/connections/gmail/uses", { use_send_mail: "on" }))
				.statusCode,
		).toBe(422);
		expect((await post("/connections/gmail/uses", {})).statusCode).toBe(303);
		expect((await connectionRow(deps.db, "gmail"))?.switched_on).toBe(false);
		expect(
			(await post("/connections/gmail/switch", { on: "on" })).statusCode,
		).toBe(409);
		expect(
			(await post("/connections/nope/switch", { on: "on" })).statusCode,
		).toBe(404);
	});

	test("a draft's exact words, a yes by their hash into Gmail drafts, then disconnect", async () => {
		await connectNow(deps, w, "gmail", ["read_inquiries", "draft_replies"]);
		await post("/connections/gmail/switch", { on: "on" });
		w.gmail.add("Label_1", {
			id: "m1",
			thread_id: "t1",
			from: `"${XSS_SCRIPT}" <jane@example.test>`,
			subject: "Deck",
			message_id: "<m1@x>",
			references: null,
			received_at: START,
			text: "deck please",
		});
		await syncConnection(deps, w.kit, "gmail");
		const page = await get("/connections");
		expect(page.body).not.toContain(XSS_SCRIPT);
		const [draft] = await waitingDrafts(deps);
		if (draft === undefined) throw new Error("no draft");
		expect(
			(
				await post(`/connections/drafts/${draft.id}`, {
					answer: "approve",
					shown_sha256: "a".repeat(64),
				})
			).statusCode,
		).toBe(409);
		const yes = await post(`/connections/drafts/${draft.id}`, {
			answer: "approve",
			shown_sha256: draft.payload_sha256,
		});
		expect(yes.statusCode).toBe(200);
		expect(yes.body).toContain("Nothing was sent");
		expect(w.gmail.drafts).toHaveLength(1);
		const gone = await post("/connections/gmail/disconnect");
		expect(gone.statusCode).toBe(200);
		expect(gone.body).toContain("Disconnected");
		expect(w.google.revoked).toHaveLength(1);
	});

	// Review F-5 (2026-12-13, D-161): said plainly before the button is pressed.
	test("Gmail and Calendar say they share one Google permission; disconnecting one keeps the other working", async () => {
		await connectNow(deps, w, "gmail", ["read_inquiries"]);
		await connectNow(deps, w, "calendar", ["busy_times"]);
		const page = await get("/connections");
		expect(page.body).toContain(
			"Gmail and Google Calendar share one Google permission",
		);
		const gone = await post("/connections/gmail/disconnect");
		expect(gone.statusCode).toBe(200);
		expect(gone.body).toContain("same Google permission");
		expect(w.google.revoked).toEqual([]);
		expect((await connectionRow(deps.db, "calendar"))?.state).toBe("connected");
	});

	test("without the kit: shown and switched, never read or disconnected", async () => {
		await app.close();
		await build(false);
		await connectNow(deps, w, "calendar", ["busy_times"]);
		const page = await get("/connections");
		expect(page.body).toContain("cannot reach Google or QuickBooks");
		expect(
			(await post("/connections/calendar/switch", { on: "on" })).statusCode,
		).toBe(303);
		expect((await post("/connections/calendar/sync")).statusCode).toBe(503);
		expect((await post("/connections/calendar/disconnect")).statusCode).toBe(
			503,
		);
	});
});
