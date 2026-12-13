import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { stylePort } from "../../../src/cli/style_port.js";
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
	outboundMessages,
	pendingActions,
	productRequests,
	products,
	tasks,
	toolInvocations,
} from "../../../src/db/schema.js";
import { buildAdminApp } from "../../../src/http/admin/app.js";
import {
	type AdminLogin,
	hashNewLogin,
} from "../../../src/http/admin/login_store.js";
import {
	OFFICE_FORM_PAGES,
	OFFICE_LIST_PAGES,
} from "../../../src/http/admin/pages_office.js";
import { recordAudit } from "../../../src/services/audit.js";
import { createTestDeps, type TestDeps } from "../services/support.js";

// In-memory test data only: a fixture login record held in the test process. It is not a
// login for any running instance and is never written to disk or served on a socket.
export const FIXTURE_USER = "fixture.inspector";
export const FIXTURE_PASSWORD = "fixture-correct-horse-battery";
const FIXTURE_COST = { N: 1024, r: 8, p: 1, key_len: 32 } as const;
let fixtureLogin: Promise<AdminLogin> | undefined;
/** One cheap-cost record shared by every admin test (the production cost is covered in the login-store tests). */
export function buildFixtureLogin(): Promise<AdminLogin> {
	fixtureLogin ??= hashNewLogin(FIXTURE_USER, FIXTURE_PASSWORD, FIXTURE_COST);
	return fixtureLogin;
}
export const XSS_SCRIPT = "<script>alert(1)</script>";
export const XSS_IMG = `"><img src=x onerror=1>`;

export function basic(user: string, password: string): string {
	return `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
}
export const GOOD_AUTH = basic(FIXTURE_USER, FIXTURE_PASSWORD);

/** What a browser sends with a form of these pages: every write needs it (FL-74). */
export const OWN_ORIGIN = {
	host: "127.0.0.1:4301",
	origin: "http://127.0.0.1:4301",
	"sec-fetch-site": "same-origin",
} as const;

export interface AdminFixture {
	deps: TestDeps;
	app: FastifyInstance;
	callId: string;
	contactId: string;
	simulatedCallId: string;
	close(): Promise<void>;
}

/** Real PGlite database, a few rows in every table (some hostile), and a built admin app. */
export async function createAdminFixture(
	rawConfig: unknown = {},
	/** Done to the app before it is ready (a hook a test adds). */
	prepare?: (app: FastifyInstance) => unknown,
): Promise<AdminFixture> {
	const deps = await createTestDeps(rawConfig);
	const { db } = deps;
	const [contact] = await db
		.insert(contacts)
		.values({
			fullName: `Pat ${XSS_SCRIPT}`,
			phoneE164: "+15550100123",
			email: "pat@example.test",
		})
		.returning();
	const [seededContact] = await db
		.insert(contacts)
		.values({ fullName: "Demo Caller One", isSeeded: true })
		.returning();
	const [call] = await db
		.insert(calls)
		.values({
			direction: "inbound",
			provider: "test",
			providerCallId: "c-1",
			fromE164: "+15550100123",
			toE164: "+15550100999",
			contactId: contact?.id ?? null,
			startedAt: new Date("2030-01-07T15:00:00.000Z"),
			endedAt: new Date("2030-01-07T15:03:00.000Z"),
			endReason: "caller_hangup",
			aiDisclosedAt: new Date("2030-01-07T15:00:02.000Z"),
			urgent: true,
		})
		.returning();
	const [simulated] = await db
		.insert(calls)
		.values({
			direction: "inbound",
			provider: "sim",
			providerCallId: "s-1",
			fromE164: "+15550100777",
			startedAt: new Date("2030-01-06T15:00:00.000Z"),
			isSimulated: true,
		})
		.returning();
	if (!call || !simulated || !contact || !seededContact)
		throw new Error("fixture insert failed");
	await db.insert(callTurns).values([
		{
			callId: call.id,
			seq: 1,
			role: "caller",
			kind: "speech",
			text: `Hello ${XSS_SCRIPT} and ${XSS_IMG}`,
			sttConfidence: 0.91,
			metrics: { total_ms: 120 },
		},
		{
			callId: call.id,
			seq: 2,
			role: "assistant",
			kind: "speech",
			text: "How can I help?",
			wasInterrupted: true,
		},
	]);
	await db.insert(consentRecords).values({
		callId: call.id,
		kind: "ai_disclosure",
		status: "disclosed",
		wordingVersion: "v1",
	});
	await db.insert(toolInvocations).values({
		callId: call.id,
		toolCallId: "t1",
		toolName: "search_products",
		args: {},
		result: {},
		status: "ok",
	});
	await recordAudit(db, {
		actor_type: "system",
		action: "call_started",
		call_id: call.id,
		at: new Date("2030-01-07T15:00:00.000Z"),
	});
	await db
		.insert(jobSites)
		.values({ contactId: contact.id, addressText: "1 Test Street" });
	await db.insert(negotiationPolicies).values({ version: 3, rules: {} });
	await db.insert(pendingActions).values({
		callId: call.id,
		toolName: "book",
		payload: {},
		payloadHash: "h",
		readBack: "rb",
		issuedAfterCallerSeq: 1,
		expiresAt: new Date("2030-01-07T16:00:00.000Z"),
	});
	await db.insert(outboundMessages).values({
		callId: call.id,
		channel: "sms",
		toAddress: "+15550100123",
		template: "t",
		body: "b",
		idempotencyKey: "k1",
	});
	const [lead] = await db
		.insert(leads)
		.values({
			contactId: contact.id,
			callId: call.id,
			kind: "construction",
			jobType: `Deck ${XSS_SCRIPT}`,
			details: XSS_IMG,
		})
		.returning();
	await db.insert(leads).values({ kind: "general", isSeeded: true });
	await db.insert(appointments).values({
		contactId: contact.id,
		leadId: lead?.id ?? null,
		resourceId: "estimator",
		startsAt: new Date("2030-01-08T15:00:00.000Z"),
		endsAt: new Date("2030-01-08T16:00:00.000Z"),
		purpose: XSS_SCRIPT,
	});
	await db.insert(tasks).values([
		{ kind: "urgent", title: `Gas smell ${XSS_SCRIPT}`, callId: call.id },
		{ kind: "callback", title: `Call back ${XSS_IMG}`, isSeeded: true },
	]);
	const [product] = await db
		.insert(products)
		.values({
			sku: "SKU-1",
			name: `Widget ${XSS_SCRIPT}`,
			listPriceCents: 12345,
			currency: "CAD",
			quantityOnHand: 4,
		})
		.returning();
	await db
		.insert(products)
		.values({ sku: "SKU-2", name: "Mystery", isSeeded: true });
	if (!product) throw new Error("fixture insert failed");
	await db.insert(productRequests).values({
		contactId: contact.id,
		callId: call.id,
		productId: product.id,
		quantity: 2,
		kind: "quote",
		policyVersion: 3,
	});
	await db.insert(negotiationEvents).values({
		callId: call.id,
		productId: product.id,
		policyVersion: 3,
		quantity: 2,
		offeredUnitPriceCents: 10000,
		decision: "counter",
		result: {},
	});
	// The style port as `pnpm admin` passes it (review F-4, D-161), so every real write is counted.
	const app = buildAdminApp({
		services: deps,
		style: stylePort(deps),
		login: await buildFixtureLogin(),
	});
	prepare?.(app);
	await app.ready();
	return {
		deps,
		app,
		callId: call.id,
		contactId: contact.id,
		simulatedCallId: simulated.id,
		close: async () => {
			await app.close();
			await deps.close();
		},
	};
}

export const ALL_TABLES = [
	"contacts",
	"job_sites",
	"calls",
	"call_turns",
	"leads",
	"appointments",
	"tasks",
	"products",
	"product_requests",
	"negotiation_policies",
	"negotiation_events",
	"pending_actions",
	"tool_invocations",
	"consent_records",
	"outbound_messages",
	"audit_events",
] as const;

/** Row count and md5 of the whole table content, for every table. */
export async function checksumAllTables(
	deps: TestDeps,
): Promise<Record<string, string>> {
	const out: Record<string, string> = {};
	for (const table of ALL_TABLES) {
		const result = await deps.db.execute(
			sql.raw(
				`select count(*)::text as n, coalesce(md5(string_agg(t::text, '|' order by t::text)), '') as h from ${table} t`,
			),
		);
		const row = result.rows[0] as { n: string; h: string };
		out[table] = `${row.n}:${row.h}`;
	}
	return out;
}

/** The same of every table there is, so that a table added later cannot be forgotten. */
export async function checksumDatabase(
	deps: TestDeps,
): Promise<Record<string, string>> {
	const tables = await deps.db.execute(
		sql`select tablename from pg_tables where schemaname = 'public' order by tablename`,
	);
	const out: Record<string, string> = {};
	for (const { tablename } of tables.rows as { tablename: string }[]) {
		const result = await deps.db.execute(
			sql.raw(
				`select count(*)::text as n, coalesce(md5(string_agg(t::text, '|' order by t::text)), '') as h from "${tablename}" t`,
			),
		);
		const row = result.rows[0] as { n: string; h: string };
		out[tablename] = `${row.n}:${row.h}`;
	}
	return out;
}

export function listRoutes(fx: AdminFixture): string[] {
	return [
		"/",
		"/approvals",
		"/calls",
		`/calls/${fx.callId}`,
		"/contacts",
		`/contacts/${fx.contactId}`,
		"/leads",
		"/appointments",
		"/tasks",
		"/products",
		"/offers",
		"/desk",
		"/resale",
		"/resale/stock",
		"/resale/inquiries",
		"/resale/buying",
		"/resale/sales",
		"/assistant",
		"/unanswered",
		"/routines",
		"/live",
		"/more",
		"/settings",
		"/settings/style",
		"/connections",
		...OFFICE_LIST_PAGES.map((page) => page.path),
		...OFFICE_FORM_PAGES.map((page) => page.path),
		"/healthz",
		"/readyz",
	];
}
