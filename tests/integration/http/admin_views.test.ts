import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ManualClock } from "../../../src/adapters/clock/manual.js";
import { calls, callTurns, tasks } from "../../../src/db/schema.js";
import { createFormatter } from "../../../src/http/admin/format.js";
import { STYLESHEET } from "../../../src/http/admin/styles/index.js";
import { PRIORITY_HIGH } from "../../../src/services/tasks.js";
import {
	type AdminFixture,
	createAdminFixture,
	GOOD_AUTH,
	XSS_IMG,
	XSS_SCRIPT,
} from "./support.js";
import { watchWords } from "./words_watch.js";

const watch = watchWords(15);
const bareClock = new ManualClock(new Date("2030-01-07T15:00:00.000Z"));
let fx: AdminFixture;
beforeAll(async () => {
	fx = await createAdminFixture(
		{ locale: { timezone: "America/Toronto", currency: "CAD" } },
		watch,
	);
});
afterAll(async () => {
	await fx.close();
});

async function get(url: string) {
	return fx.app.inject({
		method: "GET",
		url,
		headers: { authorization: GOOD_AUTH },
	});
}

const ESCAPED_SCRIPT = "&lt;script&gt;alert(1)&lt;/script&gt;";
const ESCAPED_IMG = "&quot;&gt;&lt;img src=x onerror=1&gt;";

describe("escaping", () => {
	const pages: [string, () => string, boolean, boolean][] = [
		["call detail", () => `/calls/${fx.callId}`, true, true],
		["leads", () => "/leads", true, true],
		["appointments", () => "/appointments", true, false],
		["tasks", () => "/tasks", true, true],
		["products", () => "/products", true, false],
	];
	for (const [name, url, script, img] of pages) {
		test(`${name}: payloads are escaped, never raw`, async () => {
			const res = await get(url());
			expect(res.statusCode).toBe(200);
			expect(res.body).not.toContain("<script>alert(1)");
			expect(res.body).not.toContain("<img src=x");
			if (script) expect(res.body).toContain(ESCAPED_SCRIPT);
			if (img) expect(res.body).toContain(ESCAPED_IMG);
		});
	}
	test("no page contains an unescaped payload anywhere", async () => {
		for (const url of ["/", "/calls", "/offers", `/calls/${fx.callId}`]) {
			const res = await get(url);
			expect(res.body).not.toContain(XSS_SCRIPT);
			expect(res.body).not.toContain(XSS_IMG);
		}
	});
	test("contact name on the call detail is escaped", async () => {
		const res = await get(`/calls/${fx.callId}`);
		expect(res.body).toContain(`Pat ${ESCAPED_SCRIPT}`);
	});
});

describe("calls", () => {
	test("list masks numbers to the last four digits, newest first, with flags", async () => {
		const res = await get("/calls");
		expect(res.body).toContain("****0123");
		expect(res.body).not.toContain("+15550100123");
		expect(res.body).not.toContain("15550100123");
		expect(res.body.indexOf("****0123")).toBeLessThan(
			res.body.indexOf("****0777"),
		);
		expect(res.body).toContain("Simulated");
		expect(res.body).toContain('<span class="pill pill-danger">Urgent</span>');
	});

	test("Home's call rows mask numbers too, urgent and recent", async () => {
		const { body } = await get("/");
		const rows = body.match(
			/<a href="\/calls\/[^"]+" class="feed-row[\s\S]*?<\/a>/g,
		);
		expect(rows?.length).toBeGreaterThan(1);
		for (const row of rows ?? []) {
			expect(row).toMatch(
				/<span class="feed-from">(?:\*{4}\d{4}|unknown)<\/span>/i,
			);
			expect(row.replace(/\shref="[^"]*"/, "")).not.toMatch(/\d{5}/);
		}
		expect(body).toContain("****0123");
		expect(body).not.toContain("0100123");
		expect(body).toMatch(/class="feed-row is-urgent"/);
	});

	test("detail shows full parties, disclosure, transcript in order with markers, and related records", async () => {
		const res = await get(`/calls/${fx.callId}`);
		expect(res.body).toContain("+15550100123");
		expect(res.body).toContain("v1");
		expect(res.body.indexOf("Hello")).toBeLessThan(
			res.body.indexOf("How can I help?"),
		);
		expect(res.body).toContain("turn-caller");
		expect(res.body).toContain("turn-assistant");
		expect(res.body).toContain("Cut off");
		expect(res.body).toContain("confidence 0.91");
		expect(res.body).toContain("total_ms 120");
		expect(res.body).toContain("search_products");
		expect(res.body).toContain("call_started");
		expect(res.body).toContain("disclosed");
	});

	test("the note's place first, then who, then the words, then Details", async () => {
		const { body } = await get(`/calls/${fx.callId}`);
		const at = [
			'id="note"',
			'id="who"',
			'id="transcript"',
			'<details class="more"',
		].map((s) => body.indexOf(s));
		expect(at.every((n) => n > 0)).toBe(true);
		expect([...at].sort((a, b) => a - b)).toEqual(at);
		expect(body.match(/<details class="more"/g)).toHaveLength(1);
	});

	test("the note is the call's own, and nothing is called confirmed that was not", async () => {
		const { body } = await get(`/calls/${fx.callId}`);
		const note = body.slice(
			body.indexOf('id="note"'),
			body.indexOf('id="who"'),
		);
		expect(note).not.toContain("There is no note for this call yet");
		expect(note).toContain("Construction inquiry");
		expect(note).toContain("<p>Urgent.</p>");
		const head = body.slice(
			body.indexOf('id="note"'),
			body.indexOf('id="transcript"'),
		);
		expect(head).not.toMatch(/\(confirmed|verified|booked|Left no request/i);
		expect(head).toContain("It does not prove who called.");
		expect(head).toContain("+15550100123");
		expect(head).toContain(`href="/contacts/${fx.contactId}"`);
	});

	test("a call that has not ended says so, and one with nobody linked says that", async () => {
		const [open] = await fx.deps.db
			.insert(calls)
			.values({
				direction: "inbound",
				provider: "simulator",
				providerCallId: "still-open",
				startedAt: fx.deps.clock.now(),
			})
			.returning({ id: calls.id });
		const { body } = await get(`/calls/${open?.id}`);
		expect(body).toContain("<p>This call has not ended.</p>");
		expect(body).not.toContain("There is no note for this call yet.");
		expect(body).not.toContain("Nothing for you to do.");
		expect(body).toContain("Nobody linked");
		expect(body).toContain("No words on record.");
		await fx.deps.db.delete(calls).where(eq(calls.id, open?.id ?? ""));
	});

	test("an ended call with no words on record has a note of what is on record", async () => {
		const at = fx.deps.clock.now();
		const [silent] = await fx.deps.db
			.insert(calls)
			.values({
				direction: "inbound",
				provider: "simulator",
				providerCallId: "ended-without-words",
				startedAt: at,
				endedAt: at,
				endReason: "caller_hangup",
			})
			.returning({ id: calls.id });
		await fx.deps.db.insert(callTurns).values({
			callId: silent?.id ?? "",
			seq: 1,
			role: "caller",
			kind: "dtmf",
			text: "1",
		});
		const { body } = await get(`/calls/${silent?.id}`);
		expect(body).not.toContain("There is no note for this call yet");
		// A key was pressed: somebody was there.
		expect(body).toContain("<p>Left no request.</p>");
		expect(body).toContain("<p>No number on record.</p>");
		expect(body).not.toContain("Missed call");
		expect(body).toContain("No words on record.");
		expect(body).not.toContain("The words are below");
		await fx.deps.db
			.delete(callTurns)
			.where(eq(callTurns.callId, silent?.id ?? ""));
		await fx.deps.db.delete(calls).where(eq(calls.id, silent?.id ?? ""));
		const spoken = (await get(`/calls/${fx.callId}`)).body;
		expect(spoken).not.toContain("There is no note for this call yet");
	});

	test("the transcript is words; timings, steps and the record are in Details", async () => {
		const { body } = await get(`/calls/${fx.callId}`);
		const main = body.slice(body.indexOf("<main"));
		const cut = main.indexOf('<details class="more"');
		for (const inner of [
			"confidence 0.91",
			"total_ms 120",
			"search_products",
			"call_started",
			"disclosed",
			"v1",
		]) {
			expect(main.slice(0, cut), inner).not.toContain(inner);
			expect(main.slice(cut), inner).toContain(inner);
		}
		const words = main.slice(main.indexOf('id="transcript"'), cut);
		expect(words).toContain("<b>Caller</b>");
		expect(words).toContain("<b>Receptionist</b>");
		expect(words.indexOf("Hello")).toBeGreaterThan(0);
		expect(words.indexOf("Hello")).toBeLessThan(
			words.indexOf("How can I help?"),
		);
		expect(words).toContain("Cut off");
	});

	test("simulated call detail is labelled", async () => {
		const res = await get(`/calls/${fx.simulatedCallId}`);
		expect(res.statusCode).toBe(200);
		expect(res.body).toContain("Simulated");
	});

	test("invalid or unknown ids are 404, not 500", async () => {
		for (const id of [
			"not-a-uuid",
			"00000000-0000-4000-8000-000000000000",
			"1; drop table calls",
			"%00",
		]) {
			const res = await get(`/calls/${encodeURIComponent(id)}`);
			expect(res.statusCode, id).toBe(404);
		}
	});

	test("paging: ?before returns older calls only; bad value is 400", async () => {
		const res = await get(
			`/calls?before=${encodeURIComponent("2030-01-07T00:00:00.000Z")}`,
		);
		expect(res.statusCode).toBe(200);
		expect(res.body).toContain("****0777");
		expect(res.body).not.toContain("****0123");
		expect((await get("/calls?before=yesterday")).statusCode).toBe(400);
	});

	test("a full page links to the next older page", async () => {
		const base = new Date("2029-01-01T00:00:00.000Z").getTime();
		await fx.deps.db.insert(calls).values(
			Array.from({ length: 51 }, (_, i) => ({
				direction: "inbound",
				provider: "bulk",
				providerCallId: `bulk-${i}`,
				startedAt: new Date(base + i * 60_000),
			})),
		);
		const res = await get("/calls");
		expect(res.body).toMatch(/href="\/calls\?before=[^"]+" rel="next"/);
	});
});

describe("labels, formats and ordering", () => {
	test("example rows are labelled wherever shown", async () => {
		for (const url of ["/leads", "/tasks", "/products"]) {
			expect((await get(url)).body, url).toContain("Example data");
		}
	});

	test("appointments use the business timezone when configured", async () => {
		const res = await get("/appointments");
		// 2030-01-08T15:00Z is 10:00 in Toronto, the day after the fixture's now.
		expect(res.body).toContain(
			'<time datetime="2030-01-08T15:00:00.000Z">Tomorrow, 10:00</time>',
		);
		expect(res.body).not.toMatch(/time zone not set/i);
	});

	test("no page shows a machine's date outside Details; Details keeps the exact stamp and its zone", async () => {
		for (const url of [
			"/",
			"/calls",
			"/tasks",
			"/leads",
			"/appointments",
			"/offers",
			`/calls/${fx.callId}`,
			`/contacts/${fx.contactId}`,
		]) {
			const main =
				/<main[\s\S]*<\/main>/.exec((await get(url)).body)?.[0] ?? "";
			const open = main.replace(
				/<details class="more"[\s\S]*?<\/details>/g,
				"",
			);
			const seen = open.replace(/<[^>]+>/g, " ");
			expect(seen, url).not.toMatch(/\d{4}-\d{2}-\d{2}|\bE[SD]T\b/);
			expect(
				open.match(/<time datetime="[^"]+Z">/g)?.length,
				url,
			).toBeGreaterThan(0);
		}
		const call = (await get(`/calls/${fx.callId}`)).body;
		const details =
			/<details class="more"[\s\S]*<\/details>/.exec(call)?.[0] ?? "";
		const stamps = details.match(/<time datetime="[^"]+">[^<]*<\/time>/g) ?? [];
		expect(stamps.length).toBeGreaterThan(4);
		for (const stamp of stamps)
			expect(stamp).toMatch(/>\d{4}-\d{2}-\d{2}\s\d{2}:\d{2}\sE[SD]T<\/time>$/);
	});

	test("products: price from cents with currency, unknown otherwise", async () => {
		const res = await get("/products");
		expect(res.body).toContain("123.45 CAD");
		expect(res.body).toContain("Unknown");
	});

	test("tasks: urgent first", async () => {
		const res = await get("/tasks");
		expect(res.body.indexOf("Gas smell")).toBeLessThan(
			res.body.indexOf("Call back"),
		);
	});

	test("tasks: a high priority is a word, an ordinary one is nothing", async () => {
		const [made] = await fx.deps.db
			.insert(tasks)
			.values([
				{ kind: "callback", title: "Ring first", priority: PRIORITY_HIGH },
			])
			.returning({ id: tasks.id });
		const rows =
			(await get("/tasks")).body.match(/<tr role="row".*?<\/tr>/gs) ?? [];
		const row = (title: string) => rows.find((r) => r.includes(title)) ?? "";
		expect(row("Ring first")).toContain("High priority");
		expect(row("Call back")).not.toContain("priority");
		expect(row("Call back")).not.toMatch(/<td[^>]*>0<\/td>/);
		await fx.deps.db.delete(tasks).where(eq(tasks.id, made?.id ?? ""));
	});

	test("offers show requests, and the prices discussed with their rules version in Details", async () => {
		const res = await get("/offers");
		expect(res.body).toContain("v3");
		expect(res.body).toContain("Counter-offer");
		expect(res.body).toContain("100.00 CAD");
	});

	test("Home counts open tasks by kind and lists urgent calls", async () => {
		const res = await get("/");
		expect(res.body).toMatch(/Urgent<\/a> <b>1<\/b>/);
		expect(res.body).toContain("Urgent calls");
	});

	test("semantic structure: header, nav, main, th scope, viewport", async () => {
		const res = await get("/tasks");
		for (const needle of [
			"<header",
			"<nav",
			"<main",
			'<th scope="col"',
			'name="viewport"',
			'lang="en"',
		]) {
			expect(res.body, needle).toContain(needle);
		}
	});
});

describe("unconfigured timezone", () => {
	test("every time on every page says the zone is not set, beside the time", async () => {
		const bare = await createAdminFixture();
		for (const url of [
			"/appointments",
			"/calls",
			"/tasks",
			"/",
			"/leads",
			`/calls/${bare.callId}`,
			`/contacts/${bare.contactId}`,
		]) {
			const { body } = await bare.app.inject({
				method: "GET",
				url,
				headers: { authorization: GOOD_AUTH },
			});
			const times = body.match(/<time datetime="[^"]+">[^<]*<\/time>/g) ?? [];
			expect(times.length, url).toBeGreaterThan(0);
			expect(
				body.match(/\d{2}:\d{2}(?:\sUTC)?<\/time> \(time zone not set\)/g) ??
					[],
				url,
			).toHaveLength(times.length);
			expect(body, url).toContain("Time zone not set: times are in UTC.");
		}
		const appointments = await bare.app.inject({
			method: "GET",
			url: "/appointments",
			headers: { authorization: GOOD_AUTH },
		});
		expect(appointments.body).toContain(
			'<time datetime="2030-01-08T15:00:00.000Z">Tomorrow, 15:00</time> (time zone not set)',
		);
		await bare.close();
	});

	test("an instant never breaks; only the notice may", () => {
		const unset = createFormatter({ locale: {} } as never, bareClock);
		expect(unset.time(new Date("2030-01-08T15:00:00.000Z")).value).toBe(
			'<time datetime="2030-01-08T15:00:00.000Z">Tomorrow, 15:00</time> (time zone not set)',
		);
		expect(STYLESHEET).toMatch(/\ntime \{ white-space: nowrap; \}/);
		expect(unset.time(null).value).toBe("-");
	});
});

describe("health", () => {
	test("healthz and readyz answer behind authentication", async () => {
		expect((await get("/healthz")).json()).toEqual({ status: "ok" });
		expect((await get("/readyz")).json()).toEqual({ status: "ready" });
	});

	test("readyz is 503 when the database is closed, without detail", async () => {
		const own = await createAdminFixture();
		await own.deps.close();
		const res = await own.app.inject({
			method: "GET",
			url: "/readyz",
			headers: { authorization: GOOD_AUTH },
		});
		expect(res.statusCode).toBe(503);
		expect(res.json()).toEqual({
			status: "unavailable",
			code: "database_unavailable",
		});
		await own.app.close();
	});
});
