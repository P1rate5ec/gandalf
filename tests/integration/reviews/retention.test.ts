// Lane settler (D-184, FL-310): Google reviews kept here are purged by age, by
// `pnpm retention:purge` and after every read, with a configured period (retention.review_days).
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { GoogleReview } from "../../../src/adapters/google_business/port.js";
import { runRetentionPurge } from "../../../src/cli/retention_purge.js";
import { parseBusinessConfig } from "../../../src/config/business.js";
import {
	auditEvents,
	businessReviewReplies,
	businessReviews,
} from "../../../src/db/schema.js";
import { switchConnection } from "../../../src/services/connections/records.js";
import { syncConnection } from "../../../src/services/connections/sync.js";
import {
	previewOldReviews,
	purgeOldReviews,
} from "../../../src/services/reviews/retention.js";
import { MemorySpool } from "../cli/spool_memory.js";
import { capture } from "../cli/support.js";
import {
	connectNow,
	type FakeWorld,
	fakeWorld,
} from "../connections/support.js";
import { checksumAllTables } from "../http/support.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	START,
	type TestDeps,
} from "../services/support.js";

const DAY = 86_400_000;
const LOCATION = "accounts/1001/locations/2002";
const ago = (days: number) => new Date(START.getTime() - days * DAY);
const SHA = "b".repeat(64);

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps({
		...SCHEDULING_CONFIG,
		business: { name: "Birchline Builders" },
		retention: { review_days: 100 },
	});
	deps.clock.set(START);
});
afterEach(async () => {
	await deps.close();
});

const NAMES = ["Old Reviewer", "Answered Lately", "New Reviewer"];

/** Three kept reviews: one 150 days old, one as old but answered 10 days ago, one 5 days old. */
async function kept(): Promise<void> {
	const row = (
		id: string,
		reviewer: string,
		days: number,
		reply_days: number | null,
	) => ({
		id,
		externalName: `${LOCATION}/reviews/${reviewer.replaceAll(" ", "-")}`,
		location: LOCATION,
		reviewer,
		rating: 5,
		comment: `${reviewer} wrote about the porch.`,
		writtenAt: ago(days),
		changedAt: ago(days),
		replyComment: reply_days === null ? null : "Thank you.",
		replyAt: reply_days === null ? null : ago(reply_days),
		firstSeenAt: ago(days),
		seenAt: ago(1),
		alertClosedAt: ago(days),
	});
	await deps.db
		.insert(businessReviews)
		.values([
			row("00000000-0000-4000-8000-000000000a01", "Old Reviewer", 150, null),
			row("00000000-0000-4000-8000-000000000a02", "Answered Lately", 150, 10),
			row("00000000-0000-4000-8000-000000000a03", "New Reviewer", 5, null),
		]);
	await deps.db.insert(businessReviewReplies).values({
		id: "00000000-0000-4000-8000-000000000b01",
		reviewId: "00000000-0000-4000-8000-000000000a01",
		comment: "Thanks, Old Reviewer.",
		commentSha256: SHA,
		writtenBy: "code",
		createdAt: ago(2),
		expiresAt: new Date(START.getTime() + 5 * DAY),
	});
}

const reviewers = async () =>
	(await deps.db.select().from(businessReviews)).map((r) => r.reviewer).sort();

describe("the configured period", () => {
	test("retention.review_days is a positive whole number of days, 730 unless set", () => {
		expect(parseBusinessConfig({}).retention.review_days).toBe(730);
		expect(
			parseBusinessConfig({ retention: { review_days: 30 } }).retention
				.review_days,
		).toBe(30);
		expect(() =>
			parseBusinessConfig({ retention: { review_days: 0 } }),
		).toThrow();
	});
});

describe("FL-310: reviews are purged by age", () => {
	test("a review last changed before the period goes, with its reply; a recent one or one answered lately stays", async () => {
		await kept();
		expect(await previewOldReviews(deps)).toMatchObject({
			reviews: 1,
			replies: 1,
			cutoff: ago(100),
		});
		expect(await reviewers()).toHaveLength(3);
		expect(await purgeOldReviews(deps)).toMatchObject({
			reviews: 1,
			replies: 1,
		});
		expect(await reviewers()).toEqual(["Answered Lately", "New Reviewer"]);
		expect(await deps.db.select().from(businessReviewReplies)).toEqual([]);
		// Again: nothing more.
		expect(await purgeOldReviews(deps)).toMatchObject({
			reviews: 0,
			replies: 0,
		});
	});

	test("pnpm retention:purge: the dry run only counts; --confirm removes and audits counts, never words", async () => {
		await kept();
		const run = async (argv: string[]) => {
			const c = capture();
			const code = await runRetentionPurge(argv, {
				deps,
				spool: new MemorySpool(),
				...c.io,
			});
			return { code, text: c.out.join("") };
		};
		const before = await checksumAllTables(deps);
		const dry = await run([]);
		expect(dry.code).toBe(0);
		expect(dry.text).toMatch(
			/Google reviews last changed before 2\S+ \(retention\.review_days 100 days\): would remove 1 reviews and 1 replies kept with them\./,
		);
		expect(await checksumAllTables(deps)).toEqual(before);

		const real = await run(["--confirm"]);
		expect(real.code).toBe(0);
		expect(real.text).toMatch(
			/Google reviews last changed before 2\S+ \(retention\.review_days 100 days\): removed 1 reviews and 1 replies kept with them\./,
		);
		for (const name of NAMES) expect(real.text).not.toContain(name);
		expect(await reviewers()).toEqual(["Answered Lately", "New Reviewer"]);
		const audit = (await deps.db.select().from(auditEvents)).filter(
			(a) => a.action === "reviews_expired",
		);
		expect(audit).toHaveLength(1);
		expect(audit[0]?.data).toMatchObject({ reviews: 1, replies: 1 });
		expect(JSON.stringify(audit)).not.toContain("Old Reviewer");
	});
});

describe("a read does not bring an expired review back", () => {
	let w: FakeWorld;
	const review = (id: string, days: number): GoogleReview => ({
		name: `${LOCATION}/reviews/${id}`,
		reviewer: `Reviewer ${id}`,
		rating: 4,
		comment: "They rebuilt our porch.",
		created_at: ago(days),
		updated_at: ago(days),
		reply: null,
	});

	test("an old review on Google is not kept, and one kept that has grown old goes after the read", async () => {
		w = fakeWorld();
		w.business.reviewsOf.set(LOCATION, [review("new", 5), review("old", 150)]);
		expect(
			(
				await connectNow(deps, w, "google_business", [
					"read_reviews",
					"reply_reviews",
				])
			).ok,
		).toBe(true);
		expect((await switchConnection(deps, "google_business", true)).ok).toBe(
			true,
		);
		const read = await syncConnection(deps, w.kit, "google_business");
		expect(read.outcome).toBe("ok");
		expect(await reviewers()).toEqual(["Reviewer new"]);

		// 96 days on, the kept one is past the period too.
		deps.clock.set(new Date(START.getTime() + 96 * DAY));
		await syncConnection(deps, w.kit, "google_business");
		expect(await reviewers()).toEqual([]);
	});
});
