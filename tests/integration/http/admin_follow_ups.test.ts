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
import { words } from "../../../src/http/admin/components.js";
import { createFormatter } from "../../../src/http/admin/format.js";
import { toneOf } from "../../../src/http/admin/tone.js";
import { functionsPage } from "../../../src/http/admin/view_functions.js";
import type { BoardRow } from "../../../src/services/follow_ups/board.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { claimsAboutSending, listPages } from "./page_claims.js";
import { buildFixtureLogin, GOOD_AUTH } from "./support.js";
import { watchWords } from "./words_watch.js";

const watch = watchWords(30);

/*
 * The owner's follow-up pages: behind the login, same-origin POSTs only, every delivery
 * labelled, and no function shown as working without a row or a call behind it.
 */

/* C3: a worker that is on can send such a row, so no page says it was not sent. */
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
		expect(body.match(/Waiting for: /g)).toHaveLength(30);
		expect(body).toContain(LABEL);
		expect(body).not.toContain("read-only");
		const follow = await get("/follow-ups");
		expect(follow.statusCode).toBe(200);
		expect(follow.body).toContain(LABEL);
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
		const page = functionsPage(
			[row],
			createFormatter(deps.config, deps.clock),
		).value;
		expect(page).toContain("made together with number 3");
		expect(page).not.toMatch(/sent together/);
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
