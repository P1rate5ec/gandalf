import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	campaignRuns,
	followUpQueue,
	messageTemplates,
} from "../../../src/db/schema.js";
import { STARTER_TEMPLATES } from "../../../src/domain/automations/run/templates.js";
import { campaignSha } from "../../../src/services/follow_ups/campaign_shown.js";
import { listWaitingFollowUps } from "../../../src/services/follow_ups/waiting.js";
import type { OwnerToolResult } from "../../../src/tools/owner/types.js";
import { approved, outbox, type World } from "../follow_ups/support.js";
import {
	approvalsWorld,
	waitingCampaign,
	waitingReminder,
} from "../office/approvals_world.js";
import { type Bench, toolBench } from "./tool_bench.js";

/*
 * m-2 (D-133): the assistant's start_campaign, cancel_campaign and drop_message act only on the hash
 * of what the owner was shown, as release_message and /approvals already do. A yes given to words
 * that changed before the act moves nothing. No hash, or a malformed one, is refused, never "no check".
 */

let w: World;
let bench: Bench;
beforeEach(async () => {
	w = await approvalsWorld();
	bench = await toolBench(w.deps);
});
afterEach(() => w.close());

/** Refused at the act because what was shown is not what is there: the tool's word or the service's. */
const REFUSED_AS_CHANGED = {
	status: "refused",
	code: expect.stringMatching(/^(changed|not_allowed)$/),
};
const MALFORMED: readonly unknown[] = [
	"",
	"abc",
	"0".repeat(63),
	"0".repeat(65),
	"g".repeat(64),
	7,
	null,
];
const WRONG = "0".repeat(64);

/** The fields an arguments refusal names; "" is an unknown key, not a bad hash. */
const issuePaths = (result: OwnerToolResult): string[] =>
	(
		((result as { data?: { issues?: { path: string }[] } }).data?.issues ??
			[]) as { path: string }[]
	).map((issue) => issue.path);

const runRow = async (id: string) =>
	(
		await w.deps.db.select().from(campaignRuns).where(eq(campaignRuns.id, id))
	)[0];
const queueRow = async (id: string) =>
	(
		await w.deps.db.select().from(followUpQueue).where(eq(followUpQueue.id, id))
	)[0];

describe("start_campaign and cancel_campaign carry the campaign's hash", () => {
	interface Shown {
		readonly campaign_id: string;
		readonly content_sha256: string;
		readonly audience_count: number;
	}
	/** A prepared announcement to two people, and its hash as campaignSha gives it. */
	async function shown(subject?: string, name?: string): Promise<Shown> {
		const campaign_id = await waitingCampaign(w, subject, name);
		const content_sha256 = (await campaignSha(w.deps.db, campaign_id)) ?? "";
		expect(content_sha256).toMatch(/^[0-9a-f]{64}$/);
		const audience_count = (await runRow(campaign_id))?.audienceCount ?? 0;
		expect(audience_count).toBeGreaterThan(0);
		return { campaign_id, content_sha256, audience_count };
	}
	const TOOLS = [
		[
			"start_campaign",
			(s: Shown) => ({
				campaign_id: s.campaign_id,
				trigger_id: "announcement_run",
				audience_count: s.audience_count,
				content_sha256: s.content_sha256,
			}),
			"approved",
		],
		[
			"cancel_campaign",
			(s: Shown) => ({
				campaign_id: s.campaign_id,
				content_sha256: s.content_sha256,
			}),
			"cancelled",
		],
	] as const;
	/** A newer version of the wording: other words, the same people, the same count. */
	const newWords = () =>
		approved(
			w,
			"announcement_run",
			"{{business_name}}: changed {{announcement}}. Reply STOP to opt out.",
		);
	const stillPrepared = async (id: string) =>
		expect(await runRow(id)).toMatchObject({
			status: "prepared",
			approvedAt: null,
		});

	// Without it the assistant has no hash to carry: it reads it where it reads the campaigns.
	test("list_campaigns gives each prepared campaign's content_sha256, as campaignSha works it out", async () => {
		const s = await shown();
		const listed = await bench.run("list_campaigns");
		const rows = (listed.data?.campaigns ?? []) as {
			campaign_id: string;
			content_sha256?: unknown;
		}[];
		expect(rows.find((r) => r.campaign_id === s.campaign_id)).toMatchObject({
			content_sha256: s.content_sha256,
		});
	});

	// Guard: unchanged, each does what it does today, and the yes was to the hash.
	test.each(TOOLS)(
		"%s with the hash of an unchanged campaign is asked with it, and goes as today",
		async (name, args, status) => {
			const s = await shown();
			expect(bench.gate(name, args(s))).toBe("approve");
			expect(await bench.run(name, args(s))).toMatchObject({ status: "ok" });
			expect(bench.asked()).toMatchObject({
				campaign_id: s.campaign_id,
				content_sha256: s.content_sha256,
			});
			expect(await runRow(s.campaign_id)).toMatchObject({ status });
		},
	);

	// Guard: today cancel_campaign also stops a campaign that already has its yes.
	test("cancel_campaign with the unchanged hash still stops a started campaign", async () => {
		const s = await shown();
		const [, startArgs] = TOOLS[0];
		const [, cancelArgs] = TOOLS[1];
		expect(await bench.run("start_campaign", startArgs(s))).toMatchObject({
			status: "ok",
		});
		expect(await runRow(s.campaign_id)).toMatchObject({ status: "approved" });
		const now = (await campaignSha(w.deps.db, s.campaign_id)) ?? "";
		expect(
			await bench.run("cancel_campaign", {
				...cancelArgs(s),
				content_sha256: now,
			}),
		).toMatchObject({ status: "ok" });
		expect(await runRow(s.campaign_id)).toMatchObject({ status: "cancelled" });
	});

	// m-2: the yes would approve or decline words the owner was never shown.
	test.each(TOOLS)(
		"%s: the wording changes between the yes and the act, the count does not: refused, nothing moves",
		async (name, args) => {
			const s = await shown();
			expect(bench.gate(name, args(s))).toBe("approve");
			const result = await bench.run(name, args(s), async () => {
				await newWords();
				// The setup did what it says: other words, the same count.
				expect(await campaignSha(w.deps.db, s.campaign_id)).not.toBe(
					s.content_sha256,
				);
				expect((await runRow(s.campaign_id))?.audienceCount).toBe(
					s.audience_count,
				);
			});
			expect(result).toMatchObject(REFUSED_AS_CHANGED);
			await stillPrepared(s.campaign_id);
			await w.run();
			expect(await outbox(w)).toEqual([]);
		},
	);

	test.each(TOOLS)(
		"%s: the wording changed before it was asked: the old hash is refused",
		async (name, args) => {
			const s = await shown();
			await newWords();
			expect(await bench.run(name, args(s))).toMatchObject(REFUSED_AS_CHANGED);
			await stillPrepared(s.campaign_id);
		},
	);

	// Fail closed: no hash is never "no check".
	test.each(TOOLS)(
		"%s without a hash is refused before it is asked",
		async (name, args) => {
			const s = await shown();
			const { content_sha256: _, ...without } = args(s);
			expect(bench.gate(name, without)).toBe("invalid_arguments");
			const result = await bench.run(name, without);
			expect(result).toMatchObject({
				status: "refused",
				code: "invalid_arguments",
			});
			expect(issuePaths(result)).toContain("content_sha256");
			await stillPrepared(s.campaign_id);
		},
	);

	test.each(
		TOOLS.flatMap(([name, args]) =>
			MALFORMED.map((bad) => [name, JSON.stringify(bad), args, bad] as const),
		),
	)(
		"%s with a malformed hash (%s) is refused before it is asked",
		async (name, _shown, args, bad) => {
			const s = await shown();
			const result = await bench.run(name, { ...args(s), content_sha256: bad });
			expect(result).toMatchObject({
				status: "refused",
				code: "invalid_arguments",
			});
			expect(issuePaths(result)).toContain("content_sha256");
			await stillPrepared(s.campaign_id);
		},
	);

	test.each(TOOLS)(
		"%s with a well-formed hash that is not this campaign's (zeros, another run's) is refused at the act",
		async (name, args) => {
			// The other run first: a later waitingCampaign approves new words, which changes this one's hash.
			const other = await waitingCampaign(w, "stone paths", "Jordan Other");
			const others = (await campaignSha(w.deps.db, other)) ?? "";
			const s = await shown();
			expect(others).not.toBe(s.content_sha256);
			for (const content_sha256 of [WRONG, others]) {
				expect(content_sha256).toMatch(/^[0-9a-f]{64}$/);
				expect(
					await bench.run(name, { ...args(s), content_sha256 }),
				).toMatchObject(REFUSED_AS_CHANGED);
				await stillPrepared(s.campaign_id);
			}
		},
	);
});

describe("drop_message carries the hash of the message it was shown", () => {
	interface Shown {
		readonly queue_id: string;
		readonly payload_sha256: string;
		readonly to: string;
		readonly body: string;
	}
	/** A reminder that waits, as list_waiting_messages shows it to the assistant. */
	async function shown(): Promise<Shown> {
		const { queue_id } = await waitingReminder(w);
		const listed = await bench.run("list_waiting_messages");
		const row = (
			(listed.data?.waiting ?? []) as {
				queue_id: string;
				payload_sha256: string | null;
				to: string | null;
			}[]
		).find((r) => r.queue_id === queue_id);
		const text =
			listed.untrusted?.find(
				(u) => u.source === "waiting.body" && u.id === queue_id,
			)?.text ?? "";
		expect(row?.payload_sha256).toMatch(/^[0-9a-f]{64}$/);
		expect(text.startsWith("message: ")).toBe(true);
		return {
			queue_id,
			payload_sha256: row?.payload_sha256 ?? "",
			to: row?.to ?? "",
			body: text.slice("message: ".length),
		};
	}
	const dropArgs = (s: Shown) => ({
		queue_id: s.queue_id,
		payload_sha256: s.payload_sha256,
	});
	/** The words of the approved version change in place: the stored hash stays, what would go does not. */
	const newWords = async (s: Shown) => {
		await w.deps.db
			.update(messageTemplates)
			.set({ body: `${STARTER_TEMPLATES.invoice_due} Pay today.` })
			.where(eq(messageTemplates.triggerId, "invoice_due"));
		// The setup did what it says: the words on screen are not the ones shown.
		const now = (await listWaitingFollowUps(w.deps)).find(
			(m) => m.queue_id === s.queue_id,
		);
		expect(now?.payload_sha256).toBe(s.payload_sha256);
		expect(now?.shown_sha256).not.toBe(s.payload_sha256);
	};
	const stillWaits = async (queue_id: string) =>
		(await listWaitingFollowUps(w.deps)).some((m) => m.queue_id === queue_id);

	test("with the hash of an unchanged message it is asked with it, and drops as today", async () => {
		const s = await shown();
		expect(bench.gate("drop_message", dropArgs(s))).toBe("approve");
		expect(await bench.run("drop_message", dropArgs(s))).toMatchObject({
			status: "ok",
		});
		expect(bench.asked()).toMatchObject(dropArgs(s));
		expect(await stillWaits(s.queue_id)).toBe(false);
		expect(await queueRow(s.queue_id)).toMatchObject({
			state: "skipped",
			closedReason: "declined_by_owner",
		});
	});

	test("the words change between the yes and the act: refused, the message waits untouched", async () => {
		const s = await shown();
		const before = await queueRow(s.queue_id);
		expect(bench.gate("drop_message", dropArgs(s))).toBe("approve");
		const result = await bench.run("drop_message", dropArgs(s), () =>
			newWords(s),
		);
		expect(result).toMatchObject(REFUSED_AS_CHANGED);
		expect(await queueRow(s.queue_id)).toEqual(before);
		expect(await stillWaits(s.queue_id)).toBe(true);
	});

	test("the words changed before it was asked: the old hash is refused", async () => {
		const s = await shown();
		const before = await queueRow(s.queue_id);
		await newWords(s);
		expect(await bench.run("drop_message", dropArgs(s))).toMatchObject(
			REFUSED_AS_CHANGED,
		);
		expect(await queueRow(s.queue_id)).toEqual(before);
	});

	test("without a hash it is refused before it is asked", async () => {
		const s = await shown();
		const args = { queue_id: s.queue_id };
		expect(bench.gate("drop_message", args)).toBe("invalid_arguments");
		const result = await bench.run("drop_message", args);
		expect(result).toMatchObject({
			status: "refused",
			code: "invalid_arguments",
		});
		expect(issuePaths(result)).toContain("payload_sha256");
		expect(await stillWaits(s.queue_id)).toBe(true);
	});

	test.each(MALFORMED.map((bad) => [JSON.stringify(bad), bad] as const))(
		"with a malformed hash (%s) it is refused before it is asked",
		async (_shown, bad) => {
			const s = await shown();
			const result = await bench.run("drop_message", {
				queue_id: s.queue_id,
				payload_sha256: bad,
			});
			expect(result).toMatchObject({
				status: "refused",
				code: "invalid_arguments",
			});
			expect(issuePaths(result)).toContain("payload_sha256");
			expect(await stillWaits(s.queue_id)).toBe(true);
		},
	);

	test("with a well-formed hash that is not this message's it is refused at the act", async () => {
		const s = await shown();
		const before = await queueRow(s.queue_id);
		expect(
			await bench.run("drop_message", {
				queue_id: s.queue_id,
				payload_sha256: WRONG,
			}),
		).toMatchObject(REFUSED_AS_CHANGED);
		expect(await queueRow(s.queue_id)).toEqual(before);
	});

	// Guard: release_message is not changed by this.
	test("release_message takes its four fields as before and lets an unchanged message go", async () => {
		const s = await shown();
		const args = {
			queue_id: s.queue_id,
			payload_sha256: s.payload_sha256,
			to: s.to,
			body: s.body,
		};
		expect(bench.gate("release_message", args)).toBe("approve");
		expect(await bench.run("release_message", args)).toMatchObject({
			status: "ok",
		});
		expect(await stillWaits(s.queue_id)).toBe(false);
		expect(await queueRow(s.queue_id)).toMatchObject({ state: "queued" });
	});

	test("release_message after the words changed is refused as before", async () => {
		const s = await shown();
		const args = {
			queue_id: s.queue_id,
			payload_sha256: s.payload_sha256,
			to: s.to,
			body: s.body,
		};
		const before = await queueRow(s.queue_id);
		expect(
			await bench.run("release_message", args, () => newWords(s)),
		).toMatchObject({ status: "refused", code: "changed" });
		expect(await queueRow(s.queue_id)).toEqual(before);
	});
});
