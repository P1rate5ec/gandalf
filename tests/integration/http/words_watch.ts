import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, expect } from "vitest";
import { PRICE_BOOK_COLUMNS } from "../../../src/domain/office/price_book_csv.js";
import { internalWords, visibleText } from "../cli/preview_checks.js";
import {
	CLOCK_PAGES,
	claimsAboutSending,
	withoutTestMode,
} from "./page_claims.js";

/*
 * Reads every page a test file renders (review M-9): no internal word outside Details, and no
 * claim about sending, on record pages and forms too. Called once at the top of a file; the
 * function it gives back is put on each app, before the app is ready.
 */

type Watch = (app: FastifyInstance) => FastifyInstance;

/** What every page says until the business file names a zone; it is asserted elsewhere. */
const NO_ZONE = "Time zone not set: times are in UTC.";

/** The columns an imported file must have, named as the file names them. */
const COLUMNS = new RegExp(`\\b(?:${PRICE_BOOK_COLUMNS.join("|")})\\b`, "g");

/** What is wrong with a page's words; a print sheet is a customer's, not the owner's. */
export function pageHits(url: string, body: string): string[] {
	if (!body.startsWith("<!doctype html>")) return [];
	return [
		...(url.endsWith("/print")
			? []
			: [
					...(body.includes("entered by the owner")
						? ["a mark of the program as the owner's words"]
						: []),
					...internalWords(
						(url === "/office/price-book-import"
							? body.replace(COLUMNS, "column")
							: body
						).replaceAll(NO_ZONE, ""),
					),
					...visibleText(body)
						.filter((seen) => /\bthe owner\b/i.test(seen.text))
						.map((seen) => `the owner: ${seen.text}`),
				]),
		...claimsAboutSending(CLOCK_PAGES.test(url) ? withoutTestMode(body) : body),
	].map((hit) => `${url}: ${hit}`);
}

export function watchWords(atLeast: number): Watch {
	const hits = new Set<string>();
	const read = new Set<string>();
	afterEach(() => {
		const found = [...hits];
		hits.clear();
		expect(found).toEqual([]);
	});
	afterAll(() => {
		expect(read.size, "pages read").toBeGreaterThanOrEqual(atLeast);
	});
	return (app) => {
		app.addHook("onSend", async (request, reply, payload) => {
			const type = String(reply.getHeader("content-type") ?? "");
			if (!type.startsWith("text/html") || typeof payload !== "string")
				return payload;
			read.add(request.url);
			for (const hit of pageHits(request.url, payload)) hits.add(hit);
			return payload;
		});
		return app;
	};
}
