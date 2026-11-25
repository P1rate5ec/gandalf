// A written draft that names a visit's time never outlives that time.
import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import {
	appointments,
	auditEvents,
	calls,
	messageOptOuts,
	outboundMessages,
} from "../../../../src/db/schema.js";
import {
	cancelAppointment,
	rescheduleAppointment,
} from "../../../../src/services/appointment_changes.js";
import { findSlots } from "../../../../src/services/booking.js";
import {
	ownerCancel,
	ownerMove,
} from "../../../../src/services/owner/crm_acts.js";
import { approveOutboundMessage } from "../../../../src/services/owner/outbound_approval.js";
import { bookVisit } from "../../../../src/services/website/bookings.js";
import {
	cancelVisit,
	moveVisit,
} from "../../../../src/services/website/visits.js";
import { type Site, site } from "./site_support.js";

const DAY = 86_400_000;
async function booked(s: Site) {
	const slots = await openTimes(s);
	const out = await bookVisit(
		s.services,
		{ lexicon: { phrases: ["gas leak"], exclusions: [] } },
		{
			submission_key: "k".repeat(43),
			full_name: "Dana Reyes",
			phone: { e164: "+15195550143" },
			email: "dana@example.com",
			reply_by: "email",
			address: "12 Elm Street",
			purpose: "A new oak stair",
			starts_at: slots[0] as Date,
		},
	);
	if (!out.ok) throw new Error(out.error.code);
	const visit = await live(s);
	return { visit, to: slots[3] as Date, last: slots[4] as Date };
}
const openTimes = async (s: Site): Promise<Date[]> => {
	const out = await findSlots(s.services, {
		from: new Date(s.services.clock.now().getTime() + DAY),
		limit: 8,
	});
	if (out.status !== "ok") throw new Error("no slots");
	return out.slots.map((slot) => slot.starts_at);
};
const live = async (s: Site) => {
	const [row] = await s.services.db
		.select()
		.from(appointments)
		.where(eq(appointments.status, "booked"));
	if (row === undefined) throw new Error("no visit");
	return row;
};
const drafts = async (s: Site) =>
	(await s.services.db.select().from(outboundMessages)).map((m) => ({
		status: m.status,
		template: m.template,
		body: m.body,
	}));
const waiting = async (s: Site) =>
	(await drafts(s)).filter((m) => m.status === "pending_approval");

describe("a visit that moves or is cancelled", () => {
	const doors = {
		site: {
			move: async (s: Site, to: Date, number: string) =>
				expect(
					(
						await moveVisit(s.services, {
							visitor_key: "v".repeat(43),
							visit_number: number,
							new_starts_at: to,
						})
					).ok,
				).toBe(true),
			cancel: async (s: Site, number: string) =>
				expect(
					(
						await cancelVisit(s.services, {
							visitor_key: "v".repeat(43),
							visit_number: number,
						})
					).ok,
				).toBe(true),
		},
		call: {
			move: async (s: Site, to: Date, number: string) => {
				const call_id = await aCall(s);
				expect(
					(
						await rescheduleAppointment(s.services, {
							call_id,
							appointment_id: (await live(s)).id,
							proof: { kind: "visit_number", visit_number: number },
							new_starts_at: to,
						})
					).ok,
				).toBe(true);
			},
			cancel: async (s: Site, number: string) => {
				const call_id = await aCall(s);
				expect(
					(
						await cancelAppointment(s.services, {
							call_id,
							appointment_id: (await live(s)).id,
							proof: { kind: "visit_number", visit_number: number },
						})
					).ok,
				).toBe(true);
			},
		},
		owner: {
			move: async (s: Site, to: Date) =>
				expect(
					(
						await ownerMove(s.services, {
							appointment_id: (await live(s)).id,
							new_starts_at: to,
						})
					).ok,
				).toBe(true),
			cancel: async (s: Site) =>
				expect((await ownerCancel(s.services, (await live(s)).id)).ok).toBe(
					true,
				),
		},
	};
	let n = 0;
	async function aCall(s: Site): Promise<string> {
		const id = s.services.ids.uuid();
		await s.services.db.insert(calls).values({
			id,
			direction: "inbound",
			provider: "test",
			providerCallId: `c${n++}`,
			startedAt: s.services.clock.now(),
		});
		return id;
	}

	test.each(Object.entries(doors))(
		"by %s: the stale draft is withdrawn and a true one waits, twice over, then a cancellation",
		async (_name, door) => {
			const s = await site();
			const { visit, to, last } = await booked(s);
			const number = visit.visitNumber ?? "";
			const [first] = await waiting(s);
			expect(first?.body).toContain(number);
			await door.move(s, to, number);
			let now = await waiting(s);
			expect(now).toHaveLength(1);
			expect(now[0]?.body).toContain("your visit is now on");
			expect(now[0]?.body).toContain(number);
			expect(now[0]?.body).not.toBe(first?.body);
			// The number still proves the visit, whoever moved it.
			expect((await live(s)).visitNumber).toBe(number);
			s.services.clock.advance(1000);
			await door.move(s, last, number);
			expect(await waiting(s)).toHaveLength(1);
			await door.cancel(s, number);
			now = await waiting(s);
			expect(now).toHaveLength(1);
			expect(now[0]?.template).toBe("visit_cancelled");
			expect(now[0]?.body).toContain("is cancelled.");
			expect(
				(await drafts(s)).filter((m) => m.status === "cancelled"),
			).toHaveLength(3);
			const withdrawn = await s.services.db
				.select()
				.from(auditEvents)
				.where(eq(auditEvents.action, "message_withdrawn"));
			expect(withdrawn).toHaveLength(3);
		},
	);
	test("a message the owner released is not touched; the new one waits beside it", async () => {
		const s = await site();
		const { visit, to } = await booked(s);
		const [row] = await s.services.db.select().from(outboundMessages);
		const released = await approveOutboundMessage(s.services, {
			message_id: row?.id ?? "",
			by: "owner",
		});
		expect(released.ok).toBe(true);
		await doors.site.move(s, to, visit.visitNumber ?? "");
		const all = await drafts(s);
		expect(all.find((m) => m.status === "approved")?.body).toBe(row?.body);
		expect(await waiting(s)).toHaveLength(1);
	});
	test("an address that said STOP gets its stale draft withdrawn and no new one", async () => {
		const s = await site();
		const { visit, to } = await booked(s);
		await s.services.db.insert(messageOptOuts).values({
			id: s.services.ids.uuid(),
			address: "dana@example.com",
			kind: "stop_keyword",
			source: "inbound",
			at: s.services.clock.now(),
		});
		await doors.site.move(s, to, visit.visitNumber ?? "");
		expect(await waiting(s)).toEqual([]);
	});
});
