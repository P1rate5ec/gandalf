import type { FetchOutcome, FetchRequest, WebsiteFetcher } from "./port.js";

/**
 * A website from a table, for tests and practice runs: each address answers a fixed outcome, and
 * every request is recorded. An address not in the table is a 404. The caller's `may_follow` is
 * asked as the real adapter asks it.
 */
export class FakeWebsite implements WebsiteFetcher {
	readonly asked: string[] = [];

	constructor(
		private readonly pages: Readonly<
			Record<string, FetchOutcome | { html: string } | { text: string }>
		>,
	) {}

	async fetch(request: FetchRequest): Promise<FetchOutcome> {
		const href = request.url.href;
		this.asked.push(href);
		if (request.signal.aborted) return { ok: false, code: "timeout" };
		if (!request.may_follow(request.url))
			return { ok: false, code: "redirect_refused" };
		const page = this.pages[href];
		if (page === undefined)
			return { ok: false, code: "http_error", status: 404 };
		if ("html" in page)
			return {
				ok: true,
				page: {
					url: href,
					status: 200,
					content_type: "text/html",
					body: page.html,
					truncated: false,
				},
			};
		if ("text" in page)
			return {
				ok: true,
				page: {
					url: href,
					status: 200,
					content_type: "text/plain",
					body: page.text,
					truncated: false,
				},
			};
		return page;
	}
}
