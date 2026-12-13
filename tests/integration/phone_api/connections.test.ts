// The "connections" section of the phone API (D-157): list, switch, uses, sync, disconnect, QuickBooks
// invoices, and connection drafts in the one approvals list, decided by the hash of what was shown.
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { switchConnection } from "../../../src/services/connections/records.js";
import {
	connectNow,
	type FakeWorld,
	fakeWorld,
} from "../connections/support.js";
import { START } from "../services/support.js";
import { type Harness, harness } from "./support.js";

let h: Harness;
let w: FakeWorld;
beforeEach(async () => {
	w = fakeWorld();
	h = await harness({ connections: w.kit });
	h.deps.clock.set(START);
});
afterEach(async () => {
	await h.close();
});

const sha = (text: string) =>
	createHash("sha256").update(text, "utf8").digest("hex");

describe("GET /connections", () => {
	test("four connections (Google reviews since D-167), none connected, each with the command to connect on the computer", async () => {
		const res = await h.get("/connections");
		expect(res.status).toBe(200);
		expect(res.body.can_reach_providers).toBe(true);
		expect(res.body.how_to_connect).toContain("on the computer");
		expect(
			res.body.connections.map(
				(c: { name: string; state: string; connect_command: string }) => [
					c.name,
					c.state,
					c.connect_command,
				],
			),
		).toEqual([
			["gmail", "not_connected", "pnpm connect gmail"],
			["calendar", "not_connected", "pnpm connect calendar"],
			["quickbooks", "not_connected", "pnpm connect quickbooks"],
			["google_business", "not_connected", "pnpm connect google_business"],
		]);
		const gmail = res.body.connections[0];
		expect(
			gmail.uses.map((u: { key: string; on: boolean; granted: boolean }) => [
				u.key,
				u.on,
				u.granted,
			]),
		).toEqual([
			["read_inquiries", false, false],
			["draft_replies", false, false],
		]);
		expect(gmail.last_sync).toBe("never");
	});

	test("after connecting: off, its account and scopes; never a token", async () => {
		await connectNow(h.deps, w, "gmail", ["read_inquiries", "draft_replies"]);
		const res = await h.get("/connections");
		const gmail = res.body.connections[0];
		expect(gmail).toMatchObject({
			state: "off",
			account: "owner@example.test",
			settings: { gmail_label: "Gandalf" },
		});
		expect(gmail.scopes).toEqual([
			"https://www.googleapis.com/auth/gmail.compose",
			"https://www.googleapis.com/auth/gmail.readonly",
		]);
		expect(JSON.stringify(res.body)).not.toMatch(
			/fake-(refresh|access)|client_secret|test-client/,
		);
	});
});

describe("switch, uses, sync, disconnect", () => {
	test("on, narrowed, read now, then disconnected and revoked", async () => {
		expect(
			(await h.post("/connections/gmail/switch", { on: true })).status,
		).toBe(409);
		await connectNow(h.deps, w, "gmail", ["read_inquiries", "draft_replies"]);
		const on = await h.post("/connections/gmail/switch", { on: true });
		expect(on.status).toBe(200);
		expect(on.body.state).toBe("on");
		const narrowed = await h.post("/connections/gmail/uses", {
			uses: ["read_inquiries"],
		});
		expect(narrowed.body.uses.map((u: { on: boolean }) => u.on)).toEqual([
			true,
			false,
		]);
		expect(
			(await h.post("/connections/gmail/uses", { uses: ["send_mail"] })).status,
		).toBe(422);
		expect(
			(await h.post("/connections/gmail/uses", { uses: "read_inquiries" }))
				.status,
		).toBe(400);
		const read = await h.post("/connections/gmail/sync");
		expect(read.status).toBe(200);
		expect(read.body).toMatchObject({
			outcome: "ok",
			connection: { last_sync: "ok" },
		});
		const gone = await h.post("/connections/gmail/disconnect");
		expect(gone.body).toMatchObject({ disconnected: true, revoked: "revoked" });
		expect((await h.get("/connections")).body.connections[0].state).toBe(
			"not_connected",
		);
		expect((await h.post("/connections/gmail/disconnect")).status).toBe(409);
		expect(
			(await h.post("/connections/nope/switch", { on: true })).status,
		).toBe(404);
		expect(
			(await h.post("/connections/gmail/switch", { on: "yes" })).status,
		).toBe(400);
	});

	test("a phone server without the kit lists and switches, but neither reads nor disconnects", async () => {
		const bare = await harness();
		try {
			await connectNow(bare.deps, w, "calendar", ["busy_times"]);
			expect((await bare.get("/connections")).body.can_reach_providers).toBe(
				false,
			);
			expect(
				(await bare.post("/connections/calendar/switch", { on: true })).status,
			).toBe(200);
			expect((await bare.post("/connections/calendar/sync")).status).toBe(503);
			expect((await bare.post("/connections/calendar/disconnect")).status).toBe(
				503,
			);
		} finally {
			await bare.close();
		}
	});

	test("every route needs the paired phone's token", async () => {
		const res = await h.app.inject({ method: "GET", url: "/m/v1/connections" });
		expect(res.statusCode).toBe(401);
	});
});

describe("QuickBooks invoices and connection drafts in Approve", () => {
	test("open invoices as Money; an overdue reminder waits in /approvals and a yes makes a Gmail draft only", async () => {
		w.quickbooks.invoices = [
			{
				id: "130",
				number: "1042",
				customer_name: "Acme Ltd",
				customer_email: "ap@acme.test",
				txn_on: null,
				due_on: "2029-12-01",
				total: 1500,
				balance: 1234.5,
				currency: "CAD",
			},
		];
		await connectNow(h.deps, w, "quickbooks", [
			"read_invoices",
			"draft_reminders",
		]);
		await connectNow(h.deps, w, "gmail", ["draft_replies"]);
		await switchConnection(h.deps, "quickbooks", true);
		await switchConnection(h.deps, "gmail", true);
		await h.post("/connections/quickbooks/sync");
		const invoices = await h.get("/connections/quickbooks/invoices");
		expect(invoices.body.invoices).toEqual([
			{
				id: expect.any(String),
				number: "1042",
				customer: "Acme Ltd",
				balance: { minor: 123450, currency: "CAD" },
				total: { minor: 150000, currency: "CAD" },
				due_on: "2029-12-01",
				overdue: true,
			},
		]);
		const list = await h.get("/approvals");
		const item = list.body.approvals.find(
			(a: { kind: string }) => a.kind === "connection",
		);
		expect(item).toMatchObject({
			title: "Put this reminder in your Gmail drafts?",
			money: { minor: 123450, currency: "CAD" },
			needs_face_id: true,
		});
		expect(item.payload_sha256).toBe(sha(item.payload));
		expect(
			(
				await h.post(`/approvals/${item.id}`, {
					answer: "approve",
					shown_sha256: sha("other"),
				})
			).body,
		).toEqual({ outcome: "changed" });
		expect(w.gmail.drafts).toEqual([]);
		expect(
			(
				await h.post(`/approvals/${item.id}`, {
					answer: "approve",
					shown_sha256: item.payload_sha256,
				})
			).body,
		).toEqual({ outcome: "approved" });
		expect(w.gmail.drafts).toHaveLength(1);
		expect(w.gmail.calls).not.toContain("send");
		expect(
			(
				await h.post(`/approvals/${item.id}`, {
					answer: "approve",
					shown_sha256: item.payload_sha256,
				})
			).status,
		).toBe(409);
		const today = await h.get("/today");
		expect(today.status).toBe(200);
	});
});
