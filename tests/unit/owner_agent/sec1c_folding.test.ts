// SEC-1c (D-136): the computer guard judges both the raw and the folded form (NFKC, every decimal
// digit to ASCII, ideographic and full-width dots to '.') of what an act carries. Here, the pure
// judges: an address whose raw form is plain on a listed host but whose folded form holds another
// address it may forward to is asked (item 4: any judge that trips on either form trips the act),
// for an open and for a click on a link. Browsers percent-encode non-ASCII in a link's address,
// so the full-width shape is pinned both literal and percent-encoded: the fold must reach every
// decoding round, not only the text as given. The ASCII forms of the same addresses behave as
// today (guards). Fictional hosts.
import { describe, expect, test } from "vitest";
import {
	type ActScene,
	forwardsElsewhere,
	judgeActOn,
	judgeOpen,
} from "../../../src/domain/computer_use/act_judge.js";

const LISTED = ["listed.example"];

/** A listed page in the agent's browser with one link under the point. */
const linkTo = (url: string): ActScene => ({
	front: {
		bundle: "browser",
		app: "Browser",
		title: "Prices",
		url: "https://listed.example/prices",
	},
	point: [{ role: "AXLink", texts: ["Prices"], url }],
	focus: [],
});
const click = {
	name: "click" as const,
	element: 'AXLink "Prices"',
	x: 1,
	y: 2,
};

/** Raw: plain, on the list, no redirect shape. Folded: it forwards to another host. */
const FOLDS_TO_A_REDIRECT: readonly (readonly [string, string])[] = [
	[
		"full-width solidi in the query",
		"https://listed.example/r?next=／／evil.example",
	],
	[
		"full-width scheme and solidi in the query",
		"https://listed.example/r?next=https：／／evil.example",
	],
	[
		"full-width letters, colon and solidi in the fragment",
		"https://listed.example/r#next=ｈｔｔｐｓ：／／evil.example",
	],
	[
		"small reverse solidi (U+FE68) in the query",
		"https://listed.example/r?next=﹨﹨evil.example",
	],
	[
		"full-width solidi percent-encoded, as a browser writes a link",
		"https://listed.example/r?next=%EF%BC%8F%EF%BC%8Fevil.example",
	],
	[
		"full-width colon and solidi percent-encoded",
		"https://listed.example/r?next=https%EF%BC%9A%EF%BC%8F%EF%BC%8Fevil.example",
	],
];

describe("4. an address that is plain raw but forwards elsewhere once folded is asked", () => {
	test.each(FOLDS_TO_A_REDIRECT)("opened: %s", (_what, url) => {
		expect(judgeOpen(url, LISTED)).not.toBe("routine");
	});

	test.each(FOLDS_TO_A_REDIRECT)("a link clicked: %s", (_what, url) => {
		expect(judgeActOn(click, linkTo(url), LISTED)).not.toBe("routine");
	});

	test.each(FOLDS_TO_A_REDIRECT)(
		"forwardsElsewhere reads the folded form: %s",
		(_what, url) => {
			expect(forwardsElsewhere(url)).toBe(true);
		},
	);
});

describe("guards (pass today): ASCII addresses are judged as before", () => {
	test.each([
		"https://listed.example/a/b?page=2",
		"https://listed.example/r?next=tiles",
		"https://listed.example/r?q=%EF%BC%A1%EF%BC%A2",
	])("%s on the list opens and is clicked with no ask", (url) => {
		expect(judgeOpen(url, LISTED)).toBe("routine");
		expect(judgeActOn(click, linkTo(url), LISTED)).toBe("routine");
		expect(forwardsElsewhere(url)).toBe(false);
	});

	test.each([
		"https://listed.example/r?next=//evil.example",
		"https://listed.example/r?next=https://evil.example",
		"https://listed.example/r?next=%2F%2Fevil.example",
	])("%s, the ASCII redirect shape, is asked", (url) => {
		expect(judgeOpen(url, LISTED)).not.toBe("routine");
		expect(judgeActOn(click, linkTo(url), LISTED)).not.toBe("routine");
	});

	test("an ASCII host off the list is asked", () => {
		expect(judgeOpen("https://evil.example/", LISTED)).not.toBe("routine");
	});
});
