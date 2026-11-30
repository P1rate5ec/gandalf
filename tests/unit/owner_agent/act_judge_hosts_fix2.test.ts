// SEC-1 fix round 2 (D-134 item 1): what the re-review of 9c3c50c found still plain under the
// task's one yes. (1) A redirect shape split by a tab, a line feed or a carriage return, which a
// browser strips before it reads the address (and leading C0 or space, which it trims): the
// check must strip them too, on every decoding round. (2) The fragment, which a page's own script
// can forward to, is part of the check. (3b) An approved submit clears from the typed memory only
// what its ask showed. (3d) Text the address bar opens as an address (a single-label host, an
// address literal) is named by its host, never as words for a search engine. Fictional hosts.
import { describe, expect, test } from "vitest";
import {
	type ActScene,
	barDestination,
	forwardsElsewhere,
	judgeActOn,
	judgeOpen,
} from "../../../src/domain/computer_use/act_judge.js";
import { ComputerGrants } from "../../../src/tools/owner/computer_grants.js";

const LISTED = ["listed.example"];

describe("1. a redirect shape split by tab, line feed or carriage return is asked on a listed host", () => {
	test.each([
		["tab in the path", "https://listed.example/%09/evil.example"],
		["tab in the query", "https://listed.example/r?next=/%09/evil.example"],
		[
			"line feed between encoded slashes",
			"https://listed.example/r?next=%2F%0A%2Fevil.example",
		],
		["carriage return", "https://listed.example/r?next=/%0D/evil.example"],
		[
			"tab inside the scheme",
			"https://listed.example/r?next=ht%09tp:evil.example",
		],
		[
			"carriage return inside the scheme",
			"https://listed.example/r?next=htt%0Dps:evil.example",
		],
		[
			"a tab encoded twice",
			"https://listed.example/r?next=/%2509/evil.example",
		],
		[
			"leading space and C0, then a tab",
			"https://listed.example/r?next=%20%01/%09/evil.example",
		],
		[
			"tab between back slashes",
			"https://listed.example/r?next=%5C%09%5Cevil.example",
		],
		[
			"line feed between a slash and a back slash",
			"https://listed.example/r?next=/%0A%5Cevil.example",
		],
	])("%s: %s", (_what, url) => {
		expect(forwardsElsewhere(url)).toBe(true);
		expect(judgeOpen(url, LISTED)).not.toBe("routine");
	});

	test("a click on a listed page's link to such an address is asked too", () => {
		const scene: ActScene = {
			front: {
				bundle: "browser",
				app: "Browser",
				title: "Prices",
				url: "https://listed.example/prices",
			},
			point: [
				{
					role: "AXLink",
					texts: ["Prices"],
					url: "https://listed.example/r?next=/%09/evil.example",
				},
			],
			focus: [],
		};
		const click = {
			name: "click" as const,
			element: 'AXLink "Prices"',
			x: 1,
			y: 2,
		};
		expect(judgeActOn(click, scene, LISTED)).not.toBe("routine");
	});

	test("raw tab or line feed: the URL parser strips them, so the shape is seen (guard)", () => {
		for (const url of [
			"https://listed.example/r?next=/\t/evil.example",
			"https://listed.example/r?next=/\n/evil.example",
			"https://listed.example/r?next=/\r/evil.example",
		]) {
			expect(forwardsElsewhere(url)).toBe(true);
			expect(judgeOpen(url, LISTED)).not.toBe("routine");
		}
	});

	test("plain addresses on a listed host still open by themselves (guard)", () => {
		for (const url of [
			"https://listed.example/a/b?x=1",
			"https://listed.example/r?q=tiles%09grout",
			"https://listed.example/prices#section-2",
			"https://listed.example/#reviews",
		]) {
			expect(forwardsElsewhere(url)).toBe(false);
			expect(judgeOpen(url, LISTED)).toBe("routine");
		}
	});
});

describe("2. the fragment is part of the redirect-shape check", () => {
	test.each([
		"https://listed.example/#next=https://evil.example/x",
		"https://listed.example/r#//evil.example",
		"https://listed.example/r#%2F%2Fevil.example",
		"https://listed.example/r#u=%5C%5Cevil.example",
		"https://listed.example/r#/%09/evil.example",
	])("%s is asked", (url) => {
		expect(forwardsElsewhere(url)).toBe(true);
		expect(judgeOpen(url, LISTED)).not.toBe("routine");
	});
});

describe("3b. an approved submit clears only what its ask showed", () => {
	test("text typed after the ask was shown is still held against the page", () => {
		const grants = new ComputerGrants();
		const page = "https://new-shop.example";
		grants.open("task-1", "grant-1", 0);
		grants.remember("task-1", page, "fictional-secret");
		// The ask for this call showed the 16 characters typed so far.
		grants.showed("task-1", "t3.0", page);
		grants.remember("task-1", page, "-typed-later");
		grants.approvedShown("task-1", "t3.0");
		const left = grants.typedOn("task-1", page);
		expect(left?.total).toBe("-typed-later".length);
		expect(left?.text.endsWith("-typed-later")).toBe(true);
		expect(left?.text).not.toContain("fictional-secret");
	});

	test("with nothing typed after the ask, the page's memory is clear (guard)", () => {
		const grants = new ComputerGrants();
		const page = "https://new-shop.example";
		grants.open("task-1", "grant-1", 0);
		grants.remember("task-1", page, "fictional-secret");
		grants.showed("task-1", "t3.0", page);
		grants.approvedShown("task-1", "t3.0");
		expect(grants.typedOn("task-1", page)?.total ?? 0).toBe(0);
	});
});

describe("3d. text the address bar opens as an address names its host", () => {
	test.each([
		["evil/x", "evil"],
		["intranet/?q=c2VjcmV0", "intranet"],
		["localhost/x", "localhost"],
		["[::1]/x", "[::1]"],
		["evil:8443", "evil"],
		["evil:8443/x", "evil"],
	])("%s goes to the host %s", (typed, host) => {
		const to = barDestination(typed);
		expect(to).toBeDefined();
		expect(new URL(to ?? "").hostname).toBe(host);
	});

	test("words still go to the search engine, and a dotted host still opens (guard)", () => {
		expect(barDestination("kitchen tiles")).toBeUndefined();
		expect(barDestination("fictional words")).toBeUndefined();
		expect(new URL(barDestination("evil.example") ?? "").hostname).toBe(
			"evil.example",
		);
	});
});
