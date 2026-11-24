/**
 * An emergency queues one owner alert beside the urgent task, whoever noticed it: the code's
 * lexicon, the model's report, or a request with a danger in it. It is queued, never sent; the
 * owner acknowledges it on this machine, which closes nothing else.
 */
import { afterEach, describe, expect, test } from "vitest";
import { runOwnerAlerts } from "../../../src/cli/owner_alerts.js";
import { ownerAlerts, tasks } from "../../../src/db/schema.js";
import {
	acknowledgeOwnerAlert,
	listOwnerAlerts,
} from "../../../src/services/owner/owner_alerts.js";
import { collect, openSession } from "../../unit/receptionist/support.js";
import { CallHarness } from "../tools/harness.js";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
	for (const close of closers.splice(0)) await close();
});

async function harness(): Promise<CallHarness> {
	const h = await CallHarness.open();
	closers.push(() => h.deps.close());
	return h;
}

describe("the alert record", () => {
	test("the model's report queues one alert linked to the call and the urgent task", async () => {
		const h = await harness();
		await h.tool("report_urgent_situation", { summary: "Gas smell." });
		await h.tool("report_urgent_situation", { summary: "Still there." });
		const rows = await h.deps.db.select().from(ownerAlerts);
		const [task] = await h.deps.db.select().from(tasks);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			kind: "emergency",
			status: "queued",
			callId: h.callId,
			taskId: task?.id,
			acknowledgedAt: null,
			acknowledgedBy: null,
		});
		const queued = (await h.auditActions()).filter(
			(a) => a === "owner_alert_queued",
		);
		expect(queued).toHaveLength(1);
		// No caller words in it: the task holds them.
		expect(JSON.stringify(rows)).not.toContain("Gas");
	});

	test("a request recorded with danger queues it too; a normal one does not", async () => {
		const h = await harness();
		const base = { reference: "none", summary: "Railing came away." };
		await h.tool("record_request", {
			...base,
			kind: "complaint",
			urgency: "soon",
		});
		expect(await h.deps.db.select().from(ownerAlerts)).toEqual([]);
		await h.tool("record_request", {
			...base,
			kind: "defect_or_warranty",
			urgency: "danger",
		});
		expect(await h.deps.db.select().from(ownerAlerts)).toHaveLength(1);
	});

	test("the code's own lexicon queues it on a real call, with no model call", async () => {
		const s = await openSession({});
		closers.push(() => s.close());
		await collect(s.session.greet());
		await collect(
			s.session.handleInput({ kind: "speech", text: "I smell gas in here" }),
		);
		expect(s.scripted.requests).toHaveLength(0);
		const rows = await s.db.select().from(ownerAlerts);
		expect(rows.map((r) => [r.kind, r.status, r.callId])).toEqual([
			["emergency", "queued", s.session.callId],
		]);
	});

	test("with the urgent task turned off in configuration there is no alert either", async () => {
		const s = await openSession({
			config: { emergency: { notify_task: false } },
		});
		closers.push(() => s.close());
		await collect(s.session.greet());
		await collect(
			s.session.handleInput({ kind: "speech", text: "I smell gas in here" }),
		);
		expect(await s.db.select().from(ownerAlerts)).toEqual([]);
	});

	test("the database refuses a sent alert nobody sent, and half an acknowledgement", async () => {
		const h = await harness();
		await h.tool("report_urgent_situation", { summary: "Gas smell." });
		const db = h.deps.db;
		await expect(
			db.update(ownerAlerts).set({ status: "read" as never }),
		).rejects.toThrow();
		await expect(
			db.update(ownerAlerts).set({ acknowledgedBy: "x" }),
		).rejects.toThrow();
		await expect(
			db.update(ownerAlerts).set({ kind: "gossip" as never }),
		).rejects.toThrow();
	});
});

describe("acknowledgement", () => {
	test("is recorded once, by name, and leaves the urgent task open and the alert queued", async () => {
		const h = await harness();
		await h.tool("report_urgent_situation", { summary: "Gas smell." });
		const [alert] = await listOwnerAlerts(h.deps, { unacknowledged: true });
		if (alert === undefined) throw new Error("no alert");
		const done = await acknowledgeOwnerAlert(h.deps, {
			alert_id: alert.id,
			by: "Nick",
		});
		expect(done).toEqual({ ok: true, value: { first: true } });
		expect(
			await acknowledgeOwnerAlert(h.deps, { alert_id: alert.id, by: "Other" }),
		).toEqual({ ok: true, value: { first: false } });
		const [row] = await h.deps.db.select().from(ownerAlerts);
		expect(row).toMatchObject({ status: "queued", acknowledgedBy: "Nick" });
		expect(row?.acknowledgedAt).toEqual(h.deps.clock.now());
		expect((await h.tasks())[0]?.status).toBe("open");
		expect(await listOwnerAlerts(h.deps, { unacknowledged: true })).toEqual([]);
		expect(await listOwnerAlerts(h.deps, {})).toHaveLength(1);
		expect(
			(await h.auditActions()).filter((a) => a === "owner_alert_acknowledged"),
		).toHaveLength(1);
	});

	test("an unknown or malformed id, or no name, changes nothing", async () => {
		const h = await harness();
		await h.tool("report_urgent_situation", { summary: "Gas smell." });
		const [alert] = await listOwnerAlerts(h.deps, {});
		for (const input of [
			{ alert_id: "nope", by: "Nick" },
			{ alert_id: "00000000-0000-4000-8000-00000000ffff", by: "Nick" },
			{ alert_id: String(alert?.id), by: "  " },
		])
			expect((await acknowledgeOwnerAlert(h.deps, input)).ok).toBe(false);
		expect(
			await listOwnerAlerts(h.deps, { unacknowledged: true }),
		).toHaveLength(1);
	});
});

describe("pnpm alerts", () => {
	async function run(h: CallHarness, argv: string[]) {
		const out: string[] = [];
		const err: string[] = [];
		const code = await runOwnerAlerts(argv, {
			deps: h.deps,
			stdout: (t) => out.push(t),
			stderr: (t) => err.push(t),
		});
		return { code, out: out.join(""), err: err.join("") };
	}

	test("lists what is waiting without the caller's words, acknowledges, and refuses bad use", async () => {
		const h = await harness();
		expect((await run(h, [])).out).toContain("No alerts waiting.");
		await h.tool("report_urgent_situation", { summary: "Gas smell." });
		const listed = await run(h, []);
		const [alert] = await listOwnerAlerts(h.deps, {});
		expect(listed.code).toBe(0);
		expect(listed.out).toContain(String(alert?.id));
		expect(listed.out).toContain("emergency");
		expect(listed.out).not.toContain("Gas");
		expect((await run(h, ["--ack", String(alert?.id)])).code).toBe(2);
		expect((await run(h, ["--ack", "nope", "--by", "Nick"])).code).toBe(1);
		const acked = await run(h, ["--ack", String(alert?.id), "--by", "Nick"]);
		expect(acked.code).toBe(0);
		expect((await run(h, [])).out).toContain("No alerts waiting.");
		expect((await run(h, ["--all"])).out).toContain("acknowledged by Nick");
		expect((await run(h, ["--bogus"])).code).toBe(2);
	});
});
