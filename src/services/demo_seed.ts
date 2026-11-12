import { count, eq, sql } from "drizzle-orm";
import {
	appointments,
	calls,
	callTurns,
	consentRecords,
	contacts,
	leads,
	products,
	tasks,
} from "../db/schema.js";
import { err, ok, type Result } from "../domain/shared/result.js";
import { recordAudit } from "./audit.js";
import { inTransaction, type ServiceDeps } from "./deps.js";

/*
 * Demo data for local exploration only. Every row is flagged is_seeded and is
 * obviously fictional: names start with "Demo", phone numbers are in the
 * reserved fictional block 555-0100..0199 (written here as +1 202 555 01xx, which
 * assumes the North American numbering plan purely for illustration).
 */

export const DEMO_PHONE_PREFIX = "+1202555";
const DEMO_PROVIDER = "demo";
const DAY_MS = 86_400_000;

export type SeedRefusal =
	| { code: "production" }
	| { code: "real_contacts_present"; count: number };

export interface SeedReport {
	already_seeded: boolean;
	contacts: number;
	calls: number;
	leads: number;
	appointments: number;
	tasks: number;
	products: number;
	/** Seeded contacts whose personal data was deleted; they stay deleted. */
	deleted_demo_contacts: number;
}

export async function seedDemoData(
	deps: ServiceDeps,
	options: { nodeEnv: string | undefined; forceDemo: boolean },
): Promise<Result<SeedReport, SeedRefusal>> {
	if (options.nodeEnv === "production") return err({ code: "production" });
	return inTransaction(deps, async (tx, t) => {
		const [real] = await tx
			.select({ n: count() })
			.from(contacts)
			.where(eq(contacts.isSeeded, false));
		const realCount = real?.n ?? 0;
		if (realCount > 0 && !options.forceDemo) {
			return err({ code: "real_contacts_present" as const, count: realCount });
		}
		/*
		 * Idempotency decision: any seeded contact row, including one tombstoned by
		 * `contact:delete`, means the demo set was already seeded. A tombstoned
		 * demo contact is never re-created or re-filled: that would put personal
		 * data back into a row an operator deliberately deleted (R-21).
		 */
		const [seededRows] = await tx
			.select({
				total: count(),
				deleted: sql<number>`count(*) filter (where ${contacts.deletedAt} is not null)::int`,
			})
			.from(contacts)
			.where(eq(contacts.isSeeded, true));
		if ((seededRows?.total ?? 0) > 0) {
			return ok({
				already_seeded: true,
				contacts: 0,
				calls: 0,
				leads: 0,
				appointments: 0,
				tasks: 0,
				products: 0,
				deleted_demo_contacts: seededRows?.deleted ?? 0,
			});
		}
		const now = t.clock.now();
		const contactRows = await tx
			.insert(contacts)
			.values(
				["One", "Two", "Three"].map((word, index) => ({
					fullName: `Demo Caller ${word}`,
					phoneE164: `${DEMO_PHONE_PREFIX}0${101 + index}`,
					phoneOwnership: "stated" as const,
					notes: "Fictional demo contact.",
					isSeeded: true,
				})),
			)
			.returning({ id: contacts.id });
		const first = contactRows[0];
		const second = contactRows[1];
		if (first === undefined || second === undefined)
			throw new Error("seed: contact insert returned no rows");
		const [call] = await tx
			.insert(calls)
			.values({
				direction: "inbound",
				provider: DEMO_PROVIDER,
				providerCallId: "demo-call-1",
				fromE164: `${DEMO_PHONE_PREFIX}0101`,
				toE164: `${DEMO_PHONE_PREFIX}0199`,
				contactId: first.id,
				startedAt: new Date(now.getTime() - 3_600_000),
				endedAt: new Date(now.getTime() - 3_540_000),
				endReason: "caller_hangup",
				aiDisclosedAt: new Date(now.getTime() - 3_599_000),
				summary: "Demo call: asked about a deck estimate.",
				isSimulated: true,
				isSeeded: true,
			})
			.returning({ id: calls.id });
		if (call === undefined)
			throw new Error("seed: call insert returned no rows");
		await tx.insert(callTurns).values(
			[
				[
					"assistant",
					"Hello, this is the demo assistant. I am an automated assistant. How can I help?",
				],
				["caller", "Hi, I would like an estimate for a demo deck."],
				[
					"assistant",
					"Happy to help. Could I take your name and a good number?",
				],
				["caller", "Demo Caller One, at the number you are seeing."],
			].map(([role, text], index) => ({
				callId: call.id,
				seq: index + 1,
				role: role as "assistant" | "caller",
				kind: "speech" as const,
				text: text as string,
			})),
		);
		await tx.insert(consentRecords).values({
			callId: call.id,
			contactId: first.id,
			kind: "ai_disclosure",
			status: "disclosed",
			wordingVersion: "demo-v1",
		});
		const [lead] = await tx
			.insert(leads)
			.values({
				contactId: first.id,
				callId: call.id,
				kind: "construction",
				jobType: "Demo deck build",
				details: "Fictional lead for local exploration.",
				isSeeded: true,
			})
			.returning({ id: leads.id });
		await tx.insert(appointments).values({
			contactId: first.id,
			leadId: lead?.id ?? null,
			resourceId: "demo-estimator",
			startsAt: new Date(now.getTime() + 2 * DAY_MS),
			endsAt: new Date(now.getTime() + 2 * DAY_MS + 3_600_000),
			purpose: "Demo estimate visit",
			isSeeded: true,
		});
		await tx.insert(tasks).values([
			{
				kind: "callback",
				title: "Demo: call back Demo Caller Two",
				contactId: second.id,
				isSeeded: true,
			},
			{
				kind: "urgent",
				title: "Demo: urgent item for Demo Caller One",
				contactId: first.id,
				callId: call.id,
				isSeeded: true,
			},
		]);
		const productRows = await tx
			.insert(products)
			.values([
				{
					sku: "DEMO-A",
					name: "Demo product A",
					listPriceCents: 1999,
					currency: "USD",
					quantityOnHand: 12,
					isSeeded: true,
				},
				{
					sku: "DEMO-B",
					name: "Demo product B",
					listPriceCents: 4950,
					currency: "USD",
					quantityOnHand: 0,
					isSeeded: true,
				},
				{ sku: "DEMO-C", name: "Demo product C", isSeeded: true },
			])
			.onConflictDoNothing()
			.returning({ id: products.id });
		await recordAudit(tx, {
			actor_type: "system",
			action: "demo_data_seeded",
			data: { contacts: contactRows.length },
			at: now,
		});
		return ok({
			already_seeded: false,
			contacts: contactRows.length,
			calls: 1,
			leads: 1,
			appointments: 1,
			tasks: 2,
			products: productRows.length,
			deleted_demo_contacts: 0,
		});
	});
}
