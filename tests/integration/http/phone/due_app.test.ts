import { afterEach, describe, expect, it } from "vitest";
import {
	buildDueApp,
	type DueAppDeps,
	type DueView,
} from "../../../../src/http/phone/due_app.js";

const HOST = "127.0.0.1:4311";
const ORIGIN = `http://${HOST}`;
const LABEL = "SIMULATED, NOT SENT";
const FORM = "application/x-www-form-urlencoded";

const VIEW: DueView = {
	now: new Date("2030-01-07T15:00:00Z"),
	ahead_minutes: 0,
	functions: [
		{
			number: 3,
			name: "Review <i>request</i>",
			state: "waiting",
			waiting_for: "setting.review_wait_minutes",
			switch_on: false,
		},
		{
			number: 2,
			name: "Reminders",
			state: "simulated",
			waiting_for: null,
			switch_on: true,
		},
	],
	outbox: [
		{
			id: "a",
			trigger_id: "missed_call",
			function_number: 1,
			channel: "sms",
			to: "***0123",
			at: new Date("2030-01-07T15:00:00Z"),
			body: "Hello <script>alert(1)</script>",
		},
	],
	visits: [
		{
			id: "00000000-0000-4000-8000-0000000000a1",
			who: "Dana <b>Fischer</b>",
			starts_at: new Date("2030-01-08T15:00:00Z"),
			consent: "none",
		},
		{
			id: "00000000-0000-4000-8000-0000000000a2",
			who: "Lee",
			starts_at: new Date("2030-01-09T15:00:00Z"),
			consent: "recorded",
		},
	],
};

const open: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
	for (const o of open.splice(0)) await o.close();
});

function due(overrides: Partial<DueAppDeps> = {}) {
	const did: string[] = [];
	const app = buildDueApp({
		host: HOST,
		timezone: "America/Toronto",
		view: async () => VIEW,
		advance: (minutes) => void did.push(`advance ${minutes}`),
		run: async () => {
			did.push("run");
			return { sent: 2, awaiting: 0 };
		},
		try: async (n) => {
			did.push(`try ${n}`);
			return { outcome: "refused", reason: "no_consent" };
		},
		turn: async (n, on) => void did.push(`turn ${n} ${on}`),
		consent: async (id) => {
			did.push(`consent ${id}`);
			return true;
		},
		...overrides,
	});
	open.push(app);
	const post = (
		url: string,
		payload: string,
		headers: Record<string, string> = {},
	) =>
		app.inject({
			method: "POST",
			url,
			payload,
			headers: { host: HOST, origin: ORIGIN, "content-type": FORM, ...headers },
		});
	return { app, did, post };
}

describe("the due page's door", () => {
	it("serves a loopback address only", () => {
		expect(() => due({ host: "0.0.0.0:4311" })).toThrow();
		expect(() => due({ host: "example.com:80" })).toThrow();
	});

	it("refuses another host, another site and a write with no origin of its own", async () => {
		const { app, did, post } = due();
		const host = await app.inject({ url: "/", headers: { host: "evil.test" } });
		expect(host.statusCode).toBe(421);
		const read = await app.inject({
			url: "/",
			headers: { host: HOST, "sec-fetch-site": "cross-site" },
		});
		expect(read.statusCode).toBe(403);
		for (const origin of ["http://evil.test", "null", ""])
			expect((await post("/run", "", { origin })).statusCode).toBe(403);
		const bare = await app.inject({
			method: "POST",
			url: "/run",
			headers: { host: HOST, "content-type": FORM },
		});
		expect(bare.statusCode).toBe(403);
		expect(
			(await post("/run", "{}", { "content-type": "application/json" }))
				.statusCode,
		).toBe(415);
		expect(did).toEqual([]);
	});

	it("a form on the page reaches it: the page lets the browser send its own origin", async () => {
		const { app } = due();
		const res = await app.inject({ url: "/", headers: { host: HOST } });
		expect(res.headers["referrer-policy"]).toBe("same-origin");
		expect(res.headers["content-security-policy"]).toContain(
			"form-action 'self'",
		);
		expect(res.headers["x-frame-options"]).toBe("DENY");
	});
});

describe("the due page", () => {
	it("labels every message, escapes what it shows and has no script", async () => {
		const { app } = due();
		const { body } = await app.inject({ url: "/", headers: { host: HOST } });
		expect(body).toContain(LABEL);
		expect(body).toContain("Hello &lt;script&gt;");
		expect(body).not.toContain("<script");
		expect(body).not.toContain("<i>");
		expect(body).toContain("setting.review_wait_minutes");
	});

	it("advances, runs, tries and switches, then goes back to the page with what came of it", async () => {
		const { app, did, post } = due();
		for (const [url, body] of [
			["/advance", "minutes=60"],
			["/run", ""],
			["/functions/3/try", ""],
			["/functions/3/turn", "to=on"],
			["/functions/3/turn", "to=off"],
		] as const) {
			const res = await post(url, body);
			expect(res.statusCode, url).toBe(303);
			expect(res.headers.location).toBe("/");
		}
		expect(did).toEqual([
			"advance 60",
			"run",
			"try 3",
			"turn 3 true",
			"turn 3 false",
		]);
		await post("/functions/3/try", "");
		const page = await app.inject({ url: "/", headers: { host: HOST } });
		expect(page.body).toContain("no_consent");
	});

	/* F-02, Task 7; fix round 1, F5: the old words ("Nothing goes out until you run what is due") are
	   untrue while the loop runs, and "within a minute" (asserted here before) while it does not.
	   This app was told nothing of a loop, so it promises no minutes; the process that has one is
	   tests/integration/cli/testdrive_follow_ups.test.ts. */
	it("after the clock moved it promises no minutes and offers the run", async () => {
		const { app, post } = due();
		expect((await post("/advance", "minutes=60")).statusCode).toBe(303);
		const { body } = await app.inject({ url: "/", headers: { host: HOST } });
		const said =
			/<p class="said" role="status">([\s\S]*?)<\/p>/.exec(body)?.[1] ?? "";
		expect(said).toContain("The clock moved.");
		expect(said).toContain(LABEL);
		expect(said).toMatch(/\brun\b/i);
		expect(said).not.toMatch(/minute|Nothing goes out until/i);
	});

	it("refuses what is not a function, a time or a switch", async () => {
		const { did, post } = due();
		for (const [url, body] of [
			["/advance", "minutes=-1"],
			["/advance", "minutes=1e9"],
			["/advance", ""],
			["/functions/31/try", ""],
			["/functions/x/try", ""],
			["/functions/3/turn", "to=maybe"],
		] as const)
			expect((await post(url, body)).statusCode, url).toBe(400);
		expect(did).toEqual([]);
	});

	it("says no more than that it failed when something fails", async () => {
		const { post } = due({
			run: async () => {
				throw new Error("secret +14165550123");
			},
		});
		const res = await post("/run", "");
		expect(res.statusCode).toBe(500);
		expect(res.body).not.toContain("secret");
	});
});

describe("what the page says", () => {
	const A1 = "00000000-0000-4000-8000-0000000000a1";
	const body = async (app: ReturnType<typeof due>["app"]) =>
		(await app.inject({ url: "/", headers: { host: HOST } })).body;
	it("times are in the business's time zone, and it says which", async () => {
		const page = await body(due().app);
		expect(page).toContain("America/Toronto");
		expect(page).toMatch(/Jan\.? 7, 2030, 10:00:00\sa\.m\. EST/);
		expect(page).toMatch(/Jan\.? 8, 2030, 10:00:00\sa\.m\. EST/);
		expect(page).not.toMatch(/\d{4}-\d\d-\d\dT/);
	});
	it("a fictional consent is offered for a visit that has none, and labelled so", async () => {
		const { app, did, post } = due();
		const page = await body(app);
		expect(page).toContain("Dana &lt;b&gt;Fischer");
		expect(page.match(/\/visits\/[^/]+\/consent/g)).toEqual([
			`/visits/${A1}/consent`,
		]);
		expect(page).toContain("Record a FICTIONAL consent (test drive only)");
		expect((await post(`/visits/${A1}/consent`, "")).statusCode).toBe(303);
		expect(await body(app)).toContain("Nobody agreed to anything");
		expect((await post("/visits/1/consent", "")).statusCode).toBe(400);
		expect(did).toEqual([`consent ${A1}`]);
	});
	it("a daily limit is said in words, and that it is not a fault", async () => {
		const { app, post } = due({
			try: async () => ({
				outcome: "refused",
				reason: "cap_reached: cross_function",
			}),
		});
		await post("/functions/3/try", "");
		const page = await body(app);
		expect(page).toContain("A daily limit, not a fault");
		expect(page).toContain("one person gets one a day across all functions");
		const other = due({
			try: async () => ({
				outcome: "refused",
				reason: "review_request_within_a_day",
			}),
		});
		await other.post("/functions/15/try", "");
		expect(await body(other.app)).toContain("A rule, not a fault");
	});
});
