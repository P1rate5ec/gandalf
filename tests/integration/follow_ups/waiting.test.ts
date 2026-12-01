import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { parseBusinessConfig } from "../../../src/config/business.js";
import {
	contacts,
	followUpQueue,
	messageTemplates,
	sendApprovals,
} from "../../../src/db/schema.js";
import { STARTER_TEMPLATES } from "../../../src/domain/automations/run/templates.js";
import type { ServiceDeps } from "../../../src/services/deps.js";
import { payloadShaNow } from "../../../src/services/follow_ups/assemble.js";
import { loadContext } from "../../../src/services/follow_ups/context.js";
import {
	activateOfferPolicy,
	createOfferPolicy,
} from "../../../src/services/follow_ups/owner_offers.js";
import { setExtraSwitch } from "../../../src/services/follow_ups/owner_switches.js";
import { rebuild } from "../../../src/services/follow_ups/run.js";
import {
	approveShownFollowUp,
	declineShownFollowUp,
	listWaitingFollowUps,
	type WaitingFollowUp,
} from "../../../src/services/follow_ups/waiting.js";
import { draftInvoiceFromLines } from "../../../src/services/office/invoice_drafts.js";
import {
	issueInvoice,
	recordPayment,
	setInvoiceDisputed,
} from "../../../src/services/office/invoices.js";
import { OWNER_PAGE } from "../../../src/services/office/owner_words.js";
import { deleteContactData } from "../../../src/services/retention.js";
import { checksumDatabase } from "../http/support.js";
import { CONFIG, ownerLine } from "../office/support.js";
import { auditRows } from "../services/support.js";
import {
	approved,
	completedJob,
	contactWith,
	createWorld,
	DAY,
	HOUR,
	must,
	on,
	outbox,
	queue,
	type World,
} from "./support.js";

/*
 * F-04, Task 3: an automatic message is shown with its whole address and its exact words, as it
 * would go now, and only a message that still is the one the engine asked about can be approved.
 */

let w: World;
afterEach(async () => {
	await w?.close();
});

interface Invoice {
	readonly invoice_id: string;
	readonly contact_id: string;
	readonly phone: string;
}
async function invoice(amount = "85.00"): Promise<Invoice> {
	const person = await contactWith(w, "service");
	const made = await must(
		draftInvoiceFromLines(
			w.deps,
			{
				contact_id: person.id,
				job_id: "",
				kind: "other",
				title: "Deck",
				lines: [ownerLine({ amount })],
			},
			OWNER_PAGE,
		),
	);
	await must(
		issueInvoice(w.deps, {
			invoice_id: made.invoice_id,
			total_minor: made.total_minor,
			due_on: w.now().toISOString().slice(0, 10),
			channel: "paper",
		}),
	);
	return {
		invoice_id: made.invoice_id,
		contact_id: person.id,
		phone: person.phone,
	};
}

/** Reminders of `count` issued invoices, each waiting for the owner's yes. */
async function reminders(count = 1): Promise<Invoice[]> {
	w = await createWorld(
		{
			caps: { invoice_due: { max_sends_per_trigger: 2 } },
			invoice_reminder_days: [0, 7],
		},
		CONFIG,
	);
	const made: Invoice[] = [];
	for (let i = 0; i < count; i++) made.push(await invoice());
	await approved(w, "invoice_due");
	await must(
		setExtraSwitch(w.deps, { item_id: "invoice_reminders", enabled: true }),
	);
	await w.run();
	expect((await queue(w)).map((row) => row.state)).toEqual(
		made.map(() => "pending_approval"),
	);
	return made;
}

async function offer(amount_minor: number): Promise<void> {
	const { policy_id } = await must(
		createOfferPolicy(w.deps, {
			kind: "referral_reward",
			amount_minor,
			currency: "CAD",
		}),
	);
	await must(activateOfferPolicy(w.deps, { policy_id }));
}
/** A referral request that states 50.00, waiting for the owner's yes. */
async function referral(): Promise<{ id: string; phone: string }> {
	w = await createWorld({ referral_wait_minutes: 60 });
	await approved(w, "referral_after_job");
	const person = await contactWith(w, "marketing");
	await completedJob(w, person.id);
	w.advance(2 * HOUR);
	await on(w, 15);
	await offer(5000);
	await w.run();
	expect((await queue(w)).map((row) => row.state)).toEqual([
		"pending_approval",
	]);
	return person;
}

const one = async (deps: ServiceDeps = w.deps): Promise<WaitingFollowUp> => {
	const [shown] = await listWaitingFollowUps(deps);
	if (shown === undefined) throw new Error("nothing waits");
	return shown;
};
const yes = (shown: WaitingFollowUp, deps: ServiceDeps = w.deps) =>
	approveShownFollowUp(deps, {
		queue_id: shown.queue_id,
		payload_sha256: shown.payload_sha256 ?? "",
	});
/** The no covers what is on the screen: the hash worked out now, or null where there are no words. */
const no = (shown: WaitingFollowUp, deps: ServiceDeps = w.deps) =>
	declineShownFollowUp(deps, {
		queue_id: shown.queue_id,
		shown_sha256: shown.shown_sha256,
	});

describe("what is shown", () => {
	// Catches: a hash that follows the time of day (quiet hours defer and hash nothing), a masked
	// address, a reading that writes.
	test("the hash worked out now equals the stored one, in quiet hours too, and the address is whole", async () => {
		const [person] = await reminders();
		const [row] = await queue(w);
		const before = await checksumDatabase(w.deps);
		const shown = await one();
		expect(shown).toMatchObject({
			queue_id: row?.id,
			trigger_id: "invoice_due",
			contact_id: person?.contact_id,
			recipient_name: "Pat Example",
			channel: "sms",
			to: person?.phone,
			payload_sha256: row?.payloadSha256,
			shown_sha256: row?.payloadSha256,
			can_approve: true,
			carries_money: true,
			created_at: row?.createdAt,
		});
		expect(shown.body).toContain("invoice 1, $850.00 CAD is open");
		expect(shown.latest_at?.getTime()).toBeGreaterThan(w.now().getTime());
		w.deps.clock.set(new Date("2030-01-08T07:00:00Z")); // 02:00 in Toronto
		expect(await one()).toMatchObject({ can_approve: true, body: shown.body });
		expect(await checksumDatabase(w.deps)).toEqual(before);
	});

	test("an offer carries money too", async () => {
		const person = await referral();
		expect(await one()).toMatchObject({
			trigger_id: "referral_after_job",
			to: person.phone,
			can_approve: true,
			carries_money: true,
		});
		expect((await one()).body).toContain("50.00 CAD");
	});

	test("the hash is the planner's own, for both kinds; with no wording there is none", async () => {
		// Each kind opens its own world. Close the earlier one here; afterEach closes the last.
		let previous: World | undefined;
		for (const make of [reminders, referral]) {
			await previous?.close();
			await make();
			previous = w;
			const [row] = await queue(w);
			const ctx = await loadContext(w.deps, w.now());
			const built = row === undefined ? undefined : await rebuild(ctx, row);
			if (built === undefined) throw new Error("not rebuilt");
			expect(payloadShaNow(ctx, built.draft, built.to)).toBe(
				row?.payloadSha256,
			);
			expect(
				payloadShaNow(ctx, built.draft, { ...built.to, template: undefined }),
			).not.toBe(row?.payloadSha256);
		}
	});
});

describe("the facts moved after it was prepared", () => {
	const rename = (): ServiceDeps => ({
		...w.deps,
		config: parseBusinessConfig({
			...CONFIG,
			business: { name: "Other Build Co" },
		}),
	});
	const changes: Readonly<
		Record<string, (of: Invoice) => Promise<unknown> | ServiceDeps>
	> = {
		"the address": (of) =>
			w.deps.db
				.update(contacts)
				.set({ phoneE164: "+14165559999" })
				.where(eq(contacts.id, of.contact_id))
				.then(() => undefined),
		"a newer version of the template": () =>
			approved(w, "invoice_due", `${STARTER_TEMPLATES.invoice_due} Thank you.`),
		"a newer version with the same words": () =>
			approved(w, "invoice_due", STARTER_TEMPLATES.invoice_due),
		"the words of the same version": () =>
			w.deps.db
				.update(messageTemplates)
				.set({ body: `${STARTER_TEMPLATES.invoice_due} Pay today.` })
				.then(() => undefined),
		"no template is approved any more": () =>
			w.deps.db
				.update(messageTemplates)
				.set({ status: "retired" })
				.then(() => undefined),
		"the business name": () => rename(),
		"the amount": (of) =>
			must(
				recordPayment(w.deps, {
					invoice_id: of.invoice_id,
					amount: "100",
					method: "cheque",
					received_on: w.now().toISOString().slice(0, 10),
				}),
			),
	};

	/*
	 * Catches: the stored hash handed back as "worked out now"; a hash of the body alone (the
	 * address, the sender and the template's version are in the engine's, which would refuse at
	 * sending and lose the message silently); and a yes that trusts the form's hash.
	 */
	test.each(Object.entries(changes))(
		"%s: shown, not approvable, and a yes with the stored hash is refused",
		async (_name, change) => {
			const [of] = await reminders();
			if (of === undefined) throw new Error("no invoice");
			const before = await one();
			const changed = change(of);
			const deps = "db" in changed ? changed : w.deps;
			await changed;
			const now = await one(deps);
			expect(now).toMatchObject({
				queue_id: before.queue_id,
				can_approve: false,
			});
			const stands = await checksumDatabase(w.deps);
			expect(await yes(before, deps)).toEqual({
				ok: false,
				error: {
					code: "not_allowed",
					message: "The message has changed since you saw it.",
				},
			});
			expect(await checksumDatabase(w.deps)).toEqual(stands);
			// Nobody answers words that are not on the screen: the old no is refused too.
			expect(await no(before, deps)).toEqual({
				ok: false,
				error: {
					code: "not_allowed",
					message: "The message has changed since you saw it.",
				},
			});
			expect(await checksumDatabase(w.deps)).toEqual(stands);
			expect(await w.deps.db.select().from(sendApprovals)).toEqual([]);
			// The no to what is shown now stays.
			expect(now.shown_sha256).not.toBe(before.shown_sha256);
			expect(await no(now, deps)).toEqual({
				ok: true,
				value: { queue_id: before.queue_id },
			});
			await w.run();
			expect(await outbox(w)).toEqual([]);
			expect(await listWaitingFollowUps(deps)).toEqual([]);
		},
	);

	test("another offer is active: the one that was shown cannot be approved", async () => {
		await referral();
		const before = await one();
		await offer(9000);
		expect(await one()).toMatchObject({ can_approve: false });
		expect(await yes(before)).toMatchObject({
			ok: false,
			error: { code: "not_allowed" },
		});
		expect(await w.deps.db.select().from(sendApprovals)).toEqual([]);
	});

	test("changed and put back: it is the message that was shown, and can be approved", async () => {
		const [of] = await reminders();
		const move = (phoneE164: string | undefined) =>
			w.deps.db
				.update(contacts)
				.set({ phoneE164: phoneE164 ?? "" })
				.where(eq(contacts.id, of?.contact_id ?? ""));
		await move("+14165559999");
		expect((await one()).can_approve).toBe(false);
		await move(of?.phone);
		expect((await one()).can_approve).toBe(true);
		expect((await yes(await one())).ok).toBe(true);
	});

	// Catches: a list that stops at the first record it cannot rebuild, or that hides it.
	test("its record moved on (disputed, or the customer has no number): no words, no address, only No works", async () => {
		const [disputed, gone, fine] = await reminders(3);
		await must(
			setInvoiceDisputed(w.deps, {
				invoice_id: disputed?.invoice_id ?? "",
				disputed: true,
			}),
		);
		await w.deps.db
			.update(contacts)
			.set({ phoneE164: null })
			.where(eq(contacts.id, gone?.contact_id ?? ""));
		const shown = await listWaitingFollowUps(w.deps);
		expect(shown).toHaveLength(3);
		const of = (who: Invoice | undefined) => {
			const row = shown.find((s) => s.contact_id === who?.contact_id);
			if (row === undefined) throw new Error("not listed");
			return row;
		};
		expect(of(fine)).toMatchObject({ to: fine?.phone, can_approve: true });
		for (const s of [of(disputed), of(gone)]) {
			expect(s).toMatchObject({
				to: null,
				body: null,
				shown_sha256: null,
				can_approve: false,
			});
			// A no to the words that were there before, and then to none.
			expect(await no({ ...s, shown_sha256: s.payload_sha256 })).toMatchObject({
				ok: false,
				error: { code: "not_allowed" },
			});
			expect(await yes(s)).toMatchObject({
				ok: false,
				error: { code: "not_allowed" },
			});
			await must(no(s));
		}
		expect(
			(await w.deps.db.select().from(sendApprovals)).filter(
				(row) => row.state === "approved",
			),
		).toEqual([]);
		expect(await listWaitingFollowUps(w.deps)).toHaveLength(1);
	});

	test("the contact is erased: it waits no more, and the old form is refused", async () => {
		const [of] = await reminders();
		const before = await one();
		await deleteContactData(w.deps, of?.contact_id ?? "", "owner");
		expect(await listWaitingFollowUps(w.deps)).toEqual([]);
		const stands = await checksumDatabase(w.deps);
		expect((await yes(before)).ok).toBe(false);
		expect(await checksumDatabase(w.deps)).toEqual(stands);
	});

	// Catches: one odd row (an unknown kind, a source that is not an id, no hash) that empties or
	// breaks the list of the others.
	test("odd rows are listed without words and stop nothing", async () => {
		await reminders();
		const [row] = await queue(w);
		if (row === undefined) throw new Error("no row");
		const odd = (over: Partial<typeof followUpQueue.$inferInsert>) =>
			w.deps.db.insert(followUpQueue).values({
				...row,
				id: randomUUID(),
				idempotencyKey: randomUUID(),
				createdAt: new Date(row.createdAt.getTime() - 60_000),
				...over,
			});
		await odd({ triggerId: "no_such_trigger" });
		await odd({ triggerId: "toString" });
		await odd({ sourceId: "<b>not an id</b>" });
		await odd({ payloadSha256: null, payloadHash: null });
		const shown = await listWaitingFollowUps(w.deps);
		expect(shown).toHaveLength(5);
		expect(shown.map((s) => s.can_approve)).toEqual([
			false,
			false,
			false,
			false,
			true,
		]);
		for (const s of shown.slice(0, 4)) {
			expect(s.body).toBeNull();
			expect((await yes(s)).ok).toBe(false);
		}
		expect(shown.at(-1)?.queue_id).toBe(row.id);
		expect(await w.deps.db.select().from(sendApprovals)).toEqual([]);
	});

	test("oldest first, two hundred at the most", async () => {
		await reminders();
		const [row] = await queue(w);
		if (row === undefined) throw new Error("no row");
		await w.deps.db.insert(followUpQueue).values(
			Array.from({ length: 205 }, (_, i) => ({
				...row,
				id: randomUUID(),
				triggerId: "no_such_trigger",
				idempotencyKey: randomUUID(),
				createdAt: new Date(row.createdAt.getTime() + (205 - i) * 1000),
			})),
		);
		const shown = await listWaitingFollowUps(w.deps);
		expect(shown).toHaveLength(200);
		expect(shown[0]?.queue_id).toBe(row.id);
		const at = shown.map((s) => s.created_at.getTime());
		expect(at).toEqual([...at].sort((a, b) => a - b));
	});
});

describe("the yes", () => {
	// Catches: words or an address on the screen that are not those that go.
	test("what was shown is what goes, once; a second yes is an invalid transition", async () => {
		const [of] = await reminders();
		const shown = await one();
		expect(await yes(shown)).toEqual({
			ok: true,
			value: { queue_id: shown.queue_id },
		});
		expect(await listWaitingFollowUps(w.deps)).toEqual([]);
		const stands = await checksumDatabase(w.deps);
		expect(await yes(shown)).toMatchObject({
			ok: false,
			error: { code: "invalid_transition" },
		});
		expect(await checksumDatabase(w.deps)).toEqual(stands);
		await w.run();
		await w.run();
		expect(await outbox(w)).toMatchObject([
			{
				queueId: shown.queue_id,
				body: shown.body,
				toAddress: of?.phone,
				payloadHash: shown.payload_sha256,
			},
		]);
		expect(await outbox(w)).toHaveLength(1);
		expect(await w.deps.db.select().from(sendApprovals)).toMatchObject([
			{ state: "approved", payloadSha256: shown.payload_sha256 },
		]);
		expect(await auditRows(w.deps.db, "follow_up_send_approved")).toHaveLength(
			1,
		);
	});

	test("a yes after the no, or the no after a yes: one answer stands", async () => {
		const [a] = await reminders(2);
		const [first, second] = await listWaitingFollowUps(w.deps);
		if (first === undefined || second === undefined) throw new Error("two");
		await must(no(first));
		expect(await yes(first)).toMatchObject({
			ok: false,
			error: { code: "invalid_transition" },
		});
		await must(yes(second));
		expect(await no(second)).toMatchObject({
			ok: false,
			error: { code: "invalid_transition" },
		});
		await w.run();
		expect((await outbox(w)).map((m) => m.contactId)).toEqual([
			second.contact_id,
		]);
		expect(a?.contact_id).toBe(first.contact_id);
	});

	// Catches: any hash taken for this row's.
	test("another hash, another row's hash, or no such row: refused, nothing written", async () => {
		await reminders(2);
		const [first, second] = await listWaitingFollowUps(w.deps);
		const stands = await checksumDatabase(w.deps);
		for (const payload_sha256 of [
			"",
			"0".repeat(64),
			second?.payload_sha256 ?? "",
		])
			expect(
				await approveShownFollowUp(w.deps, {
					queue_id: first?.queue_id ?? "",
					payload_sha256,
				}),
			).toMatchObject({ ok: false, error: { code: "not_allowed" } });
		for (const shown_sha256 of [
			null,
			"",
			"0".repeat(64),
			second?.shown_sha256 ?? "",
		])
			expect(
				await declineShownFollowUp(w.deps, {
					queue_id: first?.queue_id ?? "",
					shown_sha256,
				}),
			).toMatchObject({ ok: false, error: { code: "not_allowed" } });
		for (const queue_id of ["not-an-id", "", randomUUID()]) {
			expect(
				await declineShownFollowUp(w.deps, { queue_id, shown_sha256: null }),
			).toMatchObject({ ok: false, error: { code: "not_found" } });
			expect(
				await approveShownFollowUp(w.deps, {
					queue_id,
					payload_sha256: first?.payload_sha256 ?? "",
				}),
			).toMatchObject({ ok: false, error: { code: "not_found" } });
		}
		expect(await checksumDatabase(w.deps)).toEqual(stands);
	});

	// Catches: "Approved" said of a message that can never go.
	test("after its last moment it is listed, not approvable, and never goes", async () => {
		await reminders();
		const shown = await one();
		w.deps.clock.set(new Date((shown.latest_at?.getTime() ?? 0) + 1000));
		expect(await one()).toMatchObject({ can_approve: false });
		const stands = await checksumDatabase(w.deps);
		expect(await yes(shown)).toMatchObject({
			ok: false,
			error: { code: "not_allowed" },
		});
		expect(await checksumDatabase(w.deps)).toEqual(stands);
		await w.run();
		expect(await outbox(w)).toEqual([]);
	});

	test("a yes lasts a day: not carried out by then, it waits for another", async () => {
		await reminders();
		await must(yes(await one()));
		expect(await listWaitingFollowUps(w.deps)).toEqual([]);
		w.advance(DAY + HOUR);
		await w.run();
		expect(await outbox(w)).toEqual([]);
		expect(await one()).toMatchObject({ can_approve: true });
	});
});
