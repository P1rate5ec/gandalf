import type { AccessToken, ApiResult } from "../oauth/port.js";

/*
 * Google Business Profile, as Gandalf may use it (D-167): find the owner's business (accounts, then
 * locations), read its reviews, and put one reply the owner approved on one review. Nothing else is
 * changed; a reply is never deleted from here. Sources and dates in
 * docs/research/2026-12-13-reviews.md.
 */

export interface BusinessAccount {
	/** `accounts/{id}`. */
	readonly name: string;
	readonly title: string;
}

export interface BusinessLocation {
	/** `locations/{id}` as the Business Information API names it. */
	readonly name: string;
	readonly title: string;
}

export interface GoogleReview {
	/** `accounts/{a}/locations/{l}/reviews/{r}`: the id a reply is put on. */
	readonly name: string;
	readonly reviewer: string | null;
	/** 1 to 5; null when Google did not say (STAR_RATING_UNSPECIFIED). */
	readonly rating: number | null;
	readonly comment: string | null;
	readonly created_at: Date;
	readonly updated_at: Date;
	readonly reply: {
		readonly comment: string;
		readonly updated_at: Date | null;
		/** PENDING, APPROVED or REJECTED (Google moderates replies); null when not said. */
		readonly state: string | null;
	} | null;
}

export interface ReviewPage {
	readonly reviews: readonly GoogleReview[];
	readonly next_page: string | null;
}

export interface PostedReply {
	readonly updated_at: Date | null;
	readonly state: string | null;
}

export interface BusinessProfilePort {
	accounts(): Promise<ApiResult<BusinessAccount[]>>;
	locations(account: string): Promise<ApiResult<BusinessLocation[]>>;
	/** Newest first, one page; `location` is `accounts/{a}/locations/{l}`. */
	reviews(
		location: string,
		page: string | null,
	): Promise<ApiResult<ReviewPage>>;
	/** Creates the reply, or replaces the one there. */
	putReply(review: string, comment: string): Promise<ApiResult<PostedReply>>;
}

export type BusinessProfileFactory = (
	token: AccessToken,
) => BusinessProfilePort;

/** `accounts/{a}/locations/{l}`: the parent the v4.9 reviews methods take. */
export const LOCATION_PATH =
	/^accounts\/[0-9A-Za-z_-]{1,64}\/locations\/[0-9A-Za-z_-]{1,64}$/;
/** A review's name under such a parent. */
export const REVIEW_PATH =
	/^accounts\/[0-9A-Za-z_-]{1,64}\/locations\/[0-9A-Za-z_-]{1,64}\/reviews\/[0-9A-Za-z_-]{1,200}$/;
/** Google's limit for a reply's comment (ReviewReply.comment, 4096 bytes). */
export const MAX_REPLY_BYTES = 4096;
