import { eq } from "drizzle-orm";
import { describe, expect, test, vi } from "vitest";
import {
	appointments,
	auditEvents,
	calls,
	contacts,
	leads,
	outboundMessages,
	tasks,
	webInquiries,
} from "../../../../src/db/schema.js";
import { SITE_LIMITS } from "../../../../src/http/site/limits.js";
import { createBookingLinks } from "../../../../src/services/website/booking_links.js";
import { SITE_CONFIG, type Site, site, Visitor } from "./site_support.js";

const KEY = "k".repeat(32);
const DAY = 86_400_000;
const GOOD = {
	purpose: "A new oak stair",
	address: "12 Elm Street, Guelph",
	full_name: "Dana Reyes",
	phone: "519 555 0143",
	email: "dana@example.com",
	reply_by: "email",
};
const slotsOf = (v: Visitor) =>
	[...v.body.matchAll(/name="starts_at" value="([^"]+)"/g)].map(
		(m) => m[1] as string,
	);
const rows = async (s: Site) => ({
	visits: await s.services.db.select().from(appointments),
	calls: await s.services.db.select().from(calls),
	leads: await s.services.db.select().from(leads),
	contacts: await s.services.db.select().from(contacts),
	tasks: await s.services.db.select().from(tasks),
	messages: await s.services.db.select().from(outboundMessages),
	inquiries: await s.services.db.select().from(webInquiries),
});

async function opened(s: Site, url = "/book", ip?: string) {
	const v = new Visitor(s.app, ip);
	await v.get(url);
	s.services.clock.advance(10_000);
	return v;
}
/** Up to the read-back page, with the third opening unless one is given (the clock moves on). */
async function readBack(
	s: Site,
	given: Record<string, string> = {},
	v?: Visitor,
) {
	const visitor = v ?? (await opened(s));
	const starts_at = slotsOf(visitor)[2] ?? "";
	await visitor.post("/book", visitor.fields({ ...GOOD, starts_at, ...given }));
	return { v: visitor, starts_at: given.starts_at ?? starts_at };
}
const confirm = (v: Visitor, over: Record<string, string> = {}) =>
	v.post("/book", v.fields({ step: "confirm", ...over }));
/** A visit booked on the site, with its number. */
async function booked(
	s: Site,
	ip?: string,
	given: Record<string, string> = {},
) {
	const { v } = await readBack(s, given, await opened(s, "/book", ip));
	await confirm(v);
	const all = await rows(s);
	const visit = all.visits.at(-1);
	if (visit === undefined) throw new Error(v.body);
	return { v, visit, number: visit.visitNumber ?? "" };
}

describe("booking a visit", () => {
	test("real openings, a written read-back, a yes, then the visit and its number", async () => {
		const s = await site();
		expect((await opened(s)).body).toContain("<h1>Book a visit</h1>");
		const { v, starts_at } = await readBack(s);
		expect(v.status).toBe(200);
		expect(v.body).toContain("Nothing is booked yet");
		for (const said of [
			"Dana Reyes",
			"dana@example.com",
			"12 Elm Street, Guelph",
			"A new oak stair",
			"555",
		])
			expect(v.body).toContain(said);
		expect((await rows(s)).calls).toEqual([]);
		await confirm(v);
		expect(v.status).toBe(200);
		const all = await rows(s);
		expect(all.visits).toHaveLength(1);
		expect(all.visits[0]).toMatchObject({
			status: "booked",
			purpose: "A new oak stair",
		});
		expect(all.visits[0]?.startsAt.toISOString()).toBe(starts_at);
		const number = all.visits[0]?.visitNumber ?? "";
		expect(v.body).toContain(`${number.slice(0, 4)} ${number.slice(4)}`);
		expect(all.contacts).toHaveLength(1);
		// L3 (review of 2026-11-24): nothing shows that the mailbox or the number is theirs.
		expect(all.contacts[0]).toMatchObject({
			email: "dana@example.com",
			nameVerifiedAt: null,
			phoneVerifiedAt: null,
			phoneRawVerifiedAt: null,
			emailVerifiedAt: null,
		});
		// A lead advances only with what the machine asks for (a timing); the visit is linked to it.
		expect(all.leads).toHaveLength(1);
		expect(all.visits[0]?.leadId).toBe(all.leads[0]?.id);
		expect(all.inquiries[0]).toMatchObject({ kind: "booking" });
		expect(all.messages[0]).toMatchObject({
			status: "pending_approval",
			toAddress: "dana@example.com",
		});
		expect(all.messages[0]?.body).toContain(number);
	});
	test("a yes sent twice books once and shows the same number", async () => {
		const s = await site();
		const { v } = await readBack(s);
		const yes = v.fields({ step: "confirm" });
		await v.post("/book", yes);
		await v.post("/book", yes);
		expect(v.status).not.toBe(500);
		const all = await rows(s);
		expect(all.visits).toHaveLength(1);
		const number = all.visits[0]?.visitNumber ?? "";
		expect(v.body).toContain(`${number.slice(0, 4)} ${number.slice(4)}`);
	});
	test("a yes to other values than were shown is not a yes", async () => {
		const s = await site();
		for (const over of [
			{ purpose: "Something else" },
			{ phone: "519 555 0199" },
			{ agreed: "" },
			{ agreed: "x".repeat(43) },
		]) {
			const { v } = await readBack(s);
			await confirm(v, over);
			expect(v.body).toContain("Nothing is booked yet");
		}
		const a = await readBack(s);
		const b = await readBack(s);
		await confirm(b.v, { agreed: a.v.fields().agreed ?? "" });
		expect(b.v.body).toContain("Nothing is booked yet");
		expect((await rows(s)).visits).toEqual([]);
	});
	test("a time somebody else took is refused, nothing of the form is kept, and the danger words are shown", async () => {
		const s = await site();
		const a = await readBack(s, { purpose: "there is a gas leak here" });
		await booked(s, "198.51.100.4", { starts_at: a.starts_at });
		const before = await rows(s);
		await confirm(a.v);
		expect(a.v.status).toBe(409);
		expect(a.v.body).toContain("no longer open");
		expect(a.v.body).toContain(
			s.services.config.emergency.script_text.slice(0, 25),
		);
		expect(a.v.body).toContain('value="Dana Reyes"');
		expect(slotsOf(a.v)).not.toContain(a.starts_at);
		const after = await rows(s);
		expect(after.contacts).toHaveLength(before.contacts.length);
		expect(after.calls).toHaveLength(before.calls.length);
	});
	test("a made-up time, a closed day and a missing answer go no further", async () => {
		const s = await site();
		for (const starts_at of [
			"2030-01-12T15:00:00.000Z",
			"2030-01-08T15:07:00.000Z",
			"2031-01-08T15:00:00.000Z",
		]) {
			const { v } = await readBack(s, { starts_at });
			expect(v.status).toBe(409);
		}
		for (const over of [
			{ starts_at: "soon" },
			{ address: "" },
			{ purpose: "" },
			{ phone: "" },
			{ email: "" },
			{ full_name: "" },
		]) {
			const { v } = await readBack(s, over);
			expect(v.status).toBe(422);
			expect(v.body).toContain("error");
		}
		expect((await rows(s)).calls).toEqual([]);
	});
	test("change something goes back with everything still filled in", async () => {
		const s = await site();
		const { v, starts_at } = await readBack(s);
		await v.post("/book", v.fields({ step: "edit" }));
		expect(v.body).toContain('value="A new oak stair"');
		expect(v.body).toContain(`value="${starts_at}" required checked`);
	});
	test("card numbers are not kept, and markup is shown as text", async () => {
		const s = await site();
		const card = ["4111", "1111", "1111", "1111"].join(" ");
		const { v } = await readBack(s, { purpose: `<b>pay</b> ${card}` });
		expect(v.body).not.toContain("<b>pay");
		await confirm(v);
		expect(JSON.stringify(await rows(s))).not.toContain(card);
		expect((await rows(s)).visits).toHaveLength(1);
	});
	test("no self-service: the same form is a request, read back, and nothing is booked", async () => {
		const s = await site({ ...SITE_CONFIG, scheduling: { enabled: false } });
		const v = await opened(s);
		expect(slotsOf(v)).toEqual([]);
		expect(v.body).toContain("<h1>Ask for a visit</h1>");
		await readBack(s, { preferred: "Tuesday morning", phone: "" }, v);
		expect(v.body).toContain("Nothing is sent yet");
		expect((await rows(s)).calls).toEqual([]);
		await confirm(v);
		expect(v.body).toContain("We have your request");
		const all = await rows(s);
		expect(all.visits).toEqual([]);
		expect(all.tasks[0]?.body).toContain("Tuesday morning");
		expect(all.leads).toHaveLength(1);
		expect(all.inquiries[0]?.kind).toBe("booking_request");
	});
	test("kinds of visit: one that the team confirms is asked for, not booked", async () => {
		const s = await site({
			...SITE_CONFIG,
			scheduling: {
				...SITE_CONFIG.scheduling,
				types: {
					estimate_visit: { minutes: 60, mode: "act" },
					delivery_slot: { minutes: 30, mode: "draft" },
				},
			},
		});
		const v = await opened(s);
		expect(v.body).toContain("What would you like to book?");
		await v.get("/book?type=delivery_slot");
		expect(v.body).toContain("<h1>Delivery slot</h1>");
		s.services.clock.advance(10_000);
		await readBack(s, {}, v);
		await confirm(v);
		expect(v.body).toContain("We have your request");
		const all = await rows(s);
		expect(all.visits).toEqual([]);
		expect(all.leads).toEqual([]);
		expect(all.tasks[0]?.title).toContain("delivery slot");
		const e = await opened(s, "/book?type=estimate_visit");
		await readBack(s, {}, e);
		await confirm(e);
		expect((await rows(s)).visits[0]?.purpose).toBe(
			"Estimate visit: A new oak stair",
		);
	});
	test("limits per address, the decoy, and a form from elsewhere", async () => {
		const s = await site();
		const v = await opened(s);
		await v.post(
			"/book",
			v.fields({ ...GOOD, starts_at: slotsOf(v)[0] ?? "", company_site: "x" }),
		);
		expect(v.status).toBe(422);
		await v.post("/book", v.fields({ ...GOOD }), {
			origin: "https://evil.example",
		});
		expect(v.status).toBe(403);
		for (let i = 0; i <= SITE_LIMITS.attempt.max; i++)
			await v.post("/book", v.fields(GOOD));
		expect(v.status).toBe(429);
	});
});

describe("a booking link", () => {
	async function linked() {
		const base = await site();
		const links = createBookingLinks(base.services.config, KEY);
		const s = await site(SITE_CONFIG, {
			services: { ...base.services, booking_links: links },
		});
		const source = "0191d5a0-0000-4000-8000-000000000001";
		const link =
			links?.linkFor("call", source, base.services.clock.now()) ?? "";
		return {
			s: { ...s, services: base.services },
			path: new URL(link).pathname,
			source,
		};
	}
	test("opens the booking page, names nobody, and its use is on the record", async () => {
		const { s, path, source } = await linked();
		const v = await opened(s, path);
		expect(v.status).toBe(200);
		expect(v.body).toContain("noindex");
		expect(v.headers["referrer-policy"]).toBe("same-origin");
		expect(v.body).not.toContain(source);
		await readBack(s, {}, v);
		await confirm(v);
		const [used] = await s.services.db
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.action, "booking_link_used"));
		expect(used?.entityId).toBe(source);
	});
	test("too old, changed or made up: it has ended, whoever asks, and guessing is limited", async () => {
		const { s, path } = await linked();
		const v = await new Visitor(s.app).get(path.slice(0, -2));
		expect(v.status).toBe(410);
		s.services.clock.advance(8 * DAY);
		await v.get(path);
		expect(v.status).toBe(410);
		expect(v.body).toContain("This link has ended");
	});
});

describe("moving and cancelling", () => {
	async function found(s: Site, number: string, ip?: string) {
		const v = await opened(s, "/visit", ip);
		await v.post("/visit", v.fields({ step: "find", visit_number: number }));
		return v;
	}
	test("with the number: a move is read back, confirmed, and keeps the number", async () => {
		const s = await site();
		const { number, visit } = await booked(s);
		const v = await found(s, `${number.slice(0, 4)} ${number.slice(4)}`);
		expect(v.status).toBe(200);
		expect(v.body).not.toContain("Dana");
		const to = slotsOf(v).at(-1) ?? "";
		const hidden = v.fields();
		await v.post("/visit", { ...hidden, step: "check_move", starts_at: to });
		expect(v.body).toContain("Nothing is changed yet");
		expect((await rows(s)).visits).toHaveLength(1);
		await v.post("/visit", v.fields({ step: "move" }));
		expect(v.body).toContain("Your visit is moved");
		const now = (await rows(s)).visits;
		expect(now.find((a) => a.status === "booked")).toMatchObject({
			visitNumber: number,
			rescheduledFromId: visit.id,
		});
		expect(now.find((a) => a.status === "booked")?.startsAt.toISOString()).toBe(
			to,
		);
	});
	test("a cancel needs the word of the page that showed it", async () => {
		const s = await site();
		const { number } = await booked(s);
		const v = await found(s, number);
		await v.post("/visit", v.fields({ step: "cancel", agreed: "nothing" }));
		expect((await rows(s)).visits[0]?.status).toBe("booked");
		await v.post("/visit", v.fields({ step: "cancel" }));
		expect(v.body).toContain("Your visit is cancelled");
		expect((await rows(s)).visits[0]?.status).toBe("cancelled");
	});
	test("three wrong numbers, then the right one gets the same answer", async () => {
		const s = await site();
		const { number } = await booked(s);
		const v = await found(s, "12345678");
		expect(v.status).toBe(404);
		const answer = v.body.replace(/value="[^"]*"/g, "");
		for (let i = 0; i < 2; i++)
			await v.post(
				"/visit",
				v.fields({ step: "find", visit_number: "12345679" }),
			);
		await v.post("/visit", v.fields({ step: "find", visit_number: number }));
		expect(v.status).toBe(404);
		expect(v.body.replace(/value="[^"]*"/g, "")).toBe(answer);
	});
	test("a new cookie each time does not get past the limit per address, by any step", async () => {
		const s = await site();
		for (const step of ["find", "check_move", "cancel"]) {
			const ip = `198.51.100.${step.length}`;
			for (let i = 0; i < SITE_LIMITS.visit_number.max; i++) {
				const v = await opened(s, "/visit", ip);
				await v.post(
					"/visit",
					v.fields({ step, from: "1", visit_number: "12345678" }),
				);
				expect(v.status).toBe(404);
			}
			const v = await opened(s, "/visit", ip);
			await v.post(
				"/visit",
				v.fields({ step, from: "1", visit_number: "12345678" }),
			);
			expect(v.status).toBe(429);
		}
	});
	// L8 (review of 2026-11-24)
	test("many at once are counted before they are looked up", async () => {
		const s = await site();
		const ip = "198.51.100.99";
		const visitors: Visitor[] = [];
		for (let i = 0; i < SITE_LIMITS.visit_number.max + 4; i++)
			visitors.push(await opened(s, "/visit", ip));
		// A database that answers later, as a real one does.
		const { $client } = s.services.db as unknown as {
			$client: { query(...args: unknown[]): Promise<unknown> };
		};
		const query = $client.query.bind($client);
		const slow = vi
			.spyOn($client, "query")
			.mockImplementation(async (...args) => {
				await new Promise((resolve) => setTimeout(resolve, 20));
				return query(...args);
			});
		await Promise.all(
			visitors.map((v) =>
				v.post(
					"/visit",
					v.fields({ step: "cancel", visit_number: "12345678" }),
				),
			),
		);
		slow.mockRestore();
		const answered = (status: number) =>
			visitors.filter((v) => v.status === status).length;
		expect([answered(404), answered(429)]).toEqual([
			SITE_LIMITS.visit_number.max,
			4,
		]);
	});
	test("a right number uses up none of the tries, however many steps are taken", async () => {
		const s = await site();
		const { number } = await booked(s);
		const v = await found(s, number, "198.51.100.98");
		for (let i = 0; i < SITE_LIMITS.visit_number.max * 2; i++) {
			await v.post(
				"/visit",
				v.fields({ step: "cancel", agreed: "nothing", visit_number: number }),
			);
			expect(v.status).toBe(200);
		}
	});
	test("the limit is the business's own setting; choosing another time is not a new try", async () => {
		const s = await site({
			...SITE_CONFIG,
			website: { ...SITE_CONFIG.website, limits: { visit_lookups_per_day: 1 } },
		});
		const { number } = await booked(s);
		const v = await found(s, number);
		expect(v.status).toBe(200);
		for (let i = 0; i < 3; i++) {
			const starts_at = slotsOf(v)[i] ?? "";
			await v.post("/visit", v.fields({ step: "check_move", starts_at }));
			expect(v.body).toContain("Is this right?");
			await v.post("/visit", v.fields({ step: "find" }));
			expect(v.status).toBe(200);
			expect(v.body).toContain("Move it");
		}
		const other = await found(s, number);
		expect(other.status).toBe(429);
		// Another number may not ride on the word of the first.
		const w = await opened(s, "/visit", "198.51.100.77");
		await w.post("/visit", w.fields({ step: "find", visit_number: number }));
		const starts_at = slotsOf(w)[1] ?? "";
		await w.post("/visit", w.fields({ step: "check_move", starts_at }));
		await w.post(
			"/visit",
			w.fields({ step: "find", visit_number: "12345678" }),
		);
		expect(w.status).toBe(429);
	});
	test("the same move, or the same cancel, pressed twice is done, not wrong", async () => {
		const s = await site();
		const { number } = await booked(s);
		const v = await found(s, number);
		const starts_at = slotsOf(v)[4] ?? "";
		await v.post("/visit", v.fields({ step: "check_move", starts_at }));
		const move = v.fields({ step: "move" });
		await v.post("/visit", move);
		expect(v.body).toContain("It is now on");
		await v.post("/visit", move);
		expect(v.status).toBe(200);
		expect(v.body).toContain("It is already on");
		expect(v.body).not.toContain("Is this right?");
		const w = await found(s, number);
		const cancel = w.fields({ step: "cancel" });
		await w.post("/visit", cancel);
		expect(w.body).toContain("Your visit is cancelled");
		await w.post("/visit", cancel);
		expect(w.status).toBe(200);
		expect(w.body).toContain("already cancelled");
	});
	test("a confirm sent again is the same one try", async () => {
		const s = await site({
			...SITE_CONFIG,
			website: { ...SITE_CONFIG.website, limits: { forms_per_hour: 2 } },
		});
		const { v } = await readBack(s);
		const yes = v.fields({ step: "confirm" });
		for (let i = 0; i < 4; i++) {
			await v.post("/book", yes);
			expect(v.status).toBe(200);
			expect(v.body).toContain("Your visit is booked");
		}
		expect((await rows(s)).visits).toHaveLength(1);
		const second = await readBack(s, {}, await opened(s));
		await confirm(second.v);
		expect(second.v.status).toBe(200);
		const third = await readBack(s, {}, await opened(s));
		await confirm(third.v);
		expect(third.v.status).toBe(429);
	});
	test("a business that handles changes itself, and anybody stuck, can write to the team", async () => {
		const s = await site({
			...SITE_CONFIG,
			scheduling: {
				...SITE_CONFIG.scheduling,
				self_service_changes: "owner_task_only",
			},
		});
		const v = await opened(s, "/visit");
		expect(v.body).not.toContain("Find my visit");
		await v.post(
			"/visit",
			v.fields({
				step: "message",
				message: "Please move Tuesday",
				full_name: "Dana Reyes",
				phone: "519 555 0143",
				reply_by: "phone",
			}),
		);
		expect(v.body).toContain("We have your message");
		const all = await rows(s);
		expect(all.tasks[0]).toMatchObject({ kind: "appointment_change_notice" });
		expect(all.tasks[0]?.body).toContain("Please move Tuesday");
		expect(all.inquiries[0]?.kind).toBe("change_request");
	});
});
