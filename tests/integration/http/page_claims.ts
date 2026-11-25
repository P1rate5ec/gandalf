import { OFFICE_LIST_PAGES } from "../../../src/http/admin/pages_office.js";
import { PLACES } from "../../../src/http/admin/places.js";

/*
 * What no page may say about sending (C2, C3). Nothing on record says whether the sending
 * worker is on, so a page may claim neither that something went out nor that nothing does.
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

/** Every list page of the navigation. */
export const listPages = (): string[] => [
	...new Set([
		...PLACES.flatMap((place) => place.tabs.map((tab) => tab.href)),
		...OFFICE_LIST_PAGES.map((page) => page.path),
		"/more",
	]),
];
