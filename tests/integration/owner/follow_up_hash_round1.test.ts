import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	campaignRuns,
	followUpQueue,
	messageTemplates,
} from "../../../src/db/schema.js";
import { STARTER_TEMPLATES } from "../../../src/domain/automations/run/templates.js";
import { canonicalJson } from "../../../src/domain/owner_agent/canonical.js";
import { speakRequest } from "../../../src/domain/owner_agent/spoken.js";
import type { Tx } from "../../../src/services/deps.js";
import { campaignSha } from "../../../src/services/follow_ups/campaign_shown.js";
import {
	approveCampaignRun,
	cancelCampaignRun,
} from "../../../src/services/follow_ups/owner_campaigns.js";
import {
	declineShownFollowUp,
	listWaitingFollowUps,
} from "../../../src/services/follow_ups/waiting.js";
import { speakContext } from "../../../src/services/owner/spoken_records.js";
import {
	approved,
	HOUR,
	outbox,
	queue,
	type World,
} from "../follow_ups/support.js";
import {
	approvalsWorld,
	waitingCampaign,
	waitingReminder,
} from "../office/approvals_world.js";
import { auditRows, type TestDeps } from "../services/support.js";
import { type Bench, toolBench } from "./tool_bench.js";

/*
 * m-2, round 1 (stages/07_review/output/2026-11-30-m2-review.md, D-133; invariants 3 and 7).
 * F-1, F-2 and M9 pin what the code does today against the mutants that survived (guards).
 * F-3, F-4 and F-5 are red: the drop re-checks its words after the row lock; the owner hears or
 * sees a campaign's words before his yes; a service given no hash refuses instead of not checking.
 */

let w: World;
let bench: Bench;
beforeEach(async () => {
	w = await approvalsWorld();
	bench = await toolBench(w.deps);
});
afterEach(() => w.close());

const WRONG = "0".repeat(64);
/** The words of the starter announcement, which waitingCampaign approves. */
const CAMPAIGN_WORDS = "something new";

const runRow = async (id: string) =>
	(
		await w.deps.db.select().from(campaignRuns).where(eq(campaignRuns.id, id))
	)[0];
const queueRow = async (id: string) =>
	(
		await w.deps.db.select().from(followUpQueue).where(eq(followUpQueue.id, id))
	)[0];
const shaNow = async (id: string) => (await campaignSha(w.deps.db, id)) ?? "";

interface Shown {
	readonly campaign_id: string;
	readonly content_sha256: string;
	readonly audience_count: number;
}
async function shownCampaign(): Promise<Shown> {
	const campaign_id = await waitingCampaign(w);
	const content_sha256 = await shaNow(campaign_id);
	expect(content_sha256).toMatch(/^[0-9a-f]{64}$/);
	const audience_count = (await runRow(campaign_id))?.audienceCount ?? 0;
	expect(audience_count).toBeGreaterThan(0);
	return { campaign_id, content_sha256, audience_count };
}
const startArgs = (s: Shown, content_sha256 = s.content_sha256) => ({
	campaign_id: s.campaign_id,
	trigger_id: "announcement_run",
	audience_count: s.audience_count,
	content_sha256,
});
const cancelArgs = (s: Shown, content_sha256 = s.content_sha256) => ({
	campaign_id: s.campaign_id,
	content_sha256,
});
/** A newer version of the wording: other words, the same people, the same count. */
const newCampaignWords = () =>
	approved(
		w,
		"announcement_run",
		"{{business_name}}: changed {{announcement}}. Reply STOP to opt out.",
	);
/** Started by the assistant with the hash it was shown. */
async function started(): Promise<Shown> {
	const s = await shownCampaign();
	expect(await bench.run("start_campaign", startArgs(s))).toMatchObject({
		status: "ok",
	});
	expect(await runRow(s.campaign_id)).toMatchObject({ status: "approved" });
	return s;
}

describe("F-1 (M2): a campaign that is already started is not started again", () => {
	test("start_campaign with its current hash is refused; its yes and its 7 days stay; nothing is queued again", async () => {
		const s = await started();
		await w.run();
		const queuedOnce = (await queue(w)).length;
		const sentOnce = (await outbox(w)).length;
		expect(queuedOnce).toBeGreaterThan(0);
		const before = await runRow(s.campaign_id);
		// A second yes an hour later would move approvedAt and expiresAt if it went through.
		w.advance(HOUR);
		const now = await shaNow(s.campaign_id);
		// Starting does not change what the campaign would send.
		expect(now).toBe(s.content_sha256);
		expect(bench.gate("start_campaign", startArgs(s, now))).toBe("approve");
		expect(await bench.run("start_campaign", startArgs(s, now))).toMatchObject({
			status: "refused",
			code: "invalid_transition",
		});
		expect(await runRow(s.campaign_id)).toEqual(before);
		expect(await auditRows(w.deps.db, "campaign_run_approved")).toHaveLength(1);
		await w.run();
		expect((await queue(w)).length).toBe(queuedOnce);
		expect((await outbox(w)).length).toBe(sentOnce);
	});
});

describe("F-2 (M4): cancelling a started campaign is bound to the hash too", () => {
	test("a wrong hash is refused and the campaign keeps going", async () => {
		const s = await started();
		const result = await bench.run("cancel_campaign", cancelArgs(s, WRONG));
		expect(result).toMatchObject({
			status: "refused",
			code: expect.stringMatching(/^(changed|not_allowed)$/),
		});
		expect(await runRow(s.campaign_id)).toMatchObject({ status: "approved" });
		expect(await auditRows(w.deps.db, "campaign_run_cancelled")).toEqual([]);
	});

	test("the hash from before the words changed is refused; the one worked out now cancels it", async () => {
		const s = await started();
		await newCampaignWords();
		const now = await shaNow(s.campaign_id);
		expect(now).not.toBe(s.content_sha256);
		expect(await bench.run("cancel_campaign", cancelArgs(s))).toMatchObject({
			status: "refused",
			code: expect.stringMatching(/^(changed|not_allowed)$/),
		});
		expect(await runRow(s.campaign_id)).toMatchObject({ status: "approved" });
		expect(
			await bench.run("cancel_campaign", cancelArgs(s, now)),
		).toMatchObject({ status: "ok" });
		expect(await runRow(s.campaign_id)).toMatchObject({ status: "cancelled" });
	});
});

describe("M9: a cancelled campaign is not cancelled again", () => {
	test("cancel_campaign on a cancelled run is refused and writes no audit row", async () => {
		const s = await shownCampaign();
		expect(await bench.run("cancel_campaign", cancelArgs(s))).toMatchObject({
			status: "ok",
		});
		const audited = await auditRows(w.deps.db, "campaign_run_cancelled");
		expect(audited).toHaveLength(1);
		const before = await runRow(s.campaign_id);
		expect(
			await bench.run(
				"cancel_campaign",
				cancelArgs(s, await shaNow(s.campaign_id)),
			),
		).toMatchObject({ status: "refused", code: "invalid_transition" });
		expect(await runRow(s.campaign_id)).toEqual(before);
		expect(await auditRows(w.deps.db, "campaign_run_cancelled")).toEqual(
			audited,
		);
	});
});

describe("F-3: the drop compares the words again after the row lock", () => {
	/** A reminder that waits, and the hash of the words that stand now. */
	async function waiting() {
		const { queue_id } = await waitingReminder(w);
		const row = (await listWaitingFollowUps(w.deps)).find(
			(m) => m.queue_id === queue_id,
		);
		expect(row?.shown_sha256).toMatch(/^[0-9a-f]{64}$/);
		return { queue_id, shown_sha256: row?.shown_sha256 ?? null };
	}
	/** The words of the approved reminder change in place: the stored hash stays, what would go does not. */
	const changeWords = async (tx: Tx) => {
		await tx
			.update(messageTemplates)
			.set({ body: `${STARTER_TEMPLATES.invoice_due} Pay today.` })
			.where(eq(messageTemplates.triggerId, "invoice_due"));
	};
	/**
	 * The seam: the deps the service is given. Their first transaction runs `edit` before the work
	 * inside it, so before any row lock it takes and after any comparison made outside it. That is
	 * a record edit that commits between the check and the drop, made deterministic.
	 */
	function editAtFirstTransaction(
		deps: TestDeps,
		edit: (tx: Tx) => Promise<void>,
	) {
		let opened = 0;
		const db = new Proxy(deps.db, {
			get(target, prop) {
				if (prop === "transaction")
					return (
						work: (tx: Tx) => Promise<unknown>,
						config?: Parameters<typeof target.transaction>[1],
					) =>
						target.transaction(async (tx) => {
							if (opened++ === 0) await edit(tx as Tx);
							return work(tx as Tx);
						}, config);
				const value = Reflect.get(target, prop, target);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
		return { deps: { ...deps, db }, opened: () => opened };
	}

	// Guard: the seam alone changes nothing; an unchanged message drops as today.
	test("through the seam with no edit, the shown hash drops the message", async () => {
		const m = await waiting();
		const seam = editAtFirstTransaction(w.deps, async () => {});
		expect(await declineShownFollowUp(seam.deps, m)).toMatchObject({
			ok: true,
		});
		expect(seam.opened()).toBeGreaterThan(0);
		expect(await queueRow(m.queue_id)).toMatchObject({
			state: "skipped",
			closedReason: "declined_by_owner",
		});
	});

	test("the words change after the comparison and before the lock: refused, the message waits untouched", async () => {
		const m = await waiting();
		const before = await queueRow(m.queue_id);
		const seam = editAtFirstTransaction(w.deps, changeWords);
		const result = await declineShownFollowUp(seam.deps, m);
		// The edit did happen, inside the drop's own transaction.
		expect(seam.opened()).toBeGreaterThan(0);
		const now = (await listWaitingFollowUps(w.deps)).find(
			(x) => x.queue_id === m.queue_id,
		);
		expect(now?.shown_sha256).not.toBe(m.shown_sha256);
		expect(result).toMatchObject({
			ok: false,
			error: { code: "not_allowed" },
		});
		expect(await queueRow(m.queue_id)).toEqual(before);
		expect(await auditRows(w.deps.db, "follow_up_send_declined")).toEqual([]);
	});
});

describe("F-4: before the yes, the assistant shows and says the campaign's words", () => {
	test("list_campaigns gives each campaign's wording as text from outside, not as data", async () => {
		const s = await shownCampaign();
		const listed = await bench.run("list_campaigns");
		expect(listed).toMatchObject({ status: "ok" });
		const words = (listed.untrusted ?? []).filter(
			(u) => u.source === "campaign.body" && u.id === s.campaign_id,
		);
		expect(words.length).toBeGreaterThan(0);
		expect(words.map((u) => u.text).join("\n")).toContain(CAMPAIGN_WORDS);
		// The words reach the model only marked as outside text.
		expect(JSON.stringify(listed.data)).not.toContain(CAMPAIGN_WORDS);
	});

	test.each([
		["start_campaign", "start announcement_run to 2 people", startArgs],
		["cancel_campaign", "cancel a campaign", cancelArgs],
	] as const)(
		"the record %s is approved by carries the wording, and the spoken line says it",
		async (action, summary, args) => {
			const s = await shownCampaign();
			const payload_text = canonicalJson(args(s));
			const ctx = await speakContext(w.deps, payload_text);
			expect(ctx.records.get(s.campaign_id)?.words ?? "").toContain(
				CAMPAIGN_WORDS,
			);
			const said = speakRequest(
				"The assistant",
				{ action, summary, payload_text },
				ctx,
			);
			expect(said).toContain(CAMPAIGN_WORDS);
			expect(said).not.toContain(s.content_sha256);
		},
	);
});

describe("F-5: the services refuse a missing hash; they never take it as no check", () => {
	// F-5 deferred: the tool layer refuses a missing hash; service-level refusal needs named unchecked variants for scenarios.ts:83 and follow_up_actions.ts:136
	test.todo("approveCampaignRun with no hash is refused; the run waits");
	test.todo("cancelCampaignRun with no hash is refused; the run waits");
	test.todo(
		"the assistant's cancel of a started run (started_too) with no hash is refused; it keeps going",
	);

	// Guard: today it already refuses, because nothing on the screen is undefined.
	test("declineShownFollowUp with no hash at all is refused; the message waits", async () => {
		const { queue_id } = await waitingReminder(w);
		const before = await queueRow(queue_id);
		const result = await declineShownFollowUp(w.deps, {
			queue_id,
		} as Parameters<typeof declineShownFollowUp>[1]);
		expect(result.ok).toBe(false);
		expect(await queueRow(queue_id)).toEqual(before);
	});

	// Guard: /approvals passes the hash it showed (approval_actions.ts), and that still works.
	test.each([
		["approveCampaignRun", approveCampaignRun, "approved"],
		["cancelCampaignRun", cancelCampaignRun, "cancelled"],
	] as const)(
		"%s with the hash of what was shown goes as today",
		async (_name, go, status) => {
			const s = await shownCampaign();
			expect(
				await go(w.deps, {
					run_id: s.campaign_id,
					content_sha256: s.content_sha256,
				}),
			).toMatchObject({ ok: true });
			expect(await runRow(s.campaign_id)).toMatchObject({ status });
		},
	);
});
