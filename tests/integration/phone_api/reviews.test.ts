// The "reviews" section of the phone API (lane reviews, D-167): Google reviews with replies waiting in
// the one approvals list (kind `review`), the owner's own words, low-rating alerts, reports by week
// or month, and the weekly brief's day and time.
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { GoogleReview } from "../../../src/adapters/google_business/port.js";
import { switchConnection } from "../../../src/services/connections/records.js";
import { syncConnection } from "../../../src/services/connections/sync.js";
import {
	connectNow,
	type FakeWorld,
	fakeWorld,
} from "../connections/support.js";
import { START } from "../services/support.js";
import { type Harness, harness } from "./support.js";

let h: Harness;
let w: FakeWorld;
const LOCATION = "accounts/1001/locations/2002";
const sha = (text: string) =>
	createHash("sha256").update(text, "utf8").digest("hex");

const review = (id: string, rating: number): GoogleReview => ({
	name: `${LOCATION}/reviews/${id}`,
	reviewer: "Dana Whitfield",
	rating,
	comment: "Porch done.",
	created_at: new Date(START.getTime() - 86_400_000),
	updated_at: new Date(START.getTime() - 86_400_000),
	reply: null,
});

beforeEach(async () => {
	w = fakeWorld();
	h = await harness({ connections: w.kit });
	h.deps.clock.set(START);
});
afterEach(async () => {
	await h.close();
});

async function readReviews(uses = ["read_reviews", "reply_reviews"]) {
	w.business.reviewsOf.set(LOCATION, [review("r1", 1), review("r2", 5)]);
	expect((await connectNow(h.deps, w, "google_business", uses)).ok).toBe(true);
	await switchConnection(h.deps, "google_business", true);
	await syncConnection(h.deps, w.kit, "google_business");
}

describe("GET /reviews", () => {
	test("not connected: empty, with the command to run on the computer", async () => {
		const res = await h.get("/reviews");
		expect(res.status).toBe(200);
		expect(res.body.connection).toEqual({
			state: "not_connected",
			reading: false,
			can_reply: false,
			business: null,
			connect_command: "pnpm connect google_business",
		});
		expect(res.body.reviews).toEqual([]);
		expect(res.body.summary.average_tenths).toBeNull();
	});

	test("reviews, the low one flagged, each reply's words and hash the same as in /approvals", async () => {
		await readReviews();
		const res = await h.get("/reviews");
		expect(res.body.summary).toMatchObject({
			total: 2,
			average_tenths: 30,
			low_waiting: 1,
			replies_waiting: 2,
		});
		const low = res.body.reviews.find(
			(r: { rating: number }) => r.rating === 1,
		);
		expect(low.needs_you).toBe(true);
		expect(low.waiting.payload_sha256).toBe(sha(low.waiting.payload));
		const list = await h.get("/approvals");
		const item = list.body.approvals.find(
			(a: { id: string }) => a.id === low.waiting.approval_id,
		);
		expect(item).toMatchObject({
			kind: "review",
			title: "Post this reply on Google?",
			summary: "Dana Whitfield, 1 star",
			payload: low.waiting.payload,
			payload_sha256: low.waiting.payload_sha256,
			needs_face_id: true,
		});
	});
});

describe("answering a reply through /approvals", () => {
	test("a yes to the shown hash posts exactly the words once; another hash changes nothing", async () => {
		await readReviews();
		const low = (await h.get("/reviews")).body.reviews.find(
			(r: { rating: number }) => r.rating === 1,
		);
		const id = low.waiting.approval_id;
		expect(
			(
				await h.post(`/approvals/${id}`, {
					answer: "approve",
					shown_sha256: sha("x"),
				})
			).body,
		).toEqual({ outcome: "changed" });
		expect(w.business.replies).toEqual([]);
		expect(
			(
				await h.post(`/approvals/${id}`, {
					answer: "approve",
					shown_sha256: low.waiting.payload_sha256,
				})
			).body,
		).toEqual({ outcome: "approved" });
		expect(w.business.replies).toEqual([
			{ review: `${LOCATION}/reviews/r1`, comment: low.waiting.payload },
		]);
		const after = (await h.get("/reviews")).body.reviews.find(
			(r: { rating: number }) => r.rating === 1,
		);
		expect(after).toMatchObject({ needs_you: false, waiting: null });
		expect(after.reply.state).toBe("PENDING");
	});

	test("with Post replies off a yes is refused and nothing is posted", async () => {
		await readReviews(["read_reviews"]);
		const one = (await h.get("/reviews")).body.reviews[0];
		expect(
			(
				await h.post(`/approvals/${one.waiting.approval_id}`, {
					answer: "approve",
					shown_sha256: one.waiting.payload_sha256,
				})
			).body,
		).toEqual({ outcome: "refused" });
		expect(w.business.replies).toEqual([]);
	});
});

describe("the owner's own words and alerts", () => {
	test("a change against the shown hash replaces the waiting reply; a stale one is 409", async () => {
		await readReviews();
		const one = (await h.get("/reviews")).body.reviews.find(
			(r: { rating: number }) => r.rating === 1,
		);
		const stale = await h.post(`/reviews/${one.id}/reply`, {
			text: "Sorry Dana.",
			replacing: {
				approval_id: one.waiting.approval_id,
				shown_sha256: sha("old"),
			},
		});
		expect(stale.status).toBe(409);
		const card = await h.post(`/reviews/${one.id}/reply`, {
			text: "Refund to 4111 1111 1111 1111",
			replacing: {
				approval_id: one.waiting.approval_id,
				shown_sha256: one.waiting.payload_sha256,
			},
		});
		expect(card.status).toBe(422);
		expect(card.body.error).toBe("bad_reply");
		const mine = await h.post(`/reviews/${one.id}/reply`, {
			text: "Sorry Dana, please call me.",
			replacing: {
				approval_id: one.waiting.approval_id,
				shown_sha256: one.waiting.payload_sha256,
			},
		});
		expect(mine.status).toBe(200);
		expect(mine.body.review.waiting).toMatchObject({
			payload: "Sorry Dana, please call me.",
			written_by: "owner",
		});
		expect(mine.body.review.waiting.approval_id).not.toBe(
			one.waiting.approval_id,
		);
		const again = await h.post(`/reviews/${one.id}/write`, {});
		expect(again.status).toBe(409);
	});

	test("seen closes a low-rating alert", async () => {
		await readReviews();
		const one = (await h.get("/reviews")).body.reviews.find(
			(r: { rating: number }) => r.rating === 1,
		);
		expect((await h.post(`/reviews/${one.id}/seen`, {})).body).toEqual({
			seen: true,
			already: false,
		});
		expect((await h.get("/reviews")).body.summary.low_waiting).toBe(0);
		expect((await h.post("/reviews/not-an-id/seen", {})).status).toBe(404);
	});
});

describe("reports and the weekly brief", () => {
	test("GET /reports by week and month, money as Money", async () => {
		const week = await h.get("/reports?period=week&count=2");
		expect(week.status).toBe(200);
		expect(week.body.rows).toHaveLength(2);
		expect(week.body.rows[1]).toMatchObject({
			key: "2030-01-07",
			label: "Week of Mon 7 Jan",
			partial: true,
			money: { invoiced: [], paid: [] },
		});
		expect(week.body.timezone).toBe("America/Toronto");
		const month = await h.get("/reports?period=month");
		expect(month.body.rows).toHaveLength(6);
		expect((await h.get("/reports?period=year")).status).toBe(400);
		expect((await h.get("/reports?count=40")).status).toBe(400);
	});

	test("the weekly brief: off with a preview; set a day and time; a bad one refused", async () => {
		const first = await h.get("/reports/weekly-brief");
		expect(first.body.settings).toMatchObject({ enabled: false, at: "08:00" });
		expect(first.body.preview).toMatch(/^Your week:/);
		const set = await h.post("/reports/weekly-brief", {
			enabled: true,
			weekday: 5,
			at: "16:30",
		});
		expect(set.status).toBe(200);
		expect(set.body.settings).toMatchObject({
			enabled: true,
			weekday: 5,
			at: "16:30",
			when_words: "On: Fridays at 16:30, America/Toronto",
			next_at: "2030-01-11T21:30:00.000Z",
		});
		const bad = await h.post("/reports/weekly-brief", {
			enabled: true,
			weekday: 1,
			at: "25:00",
		});
		expect(bad.status).toBe(422);
		expect(bad.body.error).toBe("bad_time");
	});
});
