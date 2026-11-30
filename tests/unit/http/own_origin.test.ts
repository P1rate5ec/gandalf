import { expect, test } from "vitest";
import { fromOwnOrigin } from "../../../src/http/admin/own_origin.js";

/*
 * FL-74. Which write came from this server's own pages. The browser sends the login by itself,
 * with another site's form too; what that site cannot change is the Origin the browser names.
 */

const host = "127.0.0.1:4301";
const own = "http://127.0.0.1:4301";

test.each([
	[own, host, "same-origin", true],
	// A browser that sends no Sec-Fetch-Site.
	[own, host, undefined, true],
	["https://nick.example", "nick.example", "same-origin", true],
	// The default port, named or not.
	["http://nick.example", "nick.example:80", "same-origin", true],
	["https://nick.example", "nick.example:443", "same-origin", true],
	["http://[::1]:4301", "[::1]:4301", "same-origin", true],
	// FL-74 itself: a missing header passed.
	[undefined, host, "same-origin", false],
	[undefined, host, undefined, false],
	["", host, "same-origin", false],
	// What a sandboxed frame or a no-referrer page sends.
	["null", host, "same-origin", false],
	["null", "null", "same-origin", false],
	// Another port of this computer is another site.
	["http://127.0.0.1:9999", host, "same-origin", false],
	["http://127.0.0.1", host, undefined, false],
	["http://localhost:4301", host, undefined, false],
	["http://evil.example", host, undefined, false],
	// Names that begin or end like ours.
	["http://127.0.0.1:4301.evil.example", host, undefined, false],
	["http://evil.example:4301", host, undefined, false],
	["http://evil127.0.0.1:4301", host, undefined, false],
	["http://nick.example.evil.example", "nick.example", undefined, false],
	["http://evil-nick.example", "nick.example", undefined, false],
	// Not an origin as a browser writes one, though its host is ours.
	["http://user@127.0.0.1:4301", host, undefined, false],
	["http://127.0.0.1:4301/", host, undefined, false],
	["http://127.0.0.1:4301/path", host, undefined, false],
	["http://127.0.0.1:4301?x", host, undefined, false],
	["http://127.0.0.1:4301#x", host, undefined, false],
	["HTTP://127.0.0.1:4301", host, undefined, false],
	["http://NICK.example", "nick.example", undefined, false],
	["127.0.0.1:4301", host, undefined, false],
	["//127.0.0.1:4301", host, undefined, false],
	["ftp://127.0.0.1:4301", host, undefined, false],
	["file://127.0.0.1:4301", host, undefined, false],
	["chrome-extension://127.0.0.1:4301", host, undefined, false],
	// The default port of the other scheme.
	["http://nick.example", "nick.example:443", undefined, false],
	// A doubled header, as Node hands it over.
	[`${own}, ${own}`, host, undefined, false],
	[`${own}, http://evil.example`, host, undefined, false],
	[`http://evil.example, ${own}`, host, undefined, false],
	// No host to compare with, or one that cannot be read.
	[own, undefined, "same-origin", false],
	[own, "", "same-origin", false],
	[own, "a b", "same-origin", false],
	// The browser says otherwise.
	[own, host, "none", false],
	[own, host, "same-site", false],
	[own, host, "cross-site", false],
	[own, host, "", false],
	[own, host, "SAME-ORIGIN", false],
	[own, host, "same-origin, cross-site", false],
	[own, host, "same-origin, same-origin", false],
] as const)(
	"origin %s at host %s, site %s: %s",
	(origin, h, site, expected) => {
		expect(fromOwnOrigin({ origin, host: h, "sec-fetch-site": site })).toBe(
			expected,
		);
	},
);

test("two of a header, given as a list, are refused", () => {
	expect(fromOwnOrigin({ origin: ["http://a", "http://a"], host: "a" })).toBe(
		false,
	);
	expect(
		fromOwnOrigin({
			origin: "http://a",
			host: "a",
			"sec-fetch-site": ["same-origin", "cross-site"],
		}),
	).toBe(false);
});
