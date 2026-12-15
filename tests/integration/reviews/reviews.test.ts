import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { GoogleReview } from "../../../src/adapters/google_business/port.js";
import {
	businessReviewReplies,
	businessReviews,
} from "../../../src/db/schema.js";
import { disconnectConnection } from "../../../src/services/connections/disconnect.js";
import {
	connectionRow,
	setUses,
	switchConnection,
} from "../../../src/services/connections/records.js";
import { syncConnection } from "../../../src/services/connections/sync.js";
import { connectionViews } from "../../../src/services/connections/views.js";
import {
	changeReply,
	closeReviewAlert,
	decideReply,
	sha256,
	waitingReplies,
	writeReplyFor,
} from "../../../src/services/reviews/replies.js";
import {
	lowReviewsWaiting,
	reviewsSummary,
	reviewViews,
} from "../../../src/services/reviews/views.js";
import {
	connectNow,
	type FakeWorld,
	fakeWorld,
} from "../connections/support.js";
import {
	auditActions,
	createTestDeps,
	SCHEDULING_CONFIG,
	START,
	TEST_CARD,
	type TestDeps,
} from "../services/support.js";

let deps: TestDeps;
let w: FakeWorld;
const LOCATION = "accounts/1001/locations/2002";

const review = (
	id: string,
	rating: number | null,
	extra: Partial<GoogleReview> = {},
): GoogleReview => ({
	name: `${LOCATION}/reviews/${id}`,
	reviewer: "Dana Whitfield",
	rating,
	comment: "They rebuilt our porch.",
	created_at: new Date(START.getTime() - 86_400_000),
	updated_at: new Date(START.getTime() - 86_400_000),
	reply: null,
	...extra,
});

async function connectedOn(uses = ["read_reviews", "reply_reviews"]) {
	const done = await connectNow(deps, w, "google_business", uses);
	expect(done.ok).toBe(true);
	expect((await switchConnection(deps, "google_business", true)).ok).toBe(true);
}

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

describe("connecting Google reviews", () => {
	test("asks business.manage only, picks the one business, and stays off", async () => {
		const done = await connectNow(deps, w, "google_business", ["read_reviews"]);
		expect(done.ok).toBe(true);
		expect(w.google.asked.at(-1)?.scopes).toEqual([
			"https://www.googleapis.com/auth/business.manage",
		]);
		const row = await connectionRow(deps.db, "google_business");
		expect(row).toMatchObject({
			state: "connected",
			switched_on: false,
			uses: ["read_reviews"],
			account: "Birchline Builders",
		});
		expect(row?.settings.business_location).toBe(LOCATION);
		const view = (await connectionViews(deps)).find(
			(v) => v.name === "google_business",
		);
		expect(view).toMatchObject({ state: "off", title: "Google reviews" });
		expect(view?.settings.business).toBe("Birchline Builders");
		// Off: nothing is read.
		w.business.reviewsOf.set(LOCATION, [review("r1", 5)]);
		expect((await syncConnection(deps, w.kit, "google_business")).outcome).toBe(
			"skipped",
		);
		expect(w.business.calls).not.toContain("reviews");
	});

	test("with several businesses none is picked, and a read reads nothing", async () => {
		w.business.locationList.set("accounts/1001", [
			{ name: "locations/2002", title: "Birchline North" },
			{ name: "locations/2003", title: "Birchline South" },
		]);
		await connectedOn();
		const row = await connectionRow(deps.db, "google_business");
		expect(row?.settings.business_location).toBeUndefined();
		const read = await syncConnection(deps, w.kit, "google_business");
		expect(read.note).toMatch(/No business is picked/);
		expect(w.business.calls).not.toContain("reviews");
	});
});

describe("reading reviews", () => {
	test("keeps them, flags a low rating, writes one reply each for the owner's yes, posts nothing", async () => {
		w.business.reviewsOf.set(LOCATION, [
			review("r1", 5),
			review("r2", 1, { comment: `Charged my card ${TEST_CARD} twice.` }),
			review("r3", 4, {
				reply: { comment: "Thanks!", updated_at: START, state: "APPROVED" },
			}),
		]);
		await connectedOn();
		const read = await syncConnection(deps, w.kit, "google_business");
		expect(read.outcome).toBe("ok");
		expect(read.counts).toMatchObject({ reviews: 3, low: 1, drafted: 2 });
		expect(w.business.replies).toEqual([]);
		const rows = await deps.db.select().from(businessReviews);
		expect(rows).toHaveLength(3);
		// Card numbers never kept (invariant 6).
		expect(JSON.stringify(rows)).not.toContain("4111");
		const low = await lowReviewsWaiting(deps);
		expect(low).toHaveLength(1);
		expect(low[0]?.rating).toBe(1);
		const waiting = await waitingReplies(deps);
		expect(waiting.map((r) => r.rating).sort()).toEqual([1, 5]);
		const five = waiting.find((r) => r.rating === 5);
		expect(five?.comment).toBe(
			"Hi Dana,\n\nThank you for the kind review. We're glad you chose Birchline Builders, and we'd be happy to help again any time.\n\nBirchline Builders",
		);
		expect(five?.comment_sha256).toBe(sha256(five?.comment ?? ""));
		const summary = await reviewsSummary(deps);
		expect(summary).toMatchObject({
			total: 3,
			average_tenths: 33,
			low_waiting: 1,
			replies_waiting: 2,
			unanswered: 2,
		});
		// A second read writes nothing again.
		const again = await syncConnection(deps, w.kit, "google_business");
		expect(again.counts).toMatchObject({ drafted: 0, new: 0, low: 0 });
		expect(await waitingReplies(deps)).toHaveLength(2);
	});

	test("the owner's writing style is put on code's words when it is on", async () => {
		const styled: TestDeps = {
			...deps,
			style_drafts: async (_db, input) => `${input.body}\n\nCheers, Bobby`,
		};
		w.business.reviewsOf.set(LOCATION, [review("r1", 5)]);
		await connectedOn();
		await syncConnection(styled, w.kit, "google_business");
		const [one] = await waitingReplies(deps);
		expect(one?.styled).toBe(true);
		expect(one?.comment.endsWith("Cheers, Bobby")).toBe(true);
	});

	test("a reply that appears on Google withdraws code's waiting reply; a removed review goes", async () => {
		w.business.reviewsOf.set(LOCATION, [review("r1", 5), review("r2", 4)]);
		await connectedOn();
		await syncConnection(deps, w.kit, "google_business");
		expect(await waitingReplies(deps)).toHaveLength(2);
		w.business.reviewsOf.set(LOCATION, [
			review("r1", 5, {
				reply: { comment: "Thanks Dana", updated_at: START, state: null },
			}),
		]);
		const read = await syncConnection(deps, w.kit, "google_business");
		expect(read.counts).toMatchObject({ withdrawn: 1 });
		expect(await waitingReplies(deps)).toHaveLength(0);
		expect(await deps.db.select().from(businessReviews)).toHaveLength(1);
	});

	test("a failed read says so in plain words and keeps what was read", async () => {
		w.business.reviewsOf.set(LOCATION, [review("r1", 5)]);
		await connectedOn();
		await syncConnection(deps, w.kit, "google_business");
		w.business.failNext = ["forbidden"];
		const read = await syncConnection(deps, w.kit, "google_business");
		expect(read.outcome).toBe("failed");
		expect(read.note).toMatch(/refused/);
		expect(await deps.db.select().from(businessReviews)).toHaveLength(1);
	});
});

describe("replying, only with the owner's yes to the exact words", () => {
	async function oneWaiting() {
		w.business.reviewsOf.set(LOCATION, [review("r1", 2)]);
		await connectedOn();
		await syncConnection(deps, w.kit, "google_business");
		const [reply] = await waitingReplies(deps);
		if (reply === undefined) throw new Error("no reply waiting");
		return reply;
	}

	test("a yes to the shown hash posts exactly those words and closes the alert", async () => {
		const reply = await oneWaiting();
		expect(await lowReviewsWaiting(deps)).toHaveLength(1);
		const done = await decideReply(deps, w.kit, {
			id: reply.id,
			answer: "approve",
			shown_sha256: reply.comment_sha256,
		});
		expect(done.outcome).toBe("posted");
		expect(w.business.replies).toEqual([
			{ review: `${LOCATION}/reviews/r1`, comment: reply.comment },
		]);
		expect(await lowReviewsWaiting(deps)).toHaveLength(0);
		const [view] = await reviewViews(deps);
		expect(view?.reply).toMatchObject({
			comment: reply.comment,
			state: "PENDING",
		});
		// Twice is never twice.
		expect(
			(
				await decideReply(deps, w.kit, {
					id: reply.id,
					answer: "approve",
					shown_sha256: reply.comment_sha256,
				})
			).outcome,
		).toBe("already_answered");
		expect(w.business.replies).toHaveLength(1);
		expect(await auditActions(deps.db)).toContain("review_reply_posted");
	});

	test("another hash, a use turned off, or no kit: nothing is posted", async () => {
		const reply = await oneWaiting();
		expect(
			(
				await decideReply(deps, w.kit, {
					id: reply.id,
					answer: "approve",
					shown_sha256: sha256(`${reply.comment} `),
				})
			).outcome,
		).toBe("changed");
		expect(
			(
				await decideReply(deps, undefined, {
					id: reply.id,
					answer: "approve",
					shown_sha256: reply.comment_sha256,
				})
			).outcome,
		).toBe("refused");
		expect((await setUses(deps, "google_business", ["read_reviews"])).ok).toBe(
			true,
		);
		const off = await decideReply(deps, w.kit, {
			id: reply.id,
			answer: "approve",
			shown_sha256: reply.comment_sha256,
		});
		expect(off).toMatchObject({ outcome: "refused" });
		expect(w.business.replies).toEqual([]);
		// A no needs no connection.
		expect(
			(
				await decideReply(deps, undefined, {
					id: reply.id,
					answer: "decline",
					shown_sha256: reply.comment_sha256,
				})
			).outcome,
		).toBe("declined");
	});

	test("Google failing marks it failed in plain words; it is not retried by itself", async () => {
		const reply = await oneWaiting();
		w.business.failNext = ["rate_limited"];
		const done = await decideReply(deps, w.kit, {
			id: reply.id,
			answer: "approve",
			shown_sha256: reply.comment_sha256,
		});
		expect(done).toMatchObject({ outcome: "failed" });
		const [row] = await deps.db
			.select()
			.from(businessReviewReplies)
			.where(eq(businessReviewReplies.id, reply.id));
		expect(row?.state).toBe("failed");
		expect(w.business.replies).toEqual([]);
	});

	test("the owner's own words replace the waiting reply only against the hash he saw", async () => {
		const reply = await oneWaiting();
		const stale = await changeReply(deps, {
			review_id: reply.review_id,
			text: "Sorry Dana, call me.",
			replacing: { id: reply.id, shown_sha256: sha256("other") },
		});
		expect(stale).toEqual({ ok: false, code: "changed" });
		const card = await changeReply(deps, {
			review_id: reply.review_id,
			text: `Refund to ${TEST_CARD}`,
			replacing: { id: reply.id, shown_sha256: reply.comment_sha256 },
		});
		expect(card).toEqual({ ok: false, code: "card_number" });
		const mine = await changeReply(deps, {
			review_id: reply.review_id,
			text: "Sorry Dana, please call me.",
			replacing: { id: reply.id, shown_sha256: reply.comment_sha256 },
		});
		expect(mine.ok).toBe(true);
		const [now] = await waitingReplies(deps);
		expect(now).toMatchObject({
			comment: "Sorry Dana, please call me.",
			written_by: "owner",
		});
		// The old words can no longer be approved.
		expect(
			(
				await decideReply(deps, w.kit, {
					id: reply.id,
					answer: "approve",
					shown_sha256: reply.comment_sha256,
				})
			).outcome,
		).toBe("already_answered");
		// Asking for code's words again while his wait: refused, his stay.
		expect(await writeReplyFor(deps, reply.review_id)).toEqual({
			ok: false,
			code: "already_waiting",
		});
	});

	test("a reply that waited too long is withdrawn, not posted", async () => {
		const reply = await oneWaiting();
		deps.clock.set(new Date(START.getTime() + 15 * 86_400_000));
		expect(
			(
				await decideReply(deps, w.kit, {
					id: reply.id,
					answer: "approve",
					shown_sha256: reply.comment_sha256,
				})
			).outcome,
		).toBe("expired");
		expect(w.business.replies).toEqual([]);
	});

	test("FL-333: a reply that expired while the owner looked is 'expired', even with the list's stale hash", async () => {
		const reply = await oneWaiting();
		deps.clock.set(new Date(START.getTime() + 15 * 86_400_000));
		// The phone's route passes zeros when the reply is no longer in the waiting list.
		expect(
			(
				await decideReply(deps, w.kit, {
					id: reply.id,
					answer: "approve",
					shown_sha256: "0".repeat(64),
				})
			).outcome,
		).toBe("expired");
		expect(w.business.replies).toEqual([]);
	});

	test("the owner closes a low-rating alert himself", async () => {
		const reply = await oneWaiting();
		expect(await closeReviewAlert(deps, reply.review_id)).toBe("closed");
		expect(await closeReviewAlert(deps, reply.review_id)).toBe("already");
		expect(await lowReviewsWaiting(deps)).toHaveLength(0);
	});
});

describe("turning it off forgets", () => {
	test("Read reviews off, switching off and disconnecting delete what was read", async () => {
		w.business.reviewsOf.set(LOCATION, [review("r1", 5)]);
		await connectedOn();
		await syncConnection(deps, w.kit, "google_business");
		expect(await deps.db.select().from(businessReviews)).toHaveLength(1);
		await switchConnection(deps, "google_business", false);
		expect(await deps.db.select().from(businessReviews)).toHaveLength(0);
		expect(await deps.db.select().from(businessReviewReplies)).toHaveLength(0);
		await switchConnection(deps, "google_business", true);
		await syncConnection(deps, w.kit, "google_business");
		expect(await deps.db.select().from(businessReviews)).toHaveLength(1);
		const gone = await disconnectConnection(deps, w.kit, "google_business");
		expect(gone.ok).toBe(true);
		expect(await deps.db.select().from(businessReviews)).toHaveLength(0);
	});

	test("Google reviews shares Google's permission with Gmail: disconnecting one keeps the other's grant", async () => {
		await connectedOn();
		const gmail = await connectNow(deps, w, "gmail", ["read_inquiries"]);
		expect(gmail.ok).toBe(true);
		const gone = await disconnectConnection(deps, w.kit, "google_business");
		expect(gone).toMatchObject({ ok: true, revoked: "shared_grant_kept" });
		expect((await w.vault.read("gmail")).ok).toBe(true);
	});
});
