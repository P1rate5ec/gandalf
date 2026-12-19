import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	calls,
	contacts,
	estimates,
	invoices,
	jobs,
	leads,
	outboundMessages,
	payments,
	webInquiries,
} from "../../../src/db/schema.js";
import { periodBuckets } from "../../../src/domain/reports/index.js";
import { recordAudit } from "../../../src/services/audit.js";
import { ownerReport } from "../../../src/services/reports/report.js";
import {
	createTestDeps,
	SCHEDULING_CONFIG,
	START,
	type TestDeps,
} from "../services/support.js";

/*
 * START is Monday 2030-01-07 10:00 in Toronto (15:00 UTC): the current week began at 05:00 UTC
 * that day, the one before on Monday 2029-12-31.
 */

let deps: TestDeps;
const min = (m: number) => new Date(START.getTime() + m * 60_000);
const LAST_WEEK = new Date("2030-01-03T17:00:00.000Z");
let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;

beforeEach(async () => {
	deps = await createTestDeps({ ...SCHEDULING_CONFIG });
	deps.clock.set(START);
});
afterEach(async () => {
	await deps.close();
});

async function contact(email: string): Promise<string> {
	const id = uuid();
	await deps.db.insert(contacts).values({ id, fullName: "Pat", email });
	return id;
}

async function call(
	at: Date,
	end: (typeof calls.$inferInsert)["endReason"],
	extra: Partial<typeof calls.$inferInsert> = {},
): Promise<string> {
	const id = uuid();
	await deps.db.insert(calls).values({
		id,
		direction: "inbound",
		provider: "twilio",
		providerCallId: id,
		startedAt: at,
		endedAt: end === null ? null : at,
		endReason: end,
		...extra,
	});
	return id;
}

async function sent(contact_id: string, at: Date) {
	const id = uuid();
	await deps.db.insert(outboundMessages).values({
		id,
		contactId: contact_id,
		channel: "email",
		toAddress: "pat@example.test",
		template: "reply",
		body: "Hi",
		status: "sent",
		idempotencyKey: id,
		sentAt: at,
	});
}

async function seed() {
	// Calls: this week two answered, one to voicemail, one still under way; last week one failed and
	// one simulated; a demo call and a website form's row are not counted.
	await call(min(-60), "caller_hangup");
	await call(min(-50), "transferred");
	await call(min(-40), "voicemail");
	await call(min(-5), null);
	await call(LAST_WEEK, "provider_failure");
	await call(LAST_WEEK, "assistant_hangup", { isSimulated: true });
	await call(min(-30), "caller_hangup", { isSeeded: true });
	const formCall = await call(min(-120), "assistant_hangup", {
		provider: "web_form",
	});
	// Leads this week: one by phone, one from the website (estimate sent, answered in 30 min), one
	// from Gmail (a job, answered in 90 min), one entered by hand (no answer yet).
	const phoneCall = await call(min(-100), "caller_hangup");
	const a = await contact("a@example.test");
	const b = await contact("b@example.test");
	const c = await contact("c@example.test");
	const d = await contact("d@example.test");
	const phone = uuid();
	const web = uuid();
	const mail = uuid();
	const hand = uuid();
	await deps.db.insert(leads).values([
		{
			id: phone,
			kind: "construction",
			contactId: a,
			callId: phoneCall,
			createdAt: min(-100),
		},
		{
			id: web,
			kind: "construction",
			contactId: b,
			callId: formCall,
			createdAt: min(-120),
		},
		{ id: mail, kind: "general", contactId: c, createdAt: min(-200) },
		{ id: hand, kind: "general", contactId: d, createdAt: min(-180) },
		{ id: uuid(), kind: "general", isSeeded: true, createdAt: min(-10) },
	]);
	await deps.db.insert(webInquiries).values({
		kind: "estimate",
		callId: formCall,
		leadId: web,
		contactId: b,
		receivedAt: min(-120),
	});
	await recordAudit(deps.db, {
		actor_type: "system",
		action: "connection_lead_imported",
		entity_type: "lead",
		entity_id: mail,
		at: min(-200),
	});
	await sent(b, min(-90));
	await sent(c, min(-110));
	// A message before the lead does not count as an answer.
	await sent(d, min(-400));
	const totals = {
		currency: "CAD",
		subtotalMinor: 10_000,
		taxStatus: "unknown",
		totalMinor: 10_000,
	};
	await deps.db.insert(estimates).values({
		id: uuid(),
		contactId: b,
		leadId: web,
		state: "accepted",
		title: "Deck",
		...totals,
		approvedAt: min(-80),
		approvedBy: "owner",
		sentAt: min(-70),
		closedAt: min(-20),
	});
	await deps.db.insert(jobs).values({ id: uuid(), contactId: c, leadId: mail });
	// Money: one invoice issued this week, part paid, already overdue; one void; one in USD.
	const inv = uuid();
	await deps.db.insert(invoices).values([
		{
			id: inv,
			contactId: a,
			kind: "final",
			state: "part_paid",
			title: "Porch",
			...totals,
			paidMinor: 4_000,
			dueOn: "2030-01-06",
			dueAt: min(-120),
			issuedAt: min(-300),
		},
		{
			id: uuid(),
			contactId: a,
			kind: "other",
			state: "void",
			title: "Mistake",
			...totals,
			dueOn: "2030-01-20",
			dueAt: min(20_000),
			issuedAt: min(-290),
		},
		{
			id: uuid(),
			contactId: d,
			kind: "deposit",
			state: "issued",
			title: "Shed",
			currency: "USD",
			subtotalMinor: 2_500,
			taxStatus: "unknown",
			totalMinor: 2_500,
			dueOn: "2030-01-20",
			dueAt: min(20_000),
			issuedAt: LAST_WEEK,
		},
	]);
	const pay = uuid();
	const wrong = uuid();
	await deps.db.insert(payments).values([
		{
			id: pay,
			invoiceId: inv,
			amountMinor: 4_000,
			currency: "CAD",
			method: "cash",
			receivedAt: min(-30),
			recordedBy: "owner",
		},
		{
			id: wrong,
			invoiceId: inv,
			amountMinor: 500,
			currency: "CAD",
			method: "cash",
			receivedAt: min(-29),
			recordedBy: "owner",
		},
		{
			id: uuid(),
			invoiceId: inv,
			amountMinor: 500,
			currency: "CAD",
			method: "cash",
			receivedAt: min(-28),
			reversesId: wrong,
			recordedBy: "owner",
		},
	]);
}

describe("owner reports", () => {
	test("weeks begin on Monday in the business zone, oldest first, the current one partial", () => {
		const weeks = periodBuckets("week", 2, START, "America/Toronto");
		expect(
			weeks?.map((w) => [w.key, w.starts_at.toISOString(), w.partial]),
		).toEqual([
			["2029-12-31", "2029-12-31T05:00:00.000Z", false],
			["2030-01-07", "2030-01-07T05:00:00.000Z", true],
		]);
		const months = periodBuckets("month", 2, START, "America/Toronto");
		expect(months?.map((m) => m.key)).toEqual(["2029-12-01", "2030-01-01"]);
		expect(periodBuckets("week", 2, START, "Not/AZone")).toBeUndefined();
		expect(periodBuckets("week", 0, START, "UTC")).toBeUndefined();
	});

	test("a week across the spring clock change is 167 hours, from local midnight to local midnight", () => {
		const weeks = periodBuckets(
			"week",
			2,
			new Date("2030-03-12T15:00:00Z"),
			"America/Toronto",
		);
		expect(
			weeks?.map((w) => [
				w.key,
				w.starts_at.toISOString(),
				w.ends_at.toISOString(),
			]),
		).toEqual([
			["2030-03-04", "2030-03-04T05:00:00.000Z", "2030-03-11T04:00:00.000Z"],
			["2030-03-11", "2030-03-11T04:00:00.000Z", "2030-03-18T04:00:00.000Z"],
		]);
	});

	test("counts calls, leads by source, conversion, estimates, money and response time", async () => {
		await seed();
		const got = await ownerReport(deps, "week", 2);
		if (!got.ok) throw new Error("no report");
		const [last, now] = got.report.rows;
		expect(last?.calls).toEqual({ answered: 1, missed: 1, simulated: 1 });
		expect(now?.calls).toEqual({ answered: 3, missed: 1, simulated: 0 });
		expect(now?.leads).toEqual({
			total: 4,
			phone: 1,
			website: 1,
			email: 1,
			other: 1,
			sources: [],
			estimate_sent: 1,
			became_job: 1,
			to_estimate_pct: 25,
			to_job_pct: 25,
		});
		expect(now?.estimates).toEqual({ sent: 1, accepted: 1 });
		expect(now?.money.invoiced).toEqual([{ currency: "CAD", minor: 10_000 }]);
		expect(now?.money.paid).toEqual([{ currency: "CAD", minor: 4_000 }]);
		expect(last?.money.invoiced).toEqual([{ currency: "USD", minor: 2_500 }]);
		expect(now?.response).toEqual({
			median_minutes: 30,
			answered: 2,
			waiting: 1,
		});
		expect(got.report.overdue).toEqual({
			count: 1,
			sums: [{ currency: "CAD", minor: 6_000 }],
		});
		expect(got.report.timezone).toBe("America/Toronto");
	});

	test("an empty database is all zeros and nulls, never a guess", async () => {
		const got = await ownerReport(deps, "month");
		if (!got.ok) throw new Error("no report");
		expect(got.report.rows).toHaveLength(6);
		const last = got.report.rows.at(-1);
		expect(last?.leads.to_estimate_pct).toBeNull();
		expect(last?.response.median_minutes).toBeNull();
		expect(last?.money.invoiced).toEqual([]);
		expect(await ownerReport(deps, "week", 27)).toEqual({
			ok: false,
			problem: "bad_count",
		});
	});
});
