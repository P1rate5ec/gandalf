import {
	type FetchImpl,
	failureOf,
	field,
	request,
	text,
} from "../oauth/http.js";
import type { AccessToken, ApiResult } from "../oauth/port.js";
import {
	type BusinessAccount,
	type BusinessLocation,
	type BusinessProfilePort,
	type GoogleReview,
	LOCATION_PATH,
	MAX_REPLY_BYTES,
	type PostedReply,
	REVIEW_PATH,
	type ReviewPage,
} from "./port.js";

/*
 * Google Business Profile over HTTPS (D-167; sources and dates in docs/research/2026-12-13-reviews.md),
 * all with the one scope https://www.googleapis.com/auth/business.manage:
 *   Account Management API v1    GET /v1/accounts
 *   Business Information API v1  GET /v1/{accounts/*}/locations?readMask=name,title
 *   My Business API v4.9         GET /v4/{accounts/*\/locations/*}/reviews (pageSize at most 50)
 *                                PUT /v4/{accounts/*\/locations/*\/reviews/*}/reply {"comment"}
 * v4.9 is used because its reviews methods are generally available with no deprecation announced
 * (read 2026-12-13); the newer Business Profile Reviews API is v1alpha. Only this file knows which.
 * Names are checked against fixed patterns before they are put in a path.
 */

export const ACCOUNTS_API =
	"https://mybusinessaccountmanagement.googleapis.com/v1";
export const INFORMATION_API =
	"https://mybusinessbusinessinformation.googleapis.com/v1";
export const REVIEWS_API = "https://mybusiness.googleapis.com/v4";

const ACCOUNT = /^accounts\/[0-9A-Za-z_-]{1,64}$/;
const LOCATION = /^locations\/[0-9A-Za-z_-]{1,64}$/;
const PAGE_TOKEN = /^[\x21-\x7e]{1,1000}$/;
const STARS: Readonly<Record<string, number>> = {
	ONE: 1,
	TWO: 2,
	THREE: 3,
	FOUR: 4,
	FIVE: 5,
};

const when = (value: unknown): Date | null => {
	if (typeof value !== "string") return null;
	const at = new Date(value);
	return Number.isNaN(at.getTime()) ? null : at;
};

const plain = (value: string | null, max: number): string | null =>
	value === null ? null : value.replace(/\p{Cc}+/gu, " ").slice(0, max);

/** The star rating, from v4.9's enum or v1alpha's integer; null when not one of 1 to 5. */
export function starsOf(value: unknown): number | null {
	if (typeof value === "string") return STARS[value] ?? null;
	if (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= 1 &&
		value <= 5
	)
		return value;
	return null;
}

/** One review from Google's JSON, or undefined when it is not one. */
export function reviewOf(json: unknown): GoogleReview | undefined {
	const name = text(json, "name");
	const created = when(field(json, "createTime"));
	if (name === null || !REVIEW_PATH.test(name) || created === null)
		return undefined;
	const reply = field(json, "reviewReply");
	const replyText = text(reply, "comment");
	return {
		name,
		reviewer: plain(text(field(json, "reviewer"), "displayName"), 100),
		rating: starsOf(field(json, "starRating")),
		comment: plain(text(json, "comment"), 4000),
		created_at: created,
		updated_at: when(field(json, "updateTime")) ?? created,
		reply:
			replyText === null
				? null
				: {
						comment: replyText.slice(0, MAX_REPLY_BYTES),
						updated_at: when(field(reply, "updateTime")),
						state: text(reply, "reviewReplyState"),
					},
	};
}

export class HttpBusinessProfile implements BusinessProfilePort {
	constructor(
		private readonly token: AccessToken,
		private readonly fetchImpl: FetchImpl = fetch,
		private readonly bases = {
			accounts: ACCOUNTS_API,
			information: INFORMATION_API,
			reviews: REVIEWS_API,
		},
	) {}

	private async call<T>(
		method: "GET" | "PUT",
		url: string,
		read: (json: unknown) => T | undefined,
		body?: unknown,
	): Promise<ApiResult<T>> {
		const answer = await request(this.fetchImpl, url, {
			method,
			headers: {
				authorization: `Bearer ${await this.token()}`,
				...(body === undefined ? {} : { "content-type": "application/json" }),
			},
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
		if (!answer.ok) return answer;
		if (answer.status < 200 || answer.status >= 300)
			return { ok: false, code: failureOf(answer.status) };
		const value = read(answer.json);
		return value === undefined
			? { ok: false, code: "bad_answer" }
			: { ok: true, value };
	}

	accounts() {
		return this.call(
			"GET",
			`${this.bases.accounts}/accounts?pageSize=20`,
			(json): BusinessAccount[] | undefined => {
				const items = field(json, "accounts");
				if (items === undefined) return [];
				if (!Array.isArray(items)) return undefined;
				return items.flatMap((a) => {
					const name = text(a, "name");
					if (name === null || !ACCOUNT.test(name)) return [];
					return [{ name, title: plain(text(a, "accountName"), 100) ?? name }];
				});
			},
		);
	}

	locations(account: string) {
		if (!ACCOUNT.test(account))
			return Promise.resolve({
				ok: false as const,
				code: "not_found" as const,
			});
		return this.call(
			"GET",
			`${this.bases.information}/${account}/locations?readMask=name,title&pageSize=100`,
			(json): BusinessLocation[] | undefined => {
				const items = field(json, "locations");
				if (items === undefined) return [];
				if (!Array.isArray(items)) return undefined;
				return items.flatMap((l) => {
					const name = text(l, "name");
					if (name === null || !LOCATION.test(name)) return [];
					return [{ name, title: plain(text(l, "title"), 100) ?? name }];
				});
			},
		);
	}

	reviews(location: string, page: string | null) {
		if (
			!LOCATION_PATH.test(location) ||
			(page !== null && !PAGE_TOKEN.test(page))
		)
			return Promise.resolve({
				ok: false as const,
				code: "not_found" as const,
			});
		const query = new URLSearchParams({
			pageSize: "50",
			orderBy: "updateTime desc",
			...(page === null ? {} : { pageToken: page }),
		});
		return this.call(
			"GET",
			`${this.bases.reviews}/${location}/reviews?${query.toString()}`,
			(json): ReviewPage | undefined => {
				const items = field(json, "reviews");
				// An unverified location answers an empty list (no "reviews" field).
				if (items !== undefined && !Array.isArray(items)) return undefined;
				const reviews = (items ?? []).flatMap((r: unknown) => {
					const one = reviewOf(r);
					return one === undefined ? [] : [one];
				});
				const next = text(json, "nextPageToken");
				return {
					reviews,
					next_page: next !== null && PAGE_TOKEN.test(next) ? next : null,
				};
			},
		);
	}

	putReply(review: string, comment: string) {
		if (
			!REVIEW_PATH.test(review) ||
			comment.trim() === "" ||
			Buffer.byteLength(comment, "utf8") > MAX_REPLY_BYTES
		)
			return Promise.resolve({
				ok: false as const,
				code: "not_found" as const,
			});
		return this.call(
			"PUT",
			`${this.bases.reviews}/${review}/reply`,
			(json): PostedReply | undefined =>
				text(json, "comment") === null
					? undefined
					: {
							updated_at: when(field(json, "updateTime")),
							state: text(json, "reviewReplyState"),
						},
			{ comment },
		);
	}
}
