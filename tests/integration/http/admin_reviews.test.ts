import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { GoogleReview } from "../../../src/adapters/google_business/port.js";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import { switchConnection } from "../../../src/services/connections/records.js";
import { syncConnection } from "../../../src/services/connections/sync.js";
import { weeklyBriefSettings } from "../../../src/services/reports/weekly_brief.js";
import { waitingReplies } from "../../../src/services/reviews/replies.js";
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

/* The desktop Reviews and Reports pages (D-167). */

let deps: TestDeps;
let app: FastifyInstance;
let w: FakeWorld;
const LOCATION = "accounts/1001/locations/2002";

const review = (id: string, rating: number, comment: string): GoogleReview => ({
	name: `${LOCATION}/reviews/${id}`,
	reviewer: "Dana Whitfield",
	rating,
	comment,
	created_at: new Date(START.getTime() - 86_400_000),
	updated_at: new Date(START.getTime() - 86_400_000),
	reply: null,
});

beforeEach(async () => {
	deps = await createTestDeps({
		...SCHEDULING_CONFIG,
		business: { name: "Birchline Builders" },
	});
	deps.clock.set(START);
	w = fakeWorld();
	app = buildAdminApp({
		services: deps,
		login: await buildFixtureLogin(),
		connections: w.kit,
	});
	await app.ready();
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

async function withReviews(uses = ["read_reviews", "reply_reviews"]) {
	w.business.reviewsOf.set(LOCATION, [
		review("r1", 1, `Late again ${XSS_SCRIPT}`),
		review("r2", 5, "Great porch."),
	]);
	expect((await connectNow(deps, w, "google_business", uses)).ok).toBe(true);
	expect((await switchConnection(deps, "google_business", true)).ok).toBe(true);
	expect((await syncConnection(deps, w.kit, "google_business")).outcome).toBe(
		"ok",
	);
}

describe("the Reviews page", () => {
	test("behind the login; says how to connect when nothing is connected", async () => {
		expect(
			(await app.inject({ method: "GET", url: "/reviews" })).statusCode,
		).toBe(401);
		const page = await get("/reviews");
		expect(page.statusCode).toBe(200);
		expect(page.body).toContain("pnpm connect google_business");
	});

	test("shows reviews escaped, with the waiting reply; a wrong hash posts nothing; the right one posts", async () => {
		await withReviews();
		const page = await get("/reviews");
		expect(page.statusCode).toBe(200);
		expect(page.body).toContain("Dana Whitfield");
		expect(page.body).not.toContain(XSS_SCRIPT);
		expect(page.body).toContain("Post on Google");
		const waiting = await waitingReplies(deps);
		const low = waiting.find((r) => r.rating === 1);
		expect(low).toBeDefined();
		if (low === undefined) return;
		// Cross-site: refused.
		expect(
			(
				await post(
					`/reviews/replies/${low.id}`,
					{ answer: "approve", shown_sha256: low.comment_sha256 },
					{},
				)
			).statusCode,
		).toBe(403);
		const wrong = await post(`/reviews/replies/${low.id}`, {
			answer: "approve",
			shown_sha256: "0".repeat(64),
		});
		expect(wrong.statusCode).toBe(409);
		expect(w.business.replies).toEqual([]);
		const right = await post(`/reviews/replies/${low.id}`, {
			answer: "approve",
			shown_sha256: low.comment_sha256,
		});
		expect(right.statusCode).toBe(200);
		expect(w.business.replies).toHaveLength(1);
		expect(w.business.replies[0]?.comment).toBe(low.comment);
	});

	test("with replying off, a yes is refused and nothing is posted", async () => {
		await withReviews(["read_reviews"]);
		const [one] = await waitingReplies(deps);
		expect(one).toBeDefined();
		if (one === undefined) return;
		const done = await post(`/reviews/replies/${one.id}`, {
			answer: "approve",
			shown_sha256: one.comment_sha256,
		});
		expect(done.statusCode).toBe(409);
		expect(w.business.replies).toEqual([]);
	});

	test("his own words replace the draft; a stale hash is refused", async () => {
		await withReviews();
		const [one] = await waitingReplies(deps);
		if (one === undefined) throw new Error("no reply waiting");
		const stale = await post(`/reviews/${one.review_id}/reply`, {
			text: "Thanks, Dana.",
			replacing_id: one.id,
			shown_sha256: "f".repeat(64),
		});
		expect(stale.statusCode).toBe(409);
		const ok = await post(`/reviews/${one.review_id}/reply`, {
			text: "Thanks, Dana.",
			replacing_id: one.id,
			shown_sha256: one.comment_sha256,
		});
		expect(ok.statusCode).toBe(303);
		const now = (await waitingReplies(deps)).find(
			(r) => r.review_id === one.review_id,
		);
		expect(now?.comment).toBe("Thanks, Dana.");
		expect(w.business.replies).toEqual([]);
	});
});

describe("the Reports page", () => {
	test("renders the charts, the numbers table and the brief form; refuses a bad period", async () => {
		const page = await get("/reports");
		expect(page.statusCode).toBe(200);
		expect(page.body).toContain("The numbers");
		expect(page.body).toContain('role="img"');
		expect(page.body).toContain('action="/reports/weekly-brief"');
		expect((await get("/reports?period=month")).statusCode).toBe(200);
		expect((await get("/reports?period=year")).statusCode).toBe(400);
	});

	test("the weekly brief's day and time are saved; a bad time is refused", async () => {
		const bad = await post("/reports/weekly-brief", {
			enabled: "on",
			weekday: "4",
			at: "25:00",
		});
		expect(bad.statusCode).toBe(422);
		expect((await weeklyBriefSettings(deps)).enabled).toBe(false);
		const ok = await post("/reports/weekly-brief", {
			enabled: "on",
			weekday: "4",
			at: "07:30",
		});
		expect(ok.statusCode).toBe(303);
		expect(await weeklyBriefSettings(deps)).toMatchObject({
			enabled: true,
			weekday: 4,
			at: "07:30",
		});
	});
});
