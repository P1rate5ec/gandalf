import { ApiError, GandalfClient, MAX_PHOTO_BYTES, normalizeBaseUrl } from "../api/client";
import { isValidCode, parsePairingQr } from "../api/pairing";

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
		const c = new GandalfClient({
			baseUrl: "https://x.example",
			token: "t",
			fetch: fakeFetch(409, { error: "changed", message: "It changed since you looked." }),
		});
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
		expect(parsePairingQr("gandalf-pair:v1?url=https%3A%2F%2Foffice.ts.net%2Fm%2Fv1&code=ABCD2345")).toEqual({
			url: "https://office.ts.net/m/v1",
			code: "ABCD2345",
		});
	});
	it("reads what pnpm phone:pair prints (encoded url with /m/v1, local http)", () => {
		// src/cli/phone_devices.ts pairingText: encodeURIComponent(url), code from the no-look-alike alphabet.
		const url = "http://127.0.0.1:4340/m/v1";
		expect(parsePairingQr(`gandalf-pair:v1?url=${encodeURIComponent(url)}&code=HJKM-NP23`)).toEqual({ url, code: "HJKMNP23" });
	});
	it("knows the code alphabet: no I, O, 0 or 1", () => {
		expect(isValidCode("ABCD2345")).toBe(true);
		expect(isValidCode("ABCD1234")).toBe(false);
		expect(isValidCode("OOOO2345")).toBe(false);
		expect(isValidCode("ABCD234")).toBe(false);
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

describe("GandalfClient v1 as built and v2", () => {
	function client(body: unknown = {}, status = 200) {
		const calls: Call[] = [];
		const c = new GandalfClient({ baseUrl: "https://x.example/m/v1", token: "t", fetch: fakeFetch(status, body, calls) });
		const last = () => {
			const call = calls[calls.length - 1]!;
			const raw = call.init?.body;
			return {
				url: call.url.replace("https://x.example/m/v1", ""),
				method: call.init?.method,
				body: typeof raw === "string" ? JSON.parse(raw) : raw,
				headers: call.init?.headers as Record<string, string>,
			};
		};
		return { c, last };
	}

	it("sends no Origin or Sec-Fetch-Site header (the computer refuses browsers)", async () => {
		const { c, last } = client({ ok: true, version: 1 });
		await c.healthz();
		const names = Object.keys(last().headers).map((h) => h.toLowerCase());
		expect(names).not.toContain("origin");
		expect(names).not.toContain("sec-fetch-site");
	});

	it("polls events without `after` first, then from the id it was given", async () => {
		const { c, last } = client({ events: [], last_id: 41 });
		await c.events();
		expect(last().url).toBe("/events");
		await c.events(41);
		expect(last().url).toBe("/events?after=41");
	});

	it.each([
		["calls()", (c: GandalfClient) => c.calls(), "GET", "/calls", undefined],
		["calls(before)", (c: GandalfClient) => c.calls("2026-12-12T10:00:00.000Z"), "GET", "/calls?before=2026-12-12T10%3A00%3A00.000Z", undefined],
		["call", (c: GandalfClient) => c.call("a b"), "GET", "/calls/a%20b", undefined],
		["contacts", (c: GandalfClient) => c.contacts(), "GET", "/contacts", undefined],
		["contacts(q)", (c: GandalfClient) => c.contacts(" Priya R "), "GET", "/contacts?q=Priya%20R", undefined],
		["contact", (c: GandalfClient) => c.contact("c1"), "GET", "/contacts/c1", undefined],
		["editContact", (c: GandalfClient) => c.editContact("c1", { notes: "Has a dog" }), "POST", "/contacts/c1", { notes: "Has a dog" }],
		["leads", (c: GandalfClient) => c.leads(), "GET", "/leads", undefined],
		["appointments", (c: GandalfClient) => c.appointments(), "GET", "/appointments", undefined],
		["tasks", (c: GandalfClient) => c.tasks(), "GET", "/tasks", undefined],
		[
			"closeTask",
			(c: GandalfClient) => c.closeTask("t1", { updated_at: "2026-12-13T10:00:00.000Z" }),
			"POST",
			"/tasks/t1/close",
			{ seen: { updated_at: "2026-12-13T10:00:00.000Z" } },
		],
		["unanswered", (c: GandalfClient) => c.unanswered(), "GET", "/unanswered", undefined],
		["alerts", (c: GandalfClient) => c.alerts(), "GET", "/alerts", undefined],
		["ackAlert", (c: GandalfClient) => c.ackAlert("a1"), "POST", "/alerts/a1/ack", undefined],
		["draftMessage", (c: GandalfClient) => c.draftMessage("c1", "sms", "Hi"), "POST", "/inbox/c1/draft", { channel: "sms", body: "Hi" }],
		[
			"changeMessage",
			(c: GandalfClient) => c.changeMessage("m1", "ab".repeat(32), "New"),
			"POST",
			"/messages/m1/change",
			{ shown_sha256: "ab".repeat(32), body: "New" },
		],
		["estimates", (c: GandalfClient) => c.estimates(), "GET", "/estimates", undefined],
		["estimate", (c: GandalfClient) => c.estimate("e1"), "GET", "/estimates/e1", undefined],
		[
			"sendEstimate",
			(c: GandalfClient) => c.sendEstimate("e1", { version: 2, total_minor: 3390000, number: 2035 }, "email", false),
			"POST",
			"/estimates/e1/send",
			{ channel: "email", by_owner: false, version: 2, total_minor: 3390000, number: 2035 },
		],
		[
			"stepEstimate",
			(c: GandalfClient) => c.stepEstimate("e1", { version: 2, total_minor: 3390000, number: 2035 }, "approved"),
			"POST",
			"/estimates/e1/step",
			{ to: "approved", version: 2, total_minor: 3390000, number: 2035 },
		],
		["invoices", (c: GandalfClient) => c.invoices(), "GET", "/invoices", undefined],
		["invoice", (c: GandalfClient) => c.invoice("i1"), "GET", "/invoices/i1", undefined],
		[
			"issueInvoice",
			(c: GandalfClient) => c.issueInvoice("i1", { total_minor: 1000, number: 1055 }, "2026-12-27", "paper", true),
			"POST",
			"/invoices/i1/issue",
			{ due_on: "2026-12-27", channel: "paper", by_owner: true, total_minor: 1000, number: 1055 },
		],
		[
			"recordPayment",
			(c: GandalfClient) => c.recordPayment("i1", { total_minor: 1000, number: 1043 }, { minor: 500, currency: "CAD" }, "cash", "2026-12-13"),
			"POST",
			"/invoices/i1/payment",
			{ amount: { minor: 500, currency: "CAD" }, method: "cash", received_on: "2026-12-13", total_minor: 1000, number: 1043 },
		],
		[
			"voidInvoice",
			(c: GandalfClient) => c.voidInvoice("i1", { total_minor: 1000, number: 1043 }),
			"POST",
			"/invoices/i1/void",
			{ total_minor: 1000, number: 1043 },
		],
		["disputeInvoice", (c: GandalfClient) => c.disputeInvoice("i1", true), "POST", "/invoices/i1/dispute", { disputed: true }],
		["stockItem", (c: GandalfClient) => c.stockItem("s1"), "GET", "/stock/s1", undefined],
		["stockRequests", (c: GandalfClient) => c.stockRequests(), "GET", "/stock/requests", undefined],
		["stockRequests(approved)", (c: GandalfClient) => c.stockRequests("approved"), "GET", "/stock/requests?status=approved", undefined],
		[
			"decideStockRequest approve",
			(c: GandalfClient) => c.decideStockRequest("r1", "approve", { quantity: 1, unit_price_minor: 38000, currency: "CAD" }, "2026-12-16T12:00:00.000Z"),
			"POST",
			"/stock/requests/r1",
			{ answer: "approve", seen: { quantity: 1, unit_price_minor: 38000, currency: "CAD" }, hold_until: "2026-12-16T12:00:00.000Z" },
		],
		[
			"decideStockRequest decline",
			(c: GandalfClient) => c.decideStockRequest("r1", "decline", { quantity: 1, unit_price_minor: null, currency: null }),
			"POST",
			"/stock/requests/r1",
			{ answer: "decline", seen: { quantity: 1, unit_price_minor: null, currency: null } },
		],
		[
			"cancelStockRequest",
			(c: GandalfClient) => c.cancelStockRequest("r1", { quantity: 2, unit_price_minor: 100, currency: "CAD" }),
			"POST",
			"/stock/requests/r1/cancel",
			{ seen: { quantity: 2, unit_price_minor: 100, currency: "CAD" } },
		],
		["askQuestions", (c: GandalfClient) => c.askQuestions(), "GET", "/ask/questions", undefined],
		["answerAskQuestion", (c: GandalfClient) => c.answerAskQuestion("q1", "Yes, draft it"), "POST", "/ask/questions/q1", { answer: "Yes, draft it" }],
		["tryAutomation", (c: GandalfClient) => c.tryAutomation(8), "POST", "/automations/8/try", undefined],
		["runAutomations", (c: GandalfClient) => c.runAutomations(), "POST", "/automations/run", undefined],
	])("%s calls %s %s", async (_name, run, method, url, body) => {
		const { c, last } = client({ ok: true });
		await run(c);
		expect(last().method).toBe(method);
		expect(last().url).toBe(url);
		expect(last().body).toEqual(body);
		expect(last().headers.Authorization).toBe("Bearer t");
	});

	it("refuses a payment of zero before sending", async () => {
		const { c } = client({});
		await expect(c.recordPayment("i1", { total_minor: 1, number: 1 }, { minor: 0, currency: "CAD" }, "cash", "2026-12-13")).rejects.toMatchObject({
			kind: "local",
			code: "invalid_input",
		});
	});

	it("uploads stock intake as multipart: one photo and the words, no JSON content type", async () => {
		const { c, last } = client({ item_id: "s9", photo_id: "p9", state: "proposed", note: "n" });
		const blob = new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: "image/jpeg" });
		await c.stockIntake({ uri: "blob:x", name: "photo.jpg", type: "image/jpeg", size: 3, blob }, "Oak flooring");
		const sent = last();
		expect(sent.url).toBe("/stock/intake");
		expect(sent.body).toBeInstanceOf(FormData);
		const form = sent.body as FormData;
		expect(form.getAll("photo")).toHaveLength(1);
		expect(form.get("words")).toBe("Oak flooring");
		expect(sent.headers["Content-Type"]).toBeUndefined();
	});

	it("adds a photo to an item, and refuses one over 8 MB without sending", async () => {
		const calls: Call[] = [];
		const c = new GandalfClient({ baseUrl: "https://x.example", token: "t", fetch: fakeFetch(200, { item_id: "s1", photo_id: "p1" }, calls) });
		const blob = new Blob([new Uint8Array([1])], { type: "image/jpeg" });
		await c.addStockPhoto("s1", { uri: "u", name: "p.jpg", type: "image/jpeg", size: 1, blob });
		expect(calls[0]?.url).toBe("https://x.example/m/v1/stock/s1/photos");
		expect((calls[0]?.init?.body as FormData).get("words")).toBeNull();
		await expect(c.addStockPhoto("s1", { uri: "u", name: "p.jpg", type: "image/jpeg", size: MAX_PHOTO_BYTES + 1 })).rejects.toMatchObject({ code: "too_big" });
		expect(calls).toHaveLength(1);
	});

	it.each(["not_found", "already_answered", "holds_card", "unavailable"])("passes the approval refusal %s on as its code", async (code) => {
		const { c } = client({ error: code, message: "x" }, code === "not_found" ? 404 : code === "unavailable" ? 503 : 409);
		await expect(c.answerApproval("message:m1", "approve", "ab")).rejects.toMatchObject({ code });
	});
});

describe("the address rule (review m1/m2)", () => {
	it.each([
		["http://127.0.0.1:4340/m/v1", "http://127.0.0.1:4340/m/v1"],
		["http://localhost:4340", "http://localhost:4340/m/v1"],
		["http://10.0.0.5:4340", "http://10.0.0.5:4340/m/v1"],
		["http://172.16.0.1", "http://172.16.0.1/m/v1"],
		["http://172.31.255.254", "http://172.31.255.254/m/v1"],
		["http://192.168.1.20:4340/", "http://192.168.1.20:4340/m/v1"],
		["http://100.64.0.1:4340", "http://100.64.0.1:4340/m/v1"],
		["http://100.127.255.255", "http://100.127.255.255/m/v1"],
		["https://office.tailnet.ts.net", "https://office.tailnet.ts.net/m/v1"],
		["office.tailnet.ts.net", "https://office.tailnet.ts.net/m/v1"],
		["https://8.8.8.8:4340/m/v1", "https://8.8.8.8:4340/m/v1"],
	])("accepts %s", (raw, url) => {
		expect(normalizeBaseUrl(raw)).toBe(url);
	});

	it.each([
		"http://10.evil.example/m/v1",
		"http://127.attacker.example/m/v1",
		"http://100.1.2.3:4340/m/v1",
		"http://100.128.0.1/m/v1",
		"http://172.32.0.1/m/v1",
		"http://172.15.0.1/m/v1",
		"http://192.169.1.1/m/v1",
		"http://8.8.8.8/m/v1",
		"http://office.ts.net/m/v1",
		"http://localhost.evil.example/m/v1",
		"http://010.0.0.1/m/v1",
		"http://[::1]:4340/m/v1",
		"https://user:pw@office.ts.net/m/v1",
		"https://user@office.ts.net/m/v1",
		"http://bobby@127.0.0.1/m/v1",
		"https://office.ts.net/m/v1?x=1",
		"https://office.ts.net/m/v1#frag",
		"https://office.ts.net/../m/v1",
		"ftp://office.ts.net",
		"javascript:alert(1)",
		"",
	])("refuses %s", (raw) => {
		expect(() => normalizeBaseUrl(raw)).toThrow(ApiError);
	});

	it("the pairing QR keeps the same rule", () => {
		const qr = (u: string) => `gandalf-pair:v1?url=${encodeURIComponent(u)}&code=ABCD2345`;
		expect(parsePairingQr(qr("http://192.168.1.20:4340/m/v1"))).toEqual({ url: "http://192.168.1.20:4340/m/v1", code: "ABCD2345" });
		expect(parsePairingQr(qr("http://10.evil.example/m/v1"))).toBeNull();
		expect(parsePairingQr(qr("http://100.1.2.3:4340/m/v1"))).toBeNull();
		expect(parsePairingQr(qr("https://u:p@office.ts.net/m/v1"))).toBeNull();
		expect(parsePairingQr(qr("office.ts.net"))).toBeNull();
	});

	it("a client with a stored address that breaks the rule sends nothing", async () => {
		const calls: Call[] = [];
		const c = new GandalfClient({ baseUrl: "http://office.example/m/v1", token: "t", fetch: fakeFetch(200, {}, calls) });
		await expect(c.me()).rejects.toMatchObject({ kind: "local", code: "bad_address" });
		expect(calls).toHaveLength(0);
	});
});

describe("redirects and 401s (review m2, n5)", () => {
	it("asks fetch to refuse redirects on every call", async () => {
		const calls: Call[] = [];
		const c = new GandalfClient({ baseUrl: "https://x.example", token: "t", fetch: fakeFetch(200, { threads: [] }, calls) });
		await c.inbox();
		expect(calls[0]?.init?.redirect).toBe("error");
	});

	it("refuses an answer that was redirected anyway", async () => {
		const c = new GandalfClient({
			baseUrl: "https://x.example",
			token: "t",
			fetch: async () => {
				const r = new Response(JSON.stringify({ threads: [] }), { status: 200 });
				Object.defineProperty(r, "redirected", { value: true });
				return r;
			},
		});
		await expect(c.inbox()).rejects.toMatchObject({ code: "redirected" });
	});

	it("a 401 without {error: unpaired} keeps the pairing", async () => {
		const onUnpaired = jest.fn();
		const c = new GandalfClient({ baseUrl: "https://x.example", token: "t", onUnpaired, fetch: fakeFetch(401, { error: "proxy_auth" }) });
		await expect(c.me()).rejects.toMatchObject({ kind: "server", status: 401, code: "proxy_auth" });
		const bare = new GandalfClient({
			baseUrl: "https://x.example",
			token: "t",
			onUnpaired,
			fetch: async () => new Response("<html>401</html>", { status: 401 }),
		});
		await expect(bare.me()).rejects.toMatchObject({ kind: "server", status: 401 });
		expect(onUnpaired).not.toHaveBeenCalled();
	});
});
