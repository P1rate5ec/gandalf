import { describe, expect, test } from "vitest";
import { FakeCalendar } from "../../../src/adapters/google_calendar/fake.js";
import { HttpCalendar } from "../../../src/adapters/google_calendar/http.js";
import { FakeGmail } from "../../../src/adapters/google_gmail/fake.js";
import {
	HttpGmail,
	parseMessage,
	rawDraft,
} from "../../../src/adapters/google_gmail/http.js";
import { request } from "../../../src/adapters/oauth/http.js";
import { FakeQuickBooks } from "../../../src/adapters/quickbooks/fake.js";
import {
	HttpQuickBooks,
	parseInvoice,
} from "../../../src/adapters/quickbooks/http.js";

function recorder(
	answer: (url: string, init: RequestInit) => { status: number; body: unknown },
) {
	const seen: { url: string; init: RequestInit }[] = [];
	const impl = (async (url: string | URL | Request, init?: RequestInit) => {
		seen.push({ url: String(url), init: init ?? {} });
		const a = answer(String(url), init ?? {});
		return new Response(JSON.stringify(a.body), { status: a.status });
	}) as typeof fetch;
	return { seen, impl };
}
const token = async () => "tok";
const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64url");

describe("Gmail never sends", () => {
	test("neither the HTTP adapter nor the fake has any way to send", () => {
		for (const proto of [HttpGmail.prototype, FakeGmail.prototype]) {
			const names = Object.getOwnPropertyNames(proto);
			expect(names.filter((n) => /send/i.test(n))).toEqual([]);
		}
	});

	test("a draft is created at users.drafts, never at messages/send, with the thread and reply headers", async () => {
		const r = recorder(() => ({ status: 200, body: { id: "d1" } }));
		const gmail = new HttpGmail(token, r.impl);
		const made = await gmail.createDraft({
			thread_id: "t1",
			to: "jane@example.test",
			subject: "Re: Deck",
			body: "Hi\nthere",
			in_reply_to: "<m1@x>",
			references: "<m0@x>",
		});
		expect(made).toEqual({ ok: true, value: { draft_id: "d1" } });
		expect(r.seen.map((s) => s.url)).toEqual([
			"https://gmail.googleapis.com/gmail/v1/users/me/drafts",
		]);
		const sent = JSON.parse(String(r.seen[0]?.init.body));
		expect(sent.message.threadId).toBe("t1");
		const raw = Buffer.from(sent.message.raw, "base64url").toString("utf8");
		expect(raw).toContain("To: jane@example.test\r\n");
		expect(raw).toContain("In-Reply-To: <m1@x>\r\n");
		expect(raw).toContain("References: <m0@x> <m1@x>\r\n");
		expect(
			(r.seen[0]?.init.headers as Record<string, string> | undefined)
				?.authorization,
		).toBe("Bearer tok");
	});

	test("no header can be added through a subject or address", () => {
		const raw = rawDraft({
			thread_id: null,
			to: "a@example.test\r\nBcc: b@example.test",
			subject: "Hi\r\nBcc: c@example.test",
			body: "x",
			in_reply_to: null,
			references: null,
		});
		const headerBlock = raw.split("\r\n\r\n")[0] ?? "";
		expect(
			headerBlock.split("\r\n").filter((l) => l.startsWith("Bcc")),
		).toEqual([]);
		expect(
			rawDraft({
				thread_id: null,
				to: "a@example.test",
				subject: "Café",
				body: "x",
				in_reply_to: null,
				references: null,
			}),
		).toContain("Subject: =?UTF-8?B?");
	});
});

describe("Gmail reading", () => {
	test("a message's text part, headers and time are read", () => {
		const msg = parseMessage({
			id: "m1",
			threadId: "t1",
			internalDate: "1765600000000",
			snippet: "snip",
			payload: {
				mimeType: "multipart/alternative",
				headers: [
					{ name: "From", value: "Jane <jane@example.test>" },
					{ name: "Subject", value: "Deck\r\nquote" },
					{ name: "Message-ID", value: "<m1@x>" },
				],
				parts: [
					{ mimeType: "text/html", body: { data: b64("<b>no</b>") } },
					{
						mimeType: "text/plain",
						body: { data: b64("Hello, a deck please") },
					},
				],
			},
		});
		expect(msg).toEqual({
			id: "m1",
			thread_id: "t1",
			from: "Jane <jane@example.test>",
			subject: "Deck quote",
			message_id: "<m1@x>",
			references: null,
			received_at: new Date(1765600000000),
			text: "Hello, a deck please",
		});
		expect(
			parseMessage({
				id: "../x",
				threadId: "t",
				internalDate: "1",
				payload: {},
			}),
		).toBeUndefined();
	});

	test("the list asks one label, recent, never the owner's own mail", async () => {
		const r = recorder(() => ({
			status: 200,
			body: { messages: [{ id: "a1" }, { id: "bad/id" }] },
		}));
		const got = await new HttpGmail(token, r.impl).messageIds({
			label_id: "Label_1",
			newer_than_days: 14,
			max: 25,
		});
		expect(got).toEqual({ ok: true, value: ["a1"] });
		const url = new URL(r.seen[0]?.url ?? "");
		expect(url.searchParams.get("labelIds")).toBe("Label_1");
		expect(url.searchParams.get("q")).toBe("newer_than:14d -from:me");
		const none = recorder(() => ({
			status: 200,
			body: { resultSizeEstimate: 0 },
		}));
		expect(
			await new HttpGmail(token, none.impl).messageIds({
				label_id: "INBOX",
				newer_than_days: 1,
				max: 1,
			}),
		).toEqual({ ok: true, value: [] });
		const denied = recorder(() => ({ status: 401, body: {} }));
		expect(await new HttpGmail(token, denied.impl).profile()).toEqual({
			ok: false,
			code: "unauthorized",
		});
	});
});

describe("Google Calendar", () => {
	test("free/busy: times only; a calendar with errors fails the whole read", async () => {
		const ok = recorder(() => ({
			status: 200,
			body: {
				calendars: {
					c1: {
						busy: [
							{ start: "2026-12-15T15:00:00Z", end: "2026-12-15T16:00:00Z" },
						],
					},
				},
			},
		}));
		const cal = new HttpCalendar(token, ok.impl);
		const got = await cal.busy({
			calendar_ids: ["c1"],
			from: new Date("2026-12-14T00:00:00Z"),
			to: new Date("2026-12-20T00:00:00Z"),
		});
		expect(got).toEqual({
			ok: true,
			value: [
				{
					starts_at: new Date("2026-12-15T15:00:00Z"),
					ends_at: new Date("2026-12-15T16:00:00Z"),
				},
			],
		});
		expect(ok.seen[0]?.url).toBe(
			"https://www.googleapis.com/calendar/v3/freeBusy",
		);
		expect(JSON.parse(String(ok.seen[0]?.init.body))).toEqual({
			timeMin: "2026-12-14T00:00:00.000Z",
			timeMax: "2026-12-20T00:00:00.000Z",
			items: [{ id: "c1" }],
		});
		const bad = recorder(() => ({
			status: 200,
			body: { calendars: { c1: { errors: [{ reason: "notFound" }] } } },
		}));
		expect(
			await new HttpCalendar(token, bad.impl).busy({
				calendar_ids: ["c1"],
				from: new Date(0),
				to: new Date(1),
			}),
		).toEqual({ ok: false, code: "bad_answer" });
	});

	test("an approved visit is one event on one calendar", async () => {
		const r = recorder(() => ({ status: 200, body: { id: "e1" } }));
		const got = await new HttpCalendar(token, r.impl).insertEvent(
			"a b@group.calendar.google.com",
			{
				summary: "Visit: Jane",
				description: "Booked through Gandalf.",
				location: null,
				starts_at: new Date("2026-12-15T15:00:00Z"),
				ends_at: new Date("2026-12-15T16:00:00Z"),
			},
		);
		expect(got).toEqual({ ok: true, value: { event_id: "e1" } });
		expect(r.seen[0]?.url).toBe(
			"https://www.googleapis.com/calendar/v3/calendars/a%20b%40group.calendar.google.com/events",
		);
		expect(JSON.parse(String(r.seen[0]?.init.body))).toEqual({
			summary: "Visit: Jane",
			description: "Booked through Gandalf.",
			start: { dateTime: "2026-12-15T15:00:00.000Z" },
			end: { dateTime: "2026-12-15T16:00:00.000Z" },
		});
	});

	test("the fake keeps the same contract", async () => {
		const fake = new FakeCalendar();
		fake.blocks.set("primary-cal", [
			{ starts_at: new Date(10), ends_at: new Date(20) },
		]);
		expect(
			await fake.busy({
				calendar_ids: ["primary-cal"],
				from: new Date(0),
				to: new Date(100),
			}),
		).toEqual({
			ok: true,
			value: [{ starts_at: new Date(10), ends_at: new Date(20) }],
		});
	});
});

describe("QuickBooks Online", () => {
	test("open invoices: sandbox base, the query, minorversion, amounts left as given", async () => {
		const r = recorder(() => ({
			status: 200,
			body: {
				QueryResponse: {
					Invoice: [
						{
							Id: "130",
							DocNumber: "1042",
							TxnDate: "2026-11-01",
							DueDate: "2026-11-30",
							TotalAmt: 1500,
							Balance: 1234.5,
							CustomerRef: { value: "7", name: "Acme Ltd" },
							BillEmail: { Address: "ap@acme.test" },
							CurrencyRef: { value: "CAD" },
						},
					],
				},
			},
		}));
		const qbo = new HttpQuickBooks(token, "9130", "sandbox", r.impl);
		const got = await qbo.openInvoices();
		expect(got).toEqual({
			ok: true,
			value: [
				{
					id: "130",
					number: "1042",
					customer_name: "Acme Ltd",
					customer_email: "ap@acme.test",
					txn_on: "2026-11-01",
					due_on: "2026-11-30",
					total: 1500,
					balance: 1234.5,
					currency: "CAD",
				},
			],
		});
		const url = new URL(r.seen[0]?.url ?? "");
		expect(url.origin).toBe("https://sandbox-quickbooks.api.intuit.com");
		expect(url.pathname).toBe("/v3/company/9130/query");
		expect(url.searchParams.get("query")).toBe(
			"select * from Invoice where Balance > '0' STARTPOSITION 1 MAXRESULTS 1000",
		);
		expect(url.searchParams.get("minorversion")).toBe("75");
		expect(
			() => new HttpQuickBooks(token, "../1", "sandbox", r.impl),
		).toThrow();
		expect(
			parseInvoice({ Id: "1", DueDate: "soon", CurrencyRef: { value: "cad" } }),
		).toMatchObject({ due_on: null, currency: null });
	});

	test("production base, and the company's name", async () => {
		const r = recorder(() => ({
			status: 200,
			body: { CompanyInfo: { CompanyName: "Birchline Builders" } },
		}));
		expect(
			await new HttpQuickBooks(
				token,
				"9130",
				"production",
				r.impl,
			).companyName(),
		).toEqual({ ok: true, value: "Birchline Builders" });
		expect(new URL(r.seen[0]?.url ?? "").origin).toBe(
			"https://quickbooks.api.intuit.com",
		);
		expect(await new FakeQuickBooks().openInvoices()).toEqual({
			ok: true,
			value: [],
		});
	});
});

// Review F-9 (2026-12-13, D-161): a huge answer is refused while it streams, not after it is held.
describe("an answer is read up to 2 MB and no further", () => {
	const MB2 = 2 * 1024 * 1024;
	test("a stream that never ends is cut off just past the cap", async () => {
		let pulled = 0;
		const chunk = new Uint8Array(64 * 1024).fill(32);
		const impl = (async () =>
			new Response(
				new ReadableStream<Uint8Array>({
					pull(controller) {
						pulled += chunk.length;
						controller.enqueue(chunk);
					},
				}),
				{ status: 200 },
			)) as unknown as typeof fetch;
		expect(
			await request(impl, "https://x.example.test", { method: "GET" }),
		).toEqual({ ok: false, code: "bad_answer" });
		expect(pulled).toBeLessThanOrEqual(MB2 + 4 * chunk.length);
	});

	test("a declared length over the cap is refused before any of it is read", async () => {
		let pulled = 0;
		const impl = (async () =>
			new Response(
				new ReadableStream<Uint8Array>({
					pull(controller) {
						pulled++;
						controller.enqueue(new TextEncoder().encode("{}"));
						controller.close();
					},
				}),
				{ status: 200, headers: { "content-length": String(MB2 + 1) } },
			)) as unknown as typeof fetch;
		expect(
			await request(impl, "https://x.example.test", { method: "GET" }),
		).toEqual({ ok: false, code: "bad_answer" });
		expect(pulled).toBeLessThanOrEqual(1);
	});

	test("an answer under the cap, in many pieces and multi-byte words, reads whole", async () => {
		const text = JSON.stringify({ name: "Zoë Café ".repeat(5000) });
		const bytes = new TextEncoder().encode(text);
		const impl = (async () =>
			new Response(
				new ReadableStream<Uint8Array>({
					start(controller) {
						for (let i = 0; i < bytes.length; i += 7)
							controller.enqueue(bytes.slice(i, i + 7));
						controller.close();
					},
				}),
				{ status: 200 },
			)) as unknown as typeof fetch;
		expect(
			await request(impl, "https://x.example.test", { method: "GET" }),
		).toEqual({ ok: true, status: 200, json: JSON.parse(text) });
	});
});
