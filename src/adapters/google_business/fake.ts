import type { ApiFailure, ApiResult } from "../oauth/port.js";
import type {
	BusinessAccount,
	BusinessLocation,
	BusinessProfilePort,
	GoogleReview,
	PostedReply,
	ReviewPage,
} from "./port.js";

/** An in-memory Google Business Profile for tests and the practice drive. Everything is made up. */
export class FakeBusinessProfile implements BusinessProfilePort {
	accountList: BusinessAccount[] = [
		{ name: "accounts/1001", title: "Birchline Builders" },
	];
	locationList = new Map<string, BusinessLocation[]>([
		[
			"accounts/1001",
			[{ name: "locations/2002", title: "Birchline Builders" }],
		],
	]);
	/** Reviews by `accounts/{a}/locations/{l}`, in the order Google would give them. */
	readonly reviewsOf = new Map<string, GoogleReview[]>();
	/** Reviews per page. */
	pageSize = 50;
	readonly replies: { review: string; comment: string }[] = [];
	readonly calls: string[] = [];
	failNext: ApiFailure[] = [];

	private fail<T>(name: string): ApiResult<T> | undefined {
		this.calls.push(name);
		const code = this.failNext.shift();
		return code === undefined ? undefined : { ok: false, code };
	}

	async accounts() {
		return (
			this.fail<BusinessAccount[]>("accounts") ?? {
				ok: true as const,
				value: [...this.accountList],
			}
		);
	}

	async locations(account: string) {
		return (
			this.fail<BusinessLocation[]>("locations") ?? {
				ok: true as const,
				value: [...(this.locationList.get(account) ?? [])],
			}
		);
	}

	async reviews(location: string, page: string | null) {
		const failed = this.fail<ReviewPage>("reviews");
		if (failed !== undefined) return failed;
		const all = this.reviewsOf.get(location) ?? [];
		const start = page === null ? 0 : Number(page);
		const end = start + this.pageSize;
		return {
			ok: true as const,
			value: {
				reviews: all.slice(start, end),
				next_page: end < all.length ? String(end) : null,
			},
		};
	}

	async putReply(review: string, comment: string) {
		const failed = this.fail<PostedReply>("putReply");
		if (failed !== undefined) return failed;
		this.replies.push({ review, comment });
		for (const list of this.reviewsOf.values()) {
			const at = list.findIndex((r) => r.name === review);
			const found = list[at];
			if (found !== undefined)
				list[at] = {
					...found,
					reply: { comment, updated_at: new Date(0), state: "PENDING" },
				};
		}
		return {
			ok: true as const,
			value: { updated_at: null, state: "PENDING" },
		};
	}
}
