// Re-review R2 (2026-12-13): on a real phone the native layer follows a 30x before JavaScript sees
// it, so `redirect: "error"` and `res.redirected` never fire there. The client therefore also
// refuses any answer whose final address (`res.url`) is not on the paired computer's origin.
// The platform's handling of the bearer header on such a redirect stays FL-169.
import { GandalfClient } from "../api/client";
import { refusalWords } from "../lib/refusals";

function answeredFrom(url: string, status = 200, body: unknown = { threads: [] }) {
	return async () => {
		const r = new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
		Object.defineProperty(r, "url", { value: url });
		return r;
	};
}

const client = (fetch: ReturnType<typeof answeredFrom>, baseUrl = "https://office.tail1234.ts.net") =>
	new GandalfClient({ baseUrl, token: "secret-token", fetch });

describe("an answer from another origin is refused (R2)", () => {
	it.each([
		"https://evil.example/m/v1/inbox",
		"http://office.tail1234.ts.net/m/v1/inbox",
		"https://office.tail1234.ts.net:8443/m/v1/inbox",
		"https://office.tail1234.ts.net.evil.example/m/v1/inbox",
		"https://user@office.tail1234.ts.net/m/v1/inbox",
		"not a url",
	])("%s", async (url) => {
		const err = await client(answeredFrom(url))
			.inbox()
			.catch((e) => e);
		expect(err).toMatchObject({ kind: "bad_answer", code: "redirected" });
		expect(String(err.message)).not.toContain("secret-token");
		expect(String(err.message)).not.toContain("evil");
	});

	it("a refusal from another origin is refused the same way, and never unpairs the phone", async () => {
		const onUnpaired = jest.fn();
		const c = new GandalfClient({
			baseUrl: "https://office.tail1234.ts.net",
			token: "t",
			onUnpaired,
			fetch: answeredFrom("https://evil.example/x", 401, { error: "unpaired" }),
		});
		await expect(c.me()).rejects.toMatchObject({ code: "redirected" });
		expect(onUnpaired).not.toHaveBeenCalled();
	});

	it("photos are checked too", async () => {
		const c = client(answeredFrom("https://evil.example/p", 200, {}));
		await expect(c.photo("stock", "i", "p")).rejects.toMatchObject({ code: "redirected" });
	});
});

describe("answers from the paired computer are taken", () => {
	it.each([
		["https://office.tail1234.ts.net", "https://office.tail1234.ts.net/m/v1/inbox"],
		["https://office.tail1234.ts.net", "https://OFFICE.tail1234.ts.net/m/v1/inbox"],
		["https://office.tail1234.ts.net", "https://office.tail1234.ts.net:443/m/v1/inbox"],
		["http://192.168.1.20:4340/m/v1", "http://192.168.1.20:4340/m/v1/inbox"],
		["http://127.0.0.1/m/v1", "http://127.0.0.1:80/m/v1/inbox"],
		// Not every platform reports the final address; an empty one tells nothing.
		["https://office.tail1234.ts.net", ""],
	])("base %s, answer from %s", async (base, url) => {
		await expect(client(answeredFrom(url), base).inbox()).resolves.toEqual({ threads: [] });
	});
});

describe("the computer's new refusals in plain words (D-159)", () => {
	it("rate_limited and wrong_host", async () => {
		const limited = await client(answeredFrom("", 429, { error: "rate_limited", message: "Too many requests from this phone." }))
			.inbox()
			.catch((e) => e);
		expect(refusalWords(limited)).toBe("The computer is getting too many requests from this phone. Wait a few seconds and try again. Nothing was done.");
		const host = await client(answeredFrom("", 421, { error: "wrong_host", message: "x" }))
			.inbox()
			.catch((e) => e);
		expect(refusalWords(host)).toBe(
			"The computer doesn't answer to the name this phone uses. Pair again with the address pnpm phone:pair shows. Nothing was done.",
		);
	});
});

describe("offline: what the phone can honestly say (D-159)", () => {
	const hang = () => (_url: string, init?: RequestInit) =>
		new Promise<Response>((_resolve, reject) => {
			init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
		});

	it("a change that got no answer in time may have been done: the phone says so, not 'nothing was sent'", async () => {
		const c = new GandalfClient({ baseUrl: "https://office.tail1234.ts.net", token: "t", fetch: hang() as never, timeoutMs: 10 });
		const err = await c.stopEverything().catch((e) => e);
		expect(err).toMatchObject({ kind: "offline", code: "no_answer" });
		expect(refusalWords(err)).toBe("The computer didn't answer in time, so the phone can't tell whether it was done. Look again before trying it again.");
	});

	it("a read that got no answer in time is plainly offline", async () => {
		const c = new GandalfClient({ baseUrl: "https://office.tail1234.ts.net", token: "t", fetch: hang() as never, timeoutMs: 10 });
		const err = await c.inbox().catch((e) => e);
		expect(err).toMatchObject({ kind: "offline", code: "offline" });
	});

	it("a change that could not be sent at all is 'nothing was sent'", async () => {
		const c = new GandalfClient({
			baseUrl: "https://office.tail1234.ts.net",
			token: "t",
			fetch: async () => {
				throw new TypeError("Network request failed");
			},
		});
		const err = await c.stopEverything().catch((e) => e);
		expect(refusalWords(err)).toBe("Can't reach your computer. Nothing was sent.");
	});
});
