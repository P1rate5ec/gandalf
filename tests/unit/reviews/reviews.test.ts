import { describe, expect, test } from "vitest";
import {
	HttpBusinessProfile,
	reviewOf,
	starsOf,
} from "../../../src/adapters/google_business/http.js";
import {
	checkReply,
	draftReply,
	isLowRating,
	reviewerFirstName,
	starsWords,
} from "../../../src/domain/reviews/index.js";

const NAME = "accounts/1001/locations/2002/reviews/abc";

describe("the reply code writes", () => {
	test("thanks by rating band, never repeats the review, names no price", () => {
		const five = draftReply({
			rating: 5,
			reviewer: "Dana Whitfield",
			business_name: "Birchline Builders",
		});
		expect(five).toMatch(/^Hi Dana,\n\nThank you for the kind review\./);
		const one = draftReply({
			rating: 1,
			reviewer: "J.",
			business_name: null,
		});
		expect(one.startsWith("Hello,\n\n")).toBe(true);
		expect(one).toMatch(/get in touch with us directly/);
		for (const r of [null, 1, 2, 3, 4, 5]) {
			const text = draftReply({
				rating: r,
				reviewer: null,
				business_name: "B",
			});
			expect(text).not.toMatch(/\$|\d|discount|refund|free/i);
			expect(checkReply(text).ok).toBe(true);
		}
	});

	test("first names are taken only when they are plainly a name", () => {
		expect(reviewerFirstName("Zoë O'Neil")).toBe("Zoë");
		expect(reviewerFirstName("A Google User")).toBe("A");
		expect(reviewerFirstName("http://spam")).toBeNull();
		expect(reviewerFirstName(null)).toBeNull();
	});

	test("the gate refuses empty, too long, card numbers and control characters", () => {
		expect(checkReply("  ")).toEqual({ ok: false, problem: "empty" });
		expect(checkReply("é".repeat(2049))).toEqual({
			ok: false,
			problem: "too_long",
		});
		expect(checkReply("Card 4111 1111 1111 1111 please")).toEqual({
			ok: false,
			problem: "card_number",
		});
		expect(checkReply("bell\u0007")).toEqual({ ok: false, problem: "control" });
		expect(checkReply("Thanks!\nLine two\ttab")).toEqual({
			ok: true,
			text: "Thanks!\nLine two\ttab",
		});
	});

	test("low means one or two stars", () => {
		expect([1, 2, 3, 5, null].map(isLowRating)).toEqual([
			true,
			true,
			false,
			false,
			false,
		]);
		expect(starsWords(1)).toBe("1 star");
		expect(starsWords(null)).toBe("No star rating");
	});
});

describe("Google's answers read by the adapter", () => {
	test("v4.9 enum and v1alpha integer ratings; anything else is unknown", () => {
		expect(
			["ONE", "FIVE", 3, "STAR_RATING_UNSPECIFIED", 6, "5"].map(starsOf),
		).toEqual([1, 5, 3, null, null, null]);
	});

	test("a review with a name that is not one is dropped", () => {
		expect(
			reviewOf({
				name: "accounts/1/../reviews/x",
				createTime: "2030-01-01T00:00:00Z",
			}),
		).toBeUndefined();
		const r = reviewOf({
			name: NAME,
			starRating: "TWO",
			comment: "late\u0000",
			createTime: "2030-01-01T00:00:00Z",
			reviewer: { displayName: "Sam" },
			reviewReply: { comment: "Sorry", reviewReplyState: "PENDING" },
		});
		expect(r).toMatchObject({
			rating: 2,
			comment: "late ",
			reviewer: "Sam",
			reply: { comment: "Sorry", state: "PENDING" },
		});
	});

	test("lists and replies with the bearer token, the right paths and methods", async () => {
		const seen: {
			url: string;
			method: string;
			body?: string;
			auth?: string;
		}[] = [];
		const fetchImpl = (async (url: string, init: RequestInit) => {
			const headers = init.headers as Record<string, string>;
			seen.push({
				url,
				method: String(init.method),
				...(typeof init.body === "string" ? { body: init.body } : {}),
				...(headers.authorization === undefined
					? {}
					: { auth: headers.authorization }),
			});
			const json = url.includes("/reply")
				? { comment: "Thanks", reviewReplyState: "PENDING" }
				: {
						reviews: [
							{
								name: NAME,
								starRating: "FIVE",
								createTime: "2030-01-01T00:00:00Z",
							},
						],
						nextPageToken: "p2",
					};
			return new Response(JSON.stringify(json), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		}) as typeof fetch;
		const api = new HttpBusinessProfile(async () => "tok", fetchImpl);
		const page = await api.reviews("accounts/1001/locations/2002", null);
		expect(page.ok && page.value.reviews.length).toBe(1);
		expect(page.ok && page.value.next_page).toBe("p2");
		const put = await api.putReply(NAME, "Thanks");
		expect(put).toEqual({
			ok: true,
			value: { updated_at: null, state: "PENDING" },
		});
		expect(seen[0]?.url).toBe(
			"https://mybusiness.googleapis.com/v4/accounts/1001/locations/2002/reviews?pageSize=50&orderBy=updateTime+desc",
		);
		expect(seen[1]).toMatchObject({
			url: `https://mybusiness.googleapis.com/v4/${NAME}/reply`,
			method: "PUT",
			body: '{"comment":"Thanks"}',
			auth: "Bearer tok",
		});
		// A name that is not one never reaches a path.
		expect(
			await api.putReply("accounts/1/locations/2/reviews/../x", "Hi"),
		).toEqual({
			ok: false,
			code: "not_found",
		});
		expect(seen).toHaveLength(2);
	});

	test("a refusal is its kind, never Google's words", async () => {
		const fetchImpl = (async () =>
			new Response(JSON.stringify({ error: { message: "secret detail" } }), {
				status: 403,
			})) as unknown as typeof fetch;
		const api = new HttpBusinessProfile(async () => "tok", fetchImpl);
		expect(await api.accounts()).toEqual({ ok: false, code: "forbidden" });
	});
});
