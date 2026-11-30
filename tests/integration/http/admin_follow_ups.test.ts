import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
	carrierDeliveries,
	contacts,
	followUpOutbox,
	followUpQueue,
	followUpSwitches,
	jobs,
	messageTemplates,
	offerPolicies,
} from "../../../src/db/schema.js";
import { processHeartbeats } from "../../../src/db/schema_heartbeats.js";
import { STARTER_TEMPLATES } from "../../../src/domain/automations/run/templates.js";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import { words } from "../../../src/http/admin/components.js";
import { createFormatter } from "../../../src/http/admin/format.js";
import { toneOf } from "../../../src/http/admin/tone.js";
import { functionsPage } from "../../../src/http/admin/view_functions.js";
import { sendReply } from "../../../src/services/delivery/replies.js";
import type { BoardRow } from "../../../src/services/follow_ups/board.js";
import { recordClock, recordWorker } from "../../../src/services/heartbeats.js";
import { FakeSender, ON } from "../delivery/support.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import {
	claimsAboutSending,
	listPages,
	withoutTestMode,
} from "./page_claims.js";
import { buildFixtureLogin, GOOD_AUTH, OWN_ORIGIN } from "./support.js";
import { watchWords } from "./words_watch.js";

const watch = watchWords(30);

/*
 * The owner's follow-up pages: behind the login, same-origin POSTs only, every delivery
 * labelled, and no function shown as working without a row or a call behind it.
 */

/* C3: a worker that is on can send such a row, so no page says it was not sent. A row with no
   delivery record of its own (FL-119). */
const LABEL = "Prepared";
const HOUR = 3_600_000;
let deps: TestDeps;
let app: FastifyInstance;

beforeAll(async () => {
	deps = await createTestDeps({
		business: { name: "Example Build Co" },
		locale: { timezone: "America/Toronto", currency: "CAD" },
	});
	app = buildAdminApp({ services: deps, login: await buildFixtureLogin() });
	watch(app);
	await app.ready();
});
afterAll(async () => {
	await app.close();
	await deps.close();
});

const get = async (url: string) =>
	app.inject({ method: "GET", url, headers: { authorization: GOOD_AUTH } });
const post = (
	url: string,
	fields: Record<string, string> = {},
	headers: Record<string, string> = OWN_ORIGIN,
) =>
	app.inject({
		method: "POST",
		url,
		headers: {
			authorization: GOOD_AUTH,
			"content-type": "application/x-www-form-urlencoded",
			...headers,
		},
		payload: new URLSearchParams(fields).toString(),
	});
/** The page's table row of one function. */
async function row(number: number): Promise<string> {
	const { body } = await get("/functions");
	const rows = body.match(/<tr role="row">.*?<\/tr>/gs) ?? [];
	return (
		rows.find((r) => r.includes(`action="/functions/${number}/switch"`)) ?? ""
	);
}

describe("the pages as they ship", () => {
	test("thirty rows, every switch off, none working, and no row said to be anything", async () => {
		const { body, statusCode } = await get("/functions");
		expect(statusCode).toBe(200);
		expect(body.match(/\/functions\/\d+\/switch/g)).toHaveLength(30);
		expect(body.match(/value="on"/g)).toHaveLength(30);
		expect(body).not.toContain("outbox row");
		expect(body.match(/Waiting for: /g)).toHaveLength(30);
		expect(body).not.toContain("read-only");
		const follow = await get("/follow-ups");
		expect(follow.statusCode).toBe(200);
		// FL-119: each row says what became of it, so no page says that it does not.
		for (const page of [body, follow.body])
			expect(page).not.toMatch(/Whether one went out is not shown/);
		expect((await get("/calls")).body).not.toContain("read-only");
		for (const url of listPages()) {
			const res = await get(url);
			expect(res.statusCode, url).toBe(200);
			expect(claimsAboutSending(res.body), url).toEqual([]);
		}
		for (const page of [body, follow.body])
			expect(
				page.slice(page.indexOf("<main"), page.indexOf("</main>")),
			).toContain("Sending: not known");
	});

	test("the button that makes what is due says so, and says it may be sent", async () => {
		const { body } = await get("/follow-ups");
		const form =
			/<form[^>]*action="\/follow-ups\/run"[\s\S]*?<\/form>\s*<p class="hint">([^<]*)<\/p>/.exec(
				body,
			);
		expect(form?.[0]).toContain(">Run the follow-ups now</button>");
		expect(form?.[1]).toBe(
			"What is due is made now, and may be sent if sending is on. Sending: not known.",
		);
		// It writes messages, so nothing on the page may call it a look.
		expect(body).not.toMatch(/\b(?:check|look|preview)\w*\b[^<]{0,20}\bdue\b/i);
		expect(body).not.toMatch(/next check/i);
	});

	test("what was prepared for many people waits for a yes; only a message made is Prepared", async () => {
		const body = (await get("/follow-ups")).body;
		expect(body).toContain(">Draft: pre season</button>");
		expect(body).toContain("None drafted.");
		expect(body).not.toMatch(/Prepare[: ]|None prepared/);
		expect(words("prepared")).toBe("waiting for your yes");
		expect(toneOf("prepared")).toBe("copper");
	});

	test("a message that shares another's row was made together with it, not sent", async () => {
		const at = new Date("2030-01-08T15:00:00Z");
		const row = {
			number: 4,
			name: "Referral",
			state: "simulated",
			switch_on: true,
			note: null,
			waiting_for: null,
			last: { at, outcome: "simulated, not sent", reason: null },
			outbox_id: null,
			call_id: null,
			task_id: null,
			sent_under: 3,
			can_simulate: true,
		} as unknown as BoardRow;
		for (const sending of ["off", "on", "not_known"] as const) {
			const page = functionsPage(
				[row],
				createFormatter(deps.config, deps.clock),
				{ clock: { tone: "ok", text: "Last ran 1 minute ago" }, sending },
			).value;
			expect(page).toContain("made together with number 3");
			expect(page).not.toMatch(/sent together|sent under/);
			// The row's own words, whatever the worker does: "Prepared", neither sent nor not sent.
			expect(page.match(/<td [^>]*>.*?<\/td>/gs)?.join("")).not.toMatch(
				/\bsent\b/i,
			);
			expect(page).toContain(`>${LABEL}<`);
		}
	});

	test("no login, or another site: nothing is done", async () => {
		for (const url of [
			"/functions/3/switch",
			"/functions/3/simulate",
			"/follow-ups/run",
		]) {
			const anonymous = await app.inject({
				method: "POST",
				url,
				headers: { "content-type": "application/x-www-form-urlencoded" },
				payload: "enabled=on",
			});
			expect(anonymous.statusCode).toBe(401);
			const other = await post(
				url,
				{ enabled: "on" },
				{
					host: OWN_ORIGIN.host,
					origin: "http://evil.example",
					"sec-fetch-site": "cross-site",
				},
			);
			expect(other.statusCode).toBe(403);
			// FL-74: a browser that says nothing of where the form came from.
			expect((await post(url, { enabled: "on" }, {})).statusCode).toBe(403);
		}
		expect(await deps.db.select().from(followUpSwitches)).toEqual([]);
	});

	test("what is not an action, a function or the fields of one is refused in fixed words", async () => {
		expect((await post("/follow-ups/drop-everything")).statusCode).toBe(404);
		expect((await post("/functions/31/simulate")).statusCode).toBe(404);
		const bad = await post("/follow-ups/setting", {
			key: "<script>x</script>",
			value: "1",
		});
		expect(bad.statusCode).toBe(404);
		expect(bad.body).not.toContain("<script>x");
		expect(
			(await post("/follow-ups/setting", { key: "quiet_hours", value: "{" }))
				.statusCode,
		).toBe(422);
		expect(
			(await post("/follow-ups/job-complete", { job_id: "x", extra: "1" }))
				.statusCode,
		).toBe(422);
		expect(
			(
				await post("/follow-ups/offer-draft", {
					kind: "repeat_customer",
					amount_minor: "12.50",
					currency: "CAD",
				})
			).statusCode,
		).toBe(422);
		expect(await deps.db.select().from(offerPolicies)).toEqual([]);
	});

	test("simulate refuses a function that is off and one answered on a call", async () => {
		const off = await post("/functions/3/simulate");
		expect(off.statusCode).toBe(422);
		expect(off.body).toContain("ships off");
		expect((await post("/functions/19/simulate")).statusCode).toBe(422);
	});
});

describe("one function from off to a simulated message, by the pages alone", () => {
	test("settings, wording, consent, a job, the switch, simulate, and the row it made", async () => {
		const [person] = await deps.db
			.insert(contacts)
			.values({
				fullName: "Pat <b>Example</b>",
				phoneE164: "+14165550123",
				phoneOwnership: "caller_id",
			})
			.returning();
		const contact_id = person?.id ?? "";
		const steps: [string, Record<string, string>][] = [
			[
				"setting",
				{ key: "quiet_hours", value: '{"start":"21:00","end":"08:00"}' },
			],
			["setting", { key: "per_trigger_per_day", value: "20" }],
			["setting", { key: "review_wait_minutes", value: "60" }],
			["setting", { key: "review_link", value: '"https://review.example/us"' }],
			[
				"template-draft",
				{
					trigger_id: "review_after_completion",
					channel: "sms",
					body: STARTER_TEMPLATES.review_after_completion,
				},
			],
			[
				"consent",
				{
					contact_id,
					channel: "sms",
					purpose: "service",
					status: "given",
					source: "in_person",
					wording_version: "v1",
				},
			],
			["job-create", { contact_id, service_id: "" }],
		];
		for (const [name, fields] of steps) {
			const res = await post(`/follow-ups/${name}`, fields);
			expect(res.statusCode, name).toBe(303);
			expect(res.headers.location).toBe("/follow-ups");
		}
		expect(await row(3)).toContain(
			"approved wording for review after completion",
		);
		const [template] = await deps.db.select().from(messageTemplates);
		await post("/follow-ups/template-approve", {
			template_id: template?.id ?? "",
		});
		const [job] = await deps.db.select().from(jobs);
		await post("/follow-ups/job-complete", { job_id: job?.id ?? "" });
		expect(
			(await post("/functions/3/switch", { enabled: "on" })).headers.location,
		).toBe("/functions");
		deps.clock.advance(2 * HOUR);
		expect((await post("/functions/3/simulate")).statusCode).toBe(303);

		const [sent] = await deps.db.select().from(followUpOutbox);
		expect(sent?.simulated).toBe(true);
		const three = await row(3);
		expect(three).toContain(`/follow-ups/outbox/${sent?.id}`);
		expect(three).toContain(LABEL);
		expect(three).not.toContain("Waiting for:");
		const nine = await row(9);
		expect(nine).toContain("Waiting for:");
		expect(nine).not.toContain("/follow-ups/outbox/");

		const message = await get(`/follow-ups/outbox/${sent?.id}`);
		expect(message.statusCode).toBe(200);
		expect(message.body).toContain(LABEL);
		expect(
			message.body.slice(
				message.body.indexOf("<main"),
				message.body.indexOf("</main>"),
			),
		).toContain("Sending: not known");
		expect(message.body).toContain("https://review.example/us");
		expect(message.body).not.toContain("+14165550123");
		const list = await get("/follow-ups");
		expect(list.body).toContain(LABEL);
		expect(list.body).not.toContain("<b>Example");
		expect(list.body).not.toContain("+14165550123");
		expect((await get("/follow-ups/outbox/nope")).statusCode).toBe(404);
		/* Once only. */
		await post("/functions/3/simulate");
		await post("/follow-ups/run");
		expect(await deps.db.select().from(followUpOutbox)).toHaveLength(1);
	});
});

// F-02, Task 8. Last in the file: it moves the shared clock.
describe("whether the clock runs and whether anything is sent", () => {
	const sendingLines = (page: string) => [
		...new Set(
			page.match(/Test mode: nothing is sent|Sending: (?:on\b|not known)/g),
		),
	];
	/** `label`: what the row of function 3 says of itself, on every page that shows it. */
	const says = async (texts: string[], not: string[] = [], label = LABEL) => {
		const said = new Set<string>();
		for (const url of ["/functions", "/follow-ups"]) {
			const { statusCode, body } = await get(url);
			expect(statusCode, url).toBe(200);
			for (const text of texts) expect(body, url).toContain(text);
			for (const text of not) expect(body, url).not.toContain(text);
			// C7: absolute sentences that are false while a worker sends.
			expect(body, url).not.toMatch(
				/<script|nothing (leaves|can leave)|No provider is connected/i,
			);
			// Fix round 1, F4: no claim that nothing is sent beside a worker that sends, row labels
			// included.
			if (body.includes("Sending: on"))
				expect(body, url).not.toMatch(/not sent|nothing is sent/i);
			// The join with UI-02: one label in every state, and nothing else claimed (the ruled line
			// of test mode aside). The shell, the strip and the button say one thing of sending.
			expect(body, url).toContain(`>${label}</span>`);
			expect(claimsAboutSending(withoutTestMode(body)), url).toEqual([]);
			expect(body, url).not.toMatch(/SIMULATED|IN THE OUTBOX/);
			const lines = sendingLines(body);
			expect(lines, url).toHaveLength(1);
			expect(body.slice(body.indexOf('<footer class="site-footer"'))).toContain(
				lines[0],
			);
			said.add(lines[0] ?? "");
		}
		// J-1: the page of one message says the same one thing, in its main and in its foot.
		expect(said.size).toBe(1);
		const [box] = await deps.db.select().from(followUpOutbox);
		const url = `/follow-ups/outbox/${box?.id}`;
		const { statusCode, body } = await get(url);
		expect(statusCode, url).toBe(200);
		const foot = body.indexOf('<footer class="site-footer"');
		expect(foot, url).toBeGreaterThan(0);
		for (const part of [body.slice(0, foot), body.slice(foot)])
			expect(sendingLines(part), url).toEqual([...said]);
		expect(body, url).toContain(`>${label}<`);
		expect(claimsAboutSending(withoutTestMode(body)), url).toEqual([]);
		expect(body, url).not.toMatch(/<script|SIMULATED|IN THE OUTBOX/);
	};
	const TEST_MODE = "Test mode: nothing is sent";

	// Catches: a claim with no row behind it.
	test("with no row it claims nothing", async () => {
		await says(
			["The clock is not running", "Sending: not known", LABEL],
			[TEST_MODE, "Last ran", "Sending: on"],
		);
	});

	test("what was recorded is what is said", async () => {
		await recordClock(deps, { ok: true });
		await recordWorker(deps, "off");
		deps.clock.advance(120_000);
		await says(
			["Last ran 2 minutes ago", TEST_MODE],
			["The clock is not running", "Sending:"],
		);
		await recordWorker(deps, "on");
		// Fix round 1, F4: no label that says "not sent" beside "Sending: on" (the join: "Prepared").
		await says(["Sending: on", LABEL], [TEST_MODE, "NOT SENT"]);
		// Review Focus 4: an off worker beside it.
		deps.clock.advance(15_000);
		await recordWorker(deps, "off");
		await says(["Sending: on"], [TEST_MODE]);
	});

	test("eleven minutes with failed passes is a warning with its reason; silence is not running", async () => {
		await recordClock(deps, { ok: true });
		deps.clock.advance(660_000);
		await recordClock(deps, { ok: false, kind: "switches_unreadable" });
		await says(
			[
				"Warning: last ran 11 minutes ago. The switches could not be read.",
				// The sending worker has been silent as long: nothing is claimed for it.
				"Sending: not known",
			],
			[TEST_MODE, "Sending: on"],
		);
		deps.clock.advance(900_001);
		await says(["The clock is not running"], ["last ran"]);
	});

	// Review Focus 1.
	test("a computer's clock set back is a warning, not a fresh run", async () => {
		await recordClock(deps, { ok: true });
		await recordWorker(deps, "on");
		const at = deps.clock.now();
		deps.clock.set(new Date(at.getTime() - HOUR));
		try {
			await says(
				["Sending: not known"],
				["Last ran less than a minute ago", "Sending: on", TEST_MODE],
			);
			for (const url of ["/functions", "/follow-ups"])
				expect((await get(url)).body).toMatch(
					/Warning: the clock(&#39;|&#x27;|&apos;|')s time and this computer(&#39;|&#x27;|&apos;|')s time do not agree/,
				);
		} finally {
			deps.clock.set(at);
		}
	});

	// Review Focus 5. Catches: a page of follow-ups that does not open because of its strip.
	test("rows that cannot be read: the pages open, claim nothing, and the button stays", async () => {
		await recordWorker(deps, "off");
		await deps.db.execute(sql`alter table process_heartbeats rename to gone`);
		try {
			await says(
				["Could not read when the clock last ran", "Sending: not known"],
				[TEST_MODE, "The clock is not running"],
			);
		} finally {
			await deps.db.execute(sql`alter table gone rename to process_heartbeats`);
		}
		expect((await get("/follow-ups")).body).toContain("Run the follow-ups now");
	});

	// Colour always with words: the warning is the copper note, a good run the neutral one.
	test("the warning has its own tone, and always its words", async () => {
		const tone = async (text: string) =>
			new RegExp(
				`<p class="note note-(\\w+)">(?:(?!</p>)[\\s\\S])*${text}`,
			).exec((await get("/follow-ups")).body)?.[1];
		await recordClock(deps, { ok: true });
		expect(await tone("Last ran")).toBe("neutral");
		expect(await tone("Sending: ")).toBe("neutral");
		deps.clock.advance(660_000);
		await recordClock(deps, { ok: false, kind: "database" });
		expect(await tone("Warning: last ran")).toBe("copper");
	});

	/** No sender has ever been here, and the off worker said so just now. */
	async function offWorker() {
		await deps.db.delete(processHeartbeats);
		await deps.db.delete(carrierDeliveries);
		await recordClock(deps, { ok: true });
		await recordWorker(deps, "off");
		await says([TEST_MODE], ["Sending:"]);
	}

	// Fix round 1, F1, on the page. Catches: "off" over a silent "on".
	test("a sender silent for eleven minutes beside an off worker: not known, not test mode", async () => {
		await offWorker();
		await recordWorker(deps, "on", { ok: true });
		for (const ms of [660_000, 24 * HOUR]) {
			deps.clock.advance(ms);
			await recordWorker(deps, "off", { ok: true });
			await says(["Sending: not known"], [TEST_MODE, "Sending: on"]);
		}
	});

	// F4, the note's other half: false for a database somewhere else, whatever is sent.
	test("the pages do not say where the rows are kept", async () => {
		await offWorker();
		for (const state of ["off", "on"] as const) {
			await recordWorker(deps, state);
			for (const url of ["/functions", "/follow-ups"])
				expect((await get(url)).body, url).not.toMatch(/on this machine/i);
		}
	});

	// F4 and F2, on the rows themselves: the outbox row of function 3, made above. Catches: a row
	// labelled "not sent" that a worker may have sent, and the label replaced by the bare word
	// "sent" for one that was only written to the outbox (held back by DELIVERY_SINCE, say).
	test("beside a sending worker a row of the outbox is called neither sent nor not sent", async () => {
		const [box] = await deps.db.select().from(followUpOutbox);
		await offWorker();
		expect(await row(3)).toContain(LABEL);
		await recordWorker(deps, "on");
		await says(["Sending: on", LABEL], ["NOT SENT"]);
		const three = await row(3);
		expect(three).toContain(`/follow-ups/outbox/${box?.id}`);
		expect(three).not.toMatch(/\bsent\b/i);
		const { body } = await get("/follow-ups");
		expect(body).toContain(`/follow-ups/outbox/${box?.id}`);
		const rows = (body.match(/<tr role="row">.*?<\/tr>/gs) ?? []).filter((r) =>
			/review after completion/i.test(r),
		);
		// The outbox's row and the queue's, at the least.
		expect(rows.length).toBeGreaterThan(1);
		for (const one of rows) expect(one).not.toMatch(/\bsent\b/i);
		expect(body).toContain("Run the follow-ups now");
	});

	/*
	 * Fix round 1, F3 (FL-104). "Test mode: nothing is sent" rests on one process's word about its
	 * own settings. Every real send, the worker's and `pnpm carrier`'s, is a carrier_deliveries row
	 * with an attempt, written before the provider is asked: while there is one of the last ten
	 * minutes (the heartbeat's window) the sentence is not said.
	 */
	const attempt = (
		over: Partial<typeof carrierDeliveries.$inferInsert> = {},
	) => {
		const at = deps.clock.now();
		const id = deps.ids.uuid();
		return deps.db.insert(carrierDeliveries).values({
			id,
			source: "text_reply",
			sourceId: id,
			idempotencyKey: `reply:${id}`,
			recipientKind: "customer",
			channel: "sms",
			toAddress: "+14165550147",
			state: "sent",
			attempts: 1,
			createdAt: at,
			updatedAt: at,
			...over,
		});
	};
	const ago = (ms: number) => new Date(deps.clock.now().getTime() - ms);
	const notKnown = (label = LABEL) =>
		says(
			["Sending: not known", "Last ran less than a minute ago"],
			[TEST_MODE, "Sending: on"],
			label,
		);

	// Catches: the worker's sources alone (the carrier's replies are the finding), or the settled
	// states alone (a message may be at the provider right now, or have gone and be unknown).
	test.each<[string, () => Partial<typeof carrierDeliveries.$inferInsert>]>([
		["a text reply", () => ({})],
		["a follow-up", () => ({ source: "follow_up" })],
		["a message to a customer", () => ({ source: "outbound_message" })],
		[
			"an alert to the owner",
			() => ({ source: "owner_alert", recipientKind: "owner" }),
		],
		[
			"one being handed over",
			() => ({
				state: "sending",
				leaseOwner: "another process",
				leasedUntil: new Date(deps.clock.now().getTime() + 120_000),
			}),
		],
		["one with no clear answer", () => ({ state: "unknown" })],
		["one delivered", () => ({ state: "delivered" })],
		["one the provider refused", () => ({ state: "failed" })],
		[
			"one to be tried again",
			() => ({ state: "retry", notBefore: deps.clock.now() }),
		],
	])("an off worker and %s just now: not known", async (_name, over) => {
		await offWorker();
		await attempt(over());
		await notKnown();
	});

	// Catches: another window, its edge, a row's first attempt taken for its last, and a time that
	// is ahead (two computers) taken for an old one.
	test.each<[string, number, number, boolean]>([
		["ten minutes ago", 600_000, 600_000, false],
		["ten minutes and a millisecond ago", 600_001, 600_001, true],
		["a day ago, tried again a minute ago", 24 * HOUR, 60_000, false],
		["with a time an hour ahead", -HOUR, -HOUR, false],
	])("an attempt %s", async (_name, created, updated, testMode) => {
		await offWorker();
		await attempt({ createdAt: ago(created), updatedAt: ago(updated) });
		if (testMode) await says([TEST_MODE], ["Sending:"]);
		else await notKnown();
	});

	// Catches: every row taken for an attempt (a worker that refuses a message would unsay test mode
	// for nothing), and only the newest row looked at.
	test("a refused message was never attempted; an attempt behind it still counts", async () => {
		await offWorker();
		await attempt({ state: "blocked", attempts: 0, errorCode: "opted_out" });
		await says([TEST_MODE], ["Sending:"]);
		await attempt({ createdAt: ago(300_000), updatedAt: ago(300_000) });
		await notKnown();
	});

	// Catches: the evidence read in place of the worker's own word.
	test("attempts do not make it on, and no attempt does not make it off", async () => {
		await offWorker();
		await deps.db.delete(processHeartbeats);
		await recordClock(deps, { ok: true });
		await notKnown();
		await attempt();
		await notKnown();
		await recordWorker(deps, "on");
		await says(["Sending: on"], [TEST_MODE]);
	});

	// The finding itself: the carrier with its replies on beside a worker that is off. Catches: a
	// row looked for only once the send is settled.
	test("the carrier answers a text while the worker is off: not known, during and after", async () => {
		await offWorker();
		const sender = new FakeSender();
		sender.before = notKnown;
		const id = await sendReply(deps, ON, sender, {
			key: "SM-f02:0",
			channel: "sms",
			to: "+14165550148",
			body: "We are open at nine.",
			confirms_stop: false,
		});
		expect(id).toBeDefined();
		expect(sender.sent).toHaveLength(1);
		await notKnown();
		deps.clock.advance(600_001);
		await recordClock(deps, { ok: true });
		await recordWorker(deps, "off", { ok: true });
		await says([TEST_MODE], ["Sending:"]);
	});

	// Fails closed. Catches: an unreadable ledger read as an empty one, a page that does not open,
	// and the clock's own words lost with it.
	test("deliveries that cannot be read: not known, and the rest of the page stands", async () => {
		await offWorker();
		await deps.db.execute(sql`alter table carrier_deliveries rename to gone`);
		try {
			// FL-119: what became of a row is not known either; "Prepared" would say it was never tried.
			await notKnown("Not known whether it went out");
		} finally {
			await deps.db.execute(sql`alter table gone rename to carrier_deliveries`);
		}
		await says([TEST_MODE], ["Sending:"]);
	});

	/*
	 * FL-119. A row's own record decides its words; what the worker says of itself decides only the
	 * page's "Sending:" line. Catches: one label for every row; the state of sending taken for the
	 * row's; a record looked for by another key; the list read and the page of one message forgotten.
	 */
	const WORDS = [
		["sending", "Being sent"],
		["retry", "Waiting to be tried again"],
		["sent", "Sent"],
		["delivered", "Delivered"],
		["undelivered", "Not delivered"],
		["failed", "Could not be sent"],
		["unknown", "Not known whether it went out"],
		["blocked", "Held back"],
	] as const;
	const rowOf = async (id: string) =>
		((await get("/follow-ups")).body.match(/<tr role="row">.*?<\/tr>/gs) ?? [])
			.filter((one) => one.includes(`/follow-ups/outbox/${id}"`))
			.join("");
	test.each(
		WORDS.flatMap(([state, words]) =>
			(state === "delivered"
				? (["off", "on", "not_known"] as const)
				: (["off"] as const)
			).map((sending) => [state, words, sending] as const),
		),
	)(
		"a %s row reads %s beside sending %s; its neighbour with no record reads Prepared",
		async (state, label, sending) => {
			const [box] = await deps.db
				.select()
				.from(followUpOutbox)
				.where(eq(followUpOutbox.triggerId, "review_after_completion"));
			const [queued] = await deps.db.select().from(followUpQueue);
			if (box === undefined || queued === undefined) throw new Error("no row");
			const neighbour = deps.ids.uuid();
			const queue_id = deps.ids.uuid();
			await deps.db.insert(followUpQueue).values({
				...queued,
				id: queue_id,
				idempotencyKey: `copy ${queue_id}`,
			});
			await deps.db.insert(followUpOutbox).values({
				...box,
				id: neighbour,
				queueId: queue_id,
				idempotencyKey: `copy ${queue_id}`,
				deliveredAt: new Date(box.deliveredAt.getTime() - HOUR),
			});
			try {
				await offWorker();
				if (sending === "not_known") await deps.db.delete(processHeartbeats);
				if (sending === "on") await recordWorker(deps, "on");
				// Yesterday: today's "test mode" stands, and says nothing of this row.
				await attempt({
					source: "follow_up",
					sourceId: box.id,
					idempotencyKey: `follow_up:${box.id}`,
					state,
					createdAt: ago(24 * HOUR),
					updatedAt: ago(24 * HOUR),
					...(state === "retry" ? { notBefore: ago(HOUR) } : {}),
					...(state === "sending"
						? { leaseOwner: "gone", leasedUntil: ago(23 * HOUR) }
						: {}),
				});
				// Another kind of message with this one's id says nothing of it.
				await attempt({
					sourceId: neighbour,
					idempotencyKey: `outbound:${neighbour}`,
					state: "delivered",
					createdAt: ago(24 * HOUR),
					updatedAt: ago(24 * HOUR),
				});
				const own = await rowOf(box.id);
				expect(own).toContain(`>${label}<`);
				expect(own).not.toContain(`>${LABEL}<`);
				const other = await rowOf(neighbour);
				expect(other).toContain(`>${LABEL}<`);
				expect(other).not.toContain(`>${label}<`);
				for (const [id, is, not] of [
					[box.id, label, LABEL],
					[neighbour, LABEL, label],
				] as const) {
					const main = /<main[\s\S]*<\/main>/.exec(
						(await get(`/follow-ups/outbox/${id}`)).body,
					)?.[0];
					expect(main).toContain(`>${is}<`);
					expect(main).not.toContain(`>${not}<`);
				}
				// What function 3 made: the link and, after it, what became of it.
				const made = new RegExp(
					`href="/follow-ups/outbox/${box.id}">Message</a>(.*?)</td>`,
					"s",
				).exec(await row(3))?.[1];
				expect(made).toContain(`>${label}<`);
				expect(made).not.toContain(`>${LABEL}<`);
				// "Prepared" stays in the decision and in the queue only where no record says more.
				const cells = (page: string, name: string) =>
					(page.match(/<td [^>]*>.*?<\/td>/gs) ?? []).filter((one) =>
						one.includes(`data-label="${name}"`),
					);
				const decision = cells(await row(3), "Last decision").join("");
				expect(decision).toContain(label);
				expect(decision).not.toContain(LABEL);
				const { body } = await get("/follow-ups");
				const at = body.indexOf("Waiting to go</h2>");
				expect(at).toBeGreaterThan(0);
				const states = cells(
					body.slice(at, body.indexOf("</table>", at)),
					"State",
				).map((one) => one.replace(/<[^>]*>/g, ""));
				expect(states.sort()).toEqual([label, LABEL].sort());
				const line = {
					off: TEST_MODE,
					on: "Sending: on",
					not_known: "Sending: not known",
				}[sending];
				for (const url of ["/functions", "/follow-ups"])
					expect(sendingLines((await get(url)).body), url).toEqual([line]);
			} finally {
				await deps.db.delete(carrierDeliveries);
				await deps.db
					.delete(followUpOutbox)
					.where(eq(followUpOutbox.id, neighbour));
				await deps.db
					.delete(followUpQueue)
					.where(eq(followUpQueue.id, queue_id));
			}
		},
	);
});
