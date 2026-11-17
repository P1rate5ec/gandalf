import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
	appointments,
	calls,
	callTurns,
	consentRecords,
	contacts,
	jobSites,
	leads,
	negotiationEvents,
	negotiationPolicies,
	productRequests,
	products,
	tasks,
	toolInvocations,
} from "../../../src/db/schema.js";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import { recordAudit } from "../../../src/services/audit.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import {
	activeContentProblems,
	structureProblems,
	tagNames,
} from "./page_checks.js";
import { buildFixtureLogin, GOOD_AUTH } from "./support.js";

/*
 * Hostile caller-controlled text in every free-text field the pages show. Each page must
 * render it inert: escaped, no new element, no attribute break-out, no javascript: link.
 */

const LONG_WORD = "W".repeat(600);
const RLO = "‮";
const HOSTILE = [
	"<script>alert(1)</script>",
	'"><svg onload=alert(2)>',
	"</style><script>alert(3)</script>",
	"javascript:alert(4)",
	"'><a href=javascript:alert(5)>x</a>",
	`${RLO}gnp.exe${"‬"}`,
	LONG_WORD,
].join(" ");

const ESCAPED = [
	"&lt;script&gt;alert(1)&lt;/script&gt;",
	"&quot;&gt;&lt;svg onload=alert(2)&gt;",
	"&lt;/style&gt;&lt;script&gt;alert(3)&lt;/script&gt;",
	"&#39;&gt;&lt;a href=javascript:alert(5)&gt;x&lt;/a&gt;",
];

let deps: TestDeps;
let app: FastifyInstance;
let callId = "";
let contactId = "";

beforeAll(async () => {
	deps = await createTestDeps({ locale: { timezone: "America/Toronto" } });
	const { db } = deps;
	const [contact] = await db
		.insert(contacts)
		.values({
			fullName: HOSTILE,
			phoneE164: `+1555${HOSTILE}`,
			email: `${HOSTILE}@example.test`,
			preferredContactMethod: "phone",
			notes: HOSTILE,
		})
		.returning();
	if (!contact) throw new Error("insert failed");
	contactId = contact.id;
	await db
		.insert(jobSites)
		.values({ contactId, addressText: HOSTILE, notes: HOSTILE });
	const [call] = await db
		.insert(calls)
		.values({
			direction: "inbound",
			provider: HOSTILE,
			providerCallId: HOSTILE,
			fromE164: HOSTILE,
			toE164: HOSTILE,
			contactId,
			startedAt: new Date("2030-01-07T15:00:00.000Z"),
			summary: HOSTILE,
			urgent: true,
		})
		.returning();
	if (!call) throw new Error("insert failed");
	callId = call.id;
	await db.insert(callTurns).values([
		{
			callId,
			seq: 1,
			role: "caller",
			kind: "speech",
			text: HOSTILE,
			metrics: { [HOSTILE]: 1 },
		},
		{ callId, seq: 2, role: "assistant", kind: "speech", text: HOSTILE },
		{ callId, seq: 3, role: "system", kind: "event", text: HOSTILE },
	]);
	await db.insert(consentRecords).values({
		callId,
		kind: "ai_disclosure",
		status: "disclosed",
		wordingVersion: HOSTILE,
	});
	await db.insert(toolInvocations).values({
		callId,
		toolCallId: HOSTILE,
		toolName: HOSTILE,
		args: {},
		result: {},
		status: "ok",
	});
	await recordAudit(db, {
		actor_type: "receptionist",
		action: HOSTILE,
		entity_type: HOSTILE,
		entity_id: HOSTILE,
		call_id: callId,
		at: new Date("2030-01-07T15:00:05.000Z"),
	});
	await db.insert(leads).values({
		contactId,
		callId,
		kind: "construction",
		jobType: HOSTILE,
		locationText: HOSTILE,
		timingText: HOSTILE,
		budgetText: HOSTILE,
		details: HOSTILE,
	});
	await db.insert(appointments).values({
		contactId,
		resourceId: HOSTILE,
		startsAt: new Date("2030-01-08T15:00:00.000Z"),
		endsAt: new Date("2030-01-08T16:00:00.000Z"),
		purpose: HOSTILE,
	});
	await db.insert(tasks).values([
		{ kind: "urgent", title: HOSTILE, body: HOSTILE, callId, contactId },
		{ kind: "callback", title: HOSTILE, body: HOSTILE, contactId },
	]);
	const [product] = await db
		.insert(products)
		.values({
			sku: HOSTILE,
			name: HOSTILE,
			listPriceCents: 100,
			currency: "CAD",
		})
		.returning();
	if (!product) throw new Error("insert failed");
	await db.insert(negotiationPolicies).values({ version: 1, rules: {} });
	await db.insert(productRequests).values({
		contactId,
		callId,
		productId: product.id,
		quantity: 1,
		kind: "quote",
		policyVersion: 1,
	});
	await db.insert(negotiationEvents).values({
		callId,
		productId: product.id,
		policyVersion: 1,
		quantity: 1,
		offeredUnitPriceCents: 90,
		decision: "counter",
		result: {},
	});
	app = buildAdminApp({ services: deps, login: await buildFixtureLogin() });
	await app.ready();
});
afterAll(async () => {
	await app.close();
	await deps.close();
});

function pages(): string[] {
	return [
		"/",
		"/calls",
		`/calls/${callId}`,
		"/contacts",
		`/contacts/${contactId}`,
		"/leads",
		"/appointments",
		"/tasks",
		"/products",
		"/offers",
	];
}

const get = (url: string) =>
	app.inject({ method: "GET", url, headers: { authorization: GOOD_AUTH } });

describe("hostile text renders inert on every page", () => {
	test("no active content, no new element, no attribute break-out", async () => {
		for (const url of pages()) {
			const res = await get(url);
			expect(res.statusCode, url).toBe(200);
			expect(activeContentProblems(res.body), url).toEqual([]);
			expect(structureProblems(res.body), url).toEqual([]);
		}
	});

	test("the payloads are present, escaped, wherever the field is shown", async () => {
		// Pages that show free text (the overview and the calls list show only times, masked numbers and labels).
		for (const url of pages().filter((u) => u !== "/" && u !== "/calls")) {
			const res = await get(url);
			for (const escaped of ESCAPED)
				expect(res.body, `${url}`).toContain(escaped);
		}
	});

	test("the same element set as a page with harmless text", async () => {
		// The payload adds no tag: every tag name on the page is one the page itself writes.
		for (const url of pages()) {
			const res = await get(url);
			const names = new Set(tagNames(res.body));
			for (const forbidden of ["script", "img", "svg-onload", "iframe"]) {
				expect(names.has(forbidden), `${url} ${forbidden}`).toBe(false);
			}
			// The only <svg> elements are the page's own icons, all hidden and inert.
			for (const m of res.body.matchAll(/<svg\b[^>]*>/g)) {
				expect(m[0], url).toMatch(/^<svg class="ico/);
			}
		}
	});

	test("the long word and the right-to-left override arrive as text", async () => {
		const res = await get(`/contacts/${contactId}`);
		expect(res.body).toContain(LONG_WORD);
		expect(res.body).toContain(RLO);
	});

	test("masking still applies to a hostile number on the lists", async () => {
		const list = await get("/contacts");
		expect(list.body).not.toContain(`+1555&lt;script`);
		const callsList = await get("/calls");
		expect(callsList.body).not.toContain("&lt;script&gt;alert(1)");
	});
});
