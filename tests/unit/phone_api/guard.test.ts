// The phone API's Host check and rate limiter (FL-161, FL-162; D-159).
import { expect, test } from "vitest";
import {
	allowedHostName,
	hostAllowed,
	hostOf,
	RateLimiter,
} from "../../../src/owner/phone_api/guard.js";

test("hostOf: the name without its port, lower case; anything else is not a host", () => {
	expect(hostOf("localhost:4340")).toBe("localhost");
	expect(hostOf("Gandalf.Tail1234.TS.net")).toBe("gandalf.tail1234.ts.net");
	expect(hostOf("127.0.0.1")).toBe("127.0.0.1");
	expect(hostOf("[::1]:4340")).toBe("::1");
	for (const bad of [
		undefined,
		"",
		"a..b",
		"evil.example:80:80",
		"user@host",
		"host/path",
		"host name",
		"-host",
		"host.",
		"x".repeat(300),
	])
		expect(hostOf(bad), String(bad)).toBeUndefined();
});

test("allowedHostName: a configured name, never one with a port or a path", () => {
	expect(allowedHostName(" Gandalf.tail1234.ts.net ")).toBe(
		"gandalf.tail1234.ts.net",
	);
	expect(allowedHostName("::1")).toBe("::1");
	expect(allowedHostName("host:80")).toBeUndefined();
	expect(allowedHostName("https://host")).toBeUndefined();
	expect(allowedHostName("")).toBeUndefined();
});

test("hostAllowed: exactly the allowed names, whatever the port", () => {
	const allowed = new Set(["localhost", "gandalf.tail1234.ts.net"]);
	expect(hostAllowed("localhost:80", allowed)).toBe(true);
	expect(hostAllowed("gandalf.tail1234.ts.net", allowed)).toBe(true);
	expect(hostAllowed("evil.example", allowed)).toBe(false);
	expect(hostAllowed("gandalf.tail1234.ts.net.evil.example", allowed)).toBe(
		false,
	);
	expect(hostAllowed(undefined, allowed)).toBe(false);
});

test("RateLimiter: a full bucket, then refusals with the wait, then tokens come back", () => {
	let now = 0;
	const limiter = new RateLimiter({ capacity: 3, per_second: 0.5 }, () => now);
	expect(limiter.take("a")).toEqual({ ok: true });
	expect(limiter.take("a")).toEqual({ ok: true });
	expect(limiter.take("a")).toEqual({ ok: true });
	expect(limiter.take("a")).toEqual({ ok: false, retry_after_s: 2 });
	expect(limiter.check("a")).toEqual({ ok: false, retry_after_s: 2 });
	// Another key has its own bucket.
	expect(limiter.take("b")).toEqual({ ok: true });
	now = 1_000;
	expect(limiter.take("a")).toEqual({ ok: false, retry_after_s: 1 });
	now = 2_000;
	expect(limiter.check("a")).toEqual({ ok: true });
	expect(limiter.take("a")).toEqual({ ok: true });
	expect(limiter.take("a")).toEqual({ ok: false, retry_after_s: 2 });
	// Never more than the capacity, however long it rests.
	now = 1_000_000;
	for (let i = 0; i < 3; i++) expect(limiter.take("a").ok).toBe(true);
	expect(limiter.take("a").ok).toBe(false);
});

test("RateLimiter: a clock that goes back gives nothing back and takes nothing", () => {
	let now = 10_000;
	const limiter = new RateLimiter({ capacity: 1, per_second: 1 }, () => now);
	expect(limiter.take("a").ok).toBe(true);
	now = 0;
	expect(limiter.take("a").ok).toBe(false);
});

test("RateLimiter: memory is bounded", () => {
	const limiter = new RateLimiter({ capacity: 2, per_second: 1 }, () => 0);
	for (let i = 0; i < 10_050; i++) limiter.take(`k${i}`);
	expect(limiter.size).toBeLessThanOrEqual(10_000);
});

test("RateLimiter: a limit that is not one is refused", () => {
	expect(
		() => new RateLimiter({ capacity: 0, per_second: 1 }, () => 0),
	).toThrow();
	expect(
		() => new RateLimiter({ capacity: 1, per_second: 0 }, () => 0),
	).toThrow();
	expect(
		() => new RateLimiter({ capacity: Number.NaN, per_second: 1 }, () => 0),
	).toThrow();
});
