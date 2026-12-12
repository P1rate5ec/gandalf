import { ApiError, GandalfClient, normalizeBaseUrl } from "../api/client";
import { parsePairingQr } from "../api/pairing";

type Call = { url: string; init: RequestInit | undefined };

function fakeFetch(status: number, body: unknown, calls: Call[] = []) {
	return async (url: string, init?: RequestInit) => {
		calls.push({ url, init });
		return new Response(body === undefined ? "" : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
	};
}

describe("GandalfClient", () => {
	it("sends the bearer token and hits the v1 base", async () => {
		const calls: Call[] = [];
		const c = new GandalfClient({ baseUrl: "https://office.example.ts.net", token: "tok123", fetch: fakeFetch(200, { threads: [] }, calls) });
		await c.inbox();
		expect(calls[0]?.url).toBe("https://office.example.ts.net/m/v1/inbox");
		expect((calls[0]?.init?.headers as Record<string, string>).Authorization).toBe("Bearer tok123");
	});

	it("on 401 calls onUnpaired once and throws an unpaired error", async () => {
		const onUnpaired = jest.fn();
		const c = new GandalfClient({ baseUrl: "http://127.0.0.1:9/m/v1", token: "old", onUnpaired, fetch: fakeFetch(401, { error: "unpaired" }) });
		await expect(c.me()).rejects.toMatchObject({ kind: "unpaired", status: 401 });
		expect(onUnpaired).toHaveBeenCalledTimes(1);
	});

	it("turns a network failure into 'offline' without leaking details", async () => {
		const c = new GandalfClient({
			baseUrl: "https://x.example",
			token: "secret-token",
			fetch: async () => {
				throw new TypeError("Network request failed https://x.example secret-token");
			},
		});
		const err = (await c.today().catch((e) => e)) as ApiError;
		expect(err).toBeInstanceOf(ApiError);
		expect(err.kind).toBe("offline");
		expect(err.message).not.toContain("secret-token");
	});

	it("shows the server's plain words on errors", async () => {
		const c = new GandalfClient({ baseUrl: "https://x.example", token: "t", fetch: fakeFetch(409, { error: "changed", message: "It changed since you looked." }) });
		await expect(c.answerApproval("a1", "approve", "ab")).rejects.toMatchObject({ kind: "server", code: "changed", message: "It changed since you looked." });
	});

	it("posts the approval answer with the shown digest", async () => {
		const calls: Call[] = [];
		const c = new GandalfClient({ baseUrl: "https://x.example", token: "t", fetch: fakeFetch(200, { outcome: "approved" }, calls) });
		await c.answerApproval("ap 1", "approve", "deadbeef");
		expect(calls[0]?.url).toBe("https://x.example/m/v1/approvals/ap%201");
		expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ answer: "approve", shown_sha256: "deadbeef" });
	});

	it("refuses a non-JSON success answer", async () => {
		const c = new GandalfClient({
			baseUrl: "https://x.example",
			token: "t",
			fetch: async () => new Response("<html>", { status: 200 }),
		});
		await expect(c.jobs()).rejects.toMatchObject({ kind: "bad_answer" });
	});

	it("normalizes typed addresses", () => {
		expect(normalizeBaseUrl("office.ts.net")).toBe("https://office.ts.net/m/v1");
		expect(normalizeBaseUrl("http://127.0.0.1:8787/")).toBe("http://127.0.0.1:8787/m/v1");
		expect(normalizeBaseUrl("https://a.b/m/v1")).toBe("https://a.b/m/v1");
	});
});

describe("pairing QR", () => {
	it("reads the contract format", () => {
		expect(parsePairingQr("gandalf-pair:v1?url=https%3A%2F%2Foffice.ts.net%2Fm%2Fv1&code=AB12CD34")).toEqual({ url: "https://office.ts.net/m/v1", code: "AB12CD34" });
	});
	it("fails closed on anything else", () => {
		expect(parsePairingQr("https://evil.example")).toBeNull();
		expect(parsePairingQr("gandalf-pair:v2?url=https://a.b&code=AB12CD34")).toBeNull();
		expect(parsePairingQr("gandalf-pair:v1?url=https://a.b")).toBeNull();
		expect(parsePairingQr("gandalf-pair:v1?url=javascript:alert(1)&code=AB12CD34")).toBeNull();
		expect(parsePairingQr("gandalf-pair:v1?url=https://a.b&code=AB12CD34&code=ZZ")).toBeNull();
		expect(parsePairingQr("gandalf-pair:v1?url=https://a.b&code=short")).toBeNull();
	});
});
