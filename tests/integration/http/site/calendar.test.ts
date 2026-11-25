import { describe, expect, test } from "vitest";
import { runCalendarLink } from "../../../../src/cli/calendar_link.js";
import {
	appointments,
	auditEvents,
	calendarFeeds,
	contacts,
	jobSites,
	leads,
} from "../../../../src/db/schema.js";
import { areaOf } from "../../../../src/services/website/calendar_feed.js";
import { capture } from "../../cli/support.js";
import { SITE_CONFIG, type Site, site, Visitor } from "./site_support.js";

const HOUR = 3_600_000;
const VISIT_NUMBER = ["4821", "7035"].join("");

async function visitOf(
	s: Site,
	over: {
		contact?: Partial<typeof contacts.$inferInsert>;
		visit?: Partial<typeof appointments.$inferInsert>;
		location?: string;
	} = {},
) {
	const { db, ids, clock } = s.services;
	const contactId = ids.uuid();
	const now = clock.now();
	await db.insert(contacts).values({
		id: contactId,
		fullName: "Dana Reyes",
		phoneE164: "+15195550143",
		email: "dana@example.com",
		...over.contact,
	});
	const leadId = ids.uuid();
	if (over.location === undefined)
		await db.insert(jobSites).values({
			contactId,
			addressText: "12 Elm Street, Guelph N1H 1A1",
			createdAt: now,
		});
	else
		await db.insert(leads).values({
			id: leadId,
			kind: "construction",
			contactId,
			locationText: over.location,
		});
	await db.insert(appointments).values({
		id: ids.uuid(),
		contactId,
		leadId: over.location === undefined ? null : leadId,
		resourceId: "estimator",
		startsAt: new Date(now.getTime() + 24 * HOUR),
		endsAt: new Date(now.getTime() + 25 * HOUR),
		purpose: "Estimate visit: gate code 1234",
		visitNumber: VISIT_NUMBER,
		createdAt: now,
		updatedAt: now,
		...over.visit,
	});
}

async function command(s: Site, ...argv: string[]) {
	const c = capture();
	const code = await runCalendarLink(argv, { deps: s.services, ...c.io });
	return { code, text: c.out.join("") + c.err.join("") };
}
async function created(s: Site) {
	const { text } = await command(s, "create");
	const path = /(\/calendar\/[\w-]{43}\.ics)/.exec(text)?.[1];
	if (path === undefined) throw new Error(text);
	return path;
}
const unfold = (body: string) => body.replaceAll("\r\n ", "");

describe("the calendar feed", () => {
	test("says a first name and a configured area, and nothing more", async () => {
		const s = await site();
		await visitOf(s);
		const v = await new Visitor(s.app).get(await created(s));
		expect(v.status).toBe(200);
		expect(v.headers["content-type"]).toBe("text/calendar; charset=utf-8");
		expect(String(v.headers["cache-control"])).toContain("no-store");
		const text = unfold(v.body);
		expect(text).toContain("SUMMARY:Estimate visit: Dana\\, Guelph\r\n");
		expect(text).toContain("DTSTART:20300108T150000Z");
		for (const kept of [
			"Reyes",
			"Elm",
			"N1H",
			"555",
			"@example",
			"gate",
			VISIT_NUMBER,
			"DESCRIPTION",
			"LOCATION",
		])
			expect(text).not.toContain(kept);
	});
	test("a setting tells all of it, but never the visit number", async () => {
		const s = await site({
			...SITE_CONFIG,
			website: { ...SITE_CONFIG.website, calendar_details: "full" },
		});
		await visitOf(s);
		const text = unfold((await new Visitor(s.app).get(await created(s))).body);
		for (const told of [
			"Dana Reyes",
			"LOCATION:12 Elm Street\\, Guelph N1H 1A1",
			"+15195550143",
			"gate code",
		])
			expect(text).toContain(told);
		expect(text).not.toContain(VISIT_NUMBER);
	});
	test("cancelled visits, old ones and erased people are not told", async () => {
		const s = await site();
		const now = s.services.clock.now().getTime();
		await visitOf(s, { visit: { status: "cancelled", visitNumber: null } });
		await visitOf(s, {
			contact: { phoneE164: null },
			visit: {
				startsAt: new Date(now - 60 * 24 * HOUR),
				endsAt: new Date(now - 60 * 24 * HOUR + HOUR),
				visitNumber: null,
			},
		});
		await visitOf(s, {
			contact: {
				phoneE164: null,
				deletedAt: new Date(now),
				fullName: "Gone Person",
			},
		});
		const text = unfold((await new Visitor(s.app).get(await created(s))).body);
		expect(text.match(/BEGIN:VEVENT/g)).toHaveLength(1);
		expect(text).toContain("SUMMARY:Estimate visit\r\n");
		expect(text).not.toContain("Gone");
	});
	test("a name that is not one, and an area not configured, are left out", async () => {
		const s = await site();
		await visitOf(s, {
			contact: { fullName: "+15195550143 x" },
			location: "9 Guelphview Road, Kitchener",
			visit: { purpose: "stairs" },
		});
		const text = unfold((await new Visitor(s.app).get(await created(s))).body);
		expect(text).toContain("SUMMARY:Visit\r\n");
		expect(areaOf("1 King St, North York", ["York", "North York"])).toBe(
			"North York",
		);
	});
	test("an unknown, changed or revoked link is the same not found", async () => {
		const s = await site();
		const path = await created(s);
		const v = new Visitor(s.app);
		const answers: string[] = [];
		const ask = async (url: string) => {
			await v.get(url);
			expect(v.status).toBe(404);
			answers.push(v.body);
		};
		await ask(`/calendar/${"a".repeat(43)}.ics`);
		await ask(path.replace(".ics", "x.ics"));
		await ask("/calendar/x.ics");
		expect((await command(s, "revoke")).text).toContain("stopped working");
		await ask(path);
		expect(new Set(answers).size).toBe(1);
		expect((await command(s, "revoke")).text).toContain("no live link");
	});
	test("the command: one live link, told once, only its hash kept, and all of it on the record", async () => {
		const s = await site();
		const first = await created(s);
		const second = await created(s);
		const v = new Visitor(s.app);
		expect((await v.get(first)).status).toBe(404);
		expect((await command(s, "show")).text).toContain("never");
		expect((await v.get(second)).status).toBe(200);
		const shown = await command(s, "show");
		expect(shown.text).toContain(s.services.clock.now().toISOString());
		const token = /calendar\/([\w-]{43})/.exec(second)?.[1] ?? "";
		expect(shown.text).not.toContain(token);
		const { db } = s.services;
		const stored = JSON.stringify([
			await db.select().from(calendarFeeds),
			await db.select().from(auditEvents),
		]);
		expect(stored).not.toContain(token);
		const actions = (await db.select().from(auditEvents)).map((a) => a.action);
		expect(actions.sort()).toEqual([
			"calendar_link_created",
			"calendar_link_created",
			"calendar_link_revoked",
		]);
	});
	test("no address, no link; a wrong command says how", async () => {
		const s = await site({ business: { name: "X" } });
		const made = await command(s, "create");
		expect(made.code).toBe(1);
		expect(await s.services.db.select().from(calendarFeeds)).toEqual([]);
		for (const argv of [[], ["renew"], ["create", "x"]])
			expect((await command(s, ...argv)).code).toBe(2);
	});
});
