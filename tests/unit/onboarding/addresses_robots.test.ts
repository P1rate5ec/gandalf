// The website import's guards (D-164): which addresses may be read, robots.txt, and the checklist.
import { describe, expect, test } from "vitest";
import { publicAddress } from "../../../src/adapters/website/addresses.js";
import {
	parseRobots,
	robotsAllow,
} from "../../../src/domain/onboarding/robots.js";
import { setupChecklist } from "../../../src/domain/onboarding/setup.js";
import {
	linkToFollow,
	nextAddress,
	publicHostName,
	startAddress,
} from "../../../src/domain/onboarding/site_address.js";

describe("the address the owner types", () => {
	test.each([
		["birchline.example.com", "https://birchline.example.com/"],
		["http://www.birchline.ca/about", "https://www.birchline.ca/about"],
		["https://birchline.ca/#top", "https://birchline.ca/"],
	])("%s is read as %s", (typed, href) => {
		const got = startAddress(typed);
		expect(got.ok && got.url.href).toBe(href);
	});

	test.each([
		["ftp://birchline.ca", "not_https"],
		["https://user:pw@birchline.ca", "has_login"],
		["https://birchline.ca:8443", "bad_port"],
		["https://127.0.0.1", "bad_host"],
		["https://2130706433", "bad_host"],
		["https://[::1]", "bad_host"],
		["https://localhost", "bad_host"],
		["https://printer.local", "bad_host"],
		["https://intranet", "bad_host"],
		["https://metadata.google.internal", "bad_host"],
		["https://0x7f.0.0.1", "bad_host"],
		["", "not_an_address"],
		["two words.ca", "not_an_address"],
	])("%s is refused (%s)", (typed, code) => {
		const got = startAddress(typed);
		expect(got.ok ? "ok" : got.code).toBe(code);
	});

	test("redirects and links keep the same rules", () => {
		const base = new URL("https://birchline.ca/a");
		expect(nextAddress("http://birchline.ca/", base).ok).toBe(false);
		expect(
			nextAddress("https://169.254.169.254/latest/meta-data", base).ok,
		).toBe(false);
		expect(linkToFollow("/services", base, base)?.href).toBe(
			"https://birchline.ca/services",
		);
		expect(linkToFollow("https://www.birchline.ca/x", base, base)?.href).toBe(
			"https://www.birchline.ca/x",
		);
		expect(linkToFollow("https://elsewhere.ca/x", base, base)).toBeNull();
		expect(linkToFollow("/flyer.pdf", base, base)).toBeNull();
		expect(linkToFollow("javascript:alert(1)", base, base)).toBeNull();
		expect(publicHostName("a-.ca")).toBe(false);
	});
});

describe("public addresses only", () => {
	test.each([
		"127.0.0.1",
		"10.1.2.3",
		"172.16.0.1",
		"192.168.1.1",
		"169.254.169.254",
		"100.64.0.1",
		"0.0.0.0",
		"224.0.0.1",
		"255.255.255.255",
		"198.18.0.1",
		"::1",
		"::",
		"fe80::1",
		"fc00::1",
		"fd12:3456::1",
		"::ffff:127.0.0.1",
		"::ffff:10.0.0.1",
		"64:ff9b::a00:1",
		"2002:7f00:1::1",
		"2001:db8::1",
		"ff02::1",
		"fe80::1%eth0",
		"not an address",
	])("%s is refused", (address) => {
		expect(publicAddress(address)).toBe(false);
	});
	test.each([
		"93.184.216.34",
		"8.8.8.8",
		"2606:4700::6810:84e5",
		"2a00:1450:4001::1",
	])("%s is public", (address) => {
		expect(publicAddress(address)).toBe(true);
	});
});

describe("robots.txt", () => {
	const robots = parseRobots(`# comment
User-agent: SomeBot
Disallow: /

User-agent: *
Disallow: /private
Allow: /private/hours
Disallow: /*.php$
Disallow:
`);
	test.each([
		["/", true],
		["/private", false],
		["/private/x", false],
		["/private/hours", true],
		["/index.php", false],
		["/index.php?x=1", true],
	])("%s: %s", (path, allowed) => {
		expect(robotsAllow(robots, path)).toBe(allowed);
	});
	test("our own group wins over *", () => {
		const ours = parseRobots(
			"User-agent: *\nDisallow: /\n\nUser-agent: GandalfSetup\nAllow: /\n",
		);
		expect(robotsAllow(ours, "/")).toBe(true);
		expect(
			robotsAllow(parseRobots("User-agent: *\nDisallow: /\n"), "/about"),
		).toBe(false);
	});
});

describe("the setup checklist", () => {
	const now = new Date("2026-12-13T12:00:00Z");
	test("nothing known is not done, and what cannot be read is not known", () => {
		const view = setupChecklist({
			raw: null,
			real_call_at: undefined,
			connections_on: undefined,
			paired_phones: 1,
			alert_phones: 0,
			now,
		});
		expect(view.steps.map((s) => [s.key, s.state])).toEqual([
			["business", "unknown"],
			["hours", "unknown"],
			["service_area", "unknown"],
			["phone_line", "unknown"],
			["connections", "unknown"],
			["pairing", "done"],
			["alerts", "todo"],
		]);
		expect(view).toMatchObject({ done: 1, total: 6, complete: false });
	});
	test("done only on what was observed; connections are optional", () => {
		const view = setupChecklist({
			raw: {
				business: { name: "Birchline" },
				locale: { timezone: "America/Toronto" },
				topics: {
					services: { answer: "Decks." },
					service_area: { answer: "Guelph." },
				},
				hours: { weekly: [{ day: 1, open: "08:00", close: "17:00" }] },
			},
			real_call_at: new Date("2026-12-01T00:00:00Z"),
			connections_on: 0,
			paired_phones: 1,
			alert_phones: 1,
			now,
		});
		expect(view).toMatchObject({ done: 6, total: 6, complete: true });
		expect(view.steps.find((s) => s.key === "connections")?.state).toBe("todo");
	});
	test("hours without a time zone are not done; an old call is not a working line", () => {
		const view = setupChecklist({
			raw: { hours: { weekly: [{ day: 1, open: "08:00", close: "17:00" }] } },
			real_call_at: new Date("2026-10-01T00:00:00Z"),
			connections_on: 0,
			paired_phones: 0,
			alert_phones: 0,
			now,
		});
		expect(view.steps.find((s) => s.key === "hours")?.detail).toContain(
			"time zone is not",
		);
		expect(view.steps.find((s) => s.key === "phone_line")?.state).toBe("todo");
	});
});
