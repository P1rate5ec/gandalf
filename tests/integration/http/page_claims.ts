import { OFFICE_LIST_PAGES } from "../../../src/http/admin/pages_office.js";
import { PLACES } from "../../../src/http/admin/places.js";

/*
 * What no page may say about sending (C2, C3). No page reads whether one message went out, so a
 * page may claim neither that something went out nor that nothing does.
 */

const CLAIMS: readonly RegExp[] = [
	/\bnot (?:yet )?sent\b/i,
	/no provider is connected/i,
	/\bnothing\b[^.<]{0,40}\b(?:leaves?|goes out)\b/i,
	/\bnothing\b[^.<]{0,40}\b(?:is|are|was|were|gets|will be)\b[^.<]{0,30}\b(?:sent|posted|charged|messaged)\b/i,
	/\b(?:sent together|was sent with)\b/i,
];

/** The claims a page makes, in its own words or its attributes. The style sheet is left out. */
export function claimsAboutSending(page: string): string[] {
	const body = page.replace(/<style>[\s\S]*?<\/style>/, "");
	return CLAIMS.flatMap((claim) => {
		const hit = claim.exec(body);
		return hit === null ? [] : [hit[0]];
	});
}

/**
 * A page without the one claim F-02 rules on: "Test mode: nothing is sent", whole, where the page
 * read that the worker is off (`readRunning`). Only for the pages that show the strip.
 */
export const withoutTestMode = (page: string): string =>
	page.replaceAll("Test mode: nothing is sent", "");

/** The pages that read it. */
export const CLOCK_PAGES =
	/^\/(?:functions|follow-ups(?:\/outbox\/[0-9a-f-]+)?|approvals(?:\/[a-z0-9/-]+)?)$/;

/** Every list page of the navigation. */
export const listPages = (): string[] => [
	...new Set([
		...PLACES.flatMap((place) => place.tabs.map((tab) => tab.href)),
		...OFFICE_LIST_PAGES.map((page) => page.path),
		"/more",
	]),
];
