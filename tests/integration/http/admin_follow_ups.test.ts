import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
	contacts,
	followUpOutbox,
	followUpSwitches,
	jobs,
	messageTemplates,
	offerPolicies,
} from "../../../src/db/schema.js";
import { STARTER_TEMPLATES } from "../../../src/domain/automations/run/templates.js";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import { recordClock, recordWorker } from "../../../src/services/heartbeats.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { buildFixtureLogin, GOOD_AUTH } from "./support.js";

/*
 * The owner's follow-up pages: behind the login, same-origin POSTs only, every delivery
 * labelled, and no function shown as working without a row or a call behind it.
 */

const LABEL = "SIMULATED, NOT SENT";
const HOUR = 3_600_000;
let deps: TestDeps;
let app: FastifyInstance;

beforeAll(async () => {
	deps = await createTestDeps({
		business: { name: "Example Build Co" },
		locale: { timezone: "America/Toronto", currency: "CAD" },
	});
	app = buildAdminApp({ services: deps, login: await buildFixtureLogin() });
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
	headers: Record<string, string> = { "sec-fetch-site": "same-origin" },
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
	test("thirty rows, every switch off, none working, the label on both pages", async () => {
		const { body, statusCode } = await get("/functions");
		expect(statusCode).toBe(200);
		expect(body.match(/\/functions\/\d+\/switch/g)).toHaveLength(30);
		expect(body.match(/value="on"/g)).toHaveLength(30);
		expect(body).not.toContain("outbox row");
		expect(body.match(/waiting for: /g)).toHaveLength(30);
		expect(body).toContain(LABEL);
		expect(body).not.toContain("read-only");
		const follow = await get("/follow-ups");
		expect(follow.statusCode).toBe(200);
		expect(follow.body).toContain(LABEL);
		expect((await get("/calls")).body).toContain("read-only");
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
				{ "sec-fetch-site": "cross-site" },
			);
			expect(other.statusCode).toBe(403);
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
		expect(three).not.toContain("waiting for:");
		const nine = await row(9);
		expect(nine).toContain("waiting for:");
		expect(nine).not.toContain("/follow-ups/outbox/");

		const message = await get(`/follow-ups/outbox/${sent?.id}`);
		expect(message.statusCode).toBe(200);
		expect(message.body).toContain(LABEL);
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
	const says = async (texts: string[], not: string[] = []) => {
		for (const url of ["/functions", "/follow-ups"]) {
			const { statusCode, body } = await get(url);
			expect(statusCode, url).toBe(200);
			for (const text of texts) expect(body, url).toContain(text);
			for (const text of not) expect(body, url).not.toContain(text);
			// C7: absolute sentences that are false while a worker sends.
			expect(body, url).not.toMatch(
				/<script|nothing (leaves|can leave)|No provider is connected/i,
			);
		}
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
		await says(["Sending: on", LABEL], [TEST_MODE]);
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
		expect((await get("/follow-ups")).body).toContain("Run the engine now");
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
});
