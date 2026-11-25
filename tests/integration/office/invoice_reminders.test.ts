import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { followUpSwitches, messageConsents } from "../../../src/db/schema.js";
import {
	approveSend,
	declineSend,
} from "../../../src/services/follow_ups/owner_offers.js";
import { setExtraSwitch } from "../../../src/services/follow_ups/owner_switches.js";
import { draftInvoiceFromLines } from "../../../src/services/office/invoice_drafts.js";
import {
	issueInvoice,
	recordPayment,
	setInvoiceDisputed,
} from "../../../src/services/office/invoices.js";
import { OWNER_PAGE } from "../../../src/services/office/owner_words.js";
import {
	approved,
	contactWith,
	createWorld,
	DAY,
	must,
	queue,
	sentFor,
	type World,
} from "../follow_ups/support.js";
import { CONFIG, ownerLine } from "./support.js";

/*
 * Invoice reminders (EXTRA_ITEMS, outside the 30): off until the owner's own switch, his
 * days and his number of reminders are set, and each one waits for his yes.
 */

let w: World;
afterEach(async () => {
	await w?.close();
});

const CAPS = { caps: { invoice_due: { max_sends_per_trigger: 2 } } };
const DAYS = { invoice_reminder_days: [0, 7] };

/** An issued invoice of 850.00, due on 2026-11-20 by the test clock's own day plus four. */
async function world(
	settings: Record<string, unknown> = { ...CAPS, ...DAYS },
): Promise<{ invoice_id: string; contact_id: string }> {
	w = await createWorld(settings, CONFIG);
	const person = await contactWith(w, "service");
	const made = await must(
		draftInvoiceFromLines(
			w.deps,
			{
				contact_id: person.id,
				job_id: "",
				kind: "other",
				title: "Deck",
				lines: [ownerLine()],
			},
			OWNER_PAGE,
		),
	);
	const today = w.now().toISOString().slice(0, 10);
	await must(
		issueInvoice(w.deps, {
			invoice_id: made.invoice_id,
			total_minor: made.total_minor,
			due_on: today,
			channel: "paper",
		}),
	);
	await approved(w, "invoice_due");
	return { invoice_id: made.invoice_id, contact_id: person.id };
}
const turnOn = () =>
	must(setExtraSwitch(w.deps, { item_id: "invoice_reminders", enabled: true }));

describe("invoice reminders", () => {
	test("off by default: no row is made until the owner's own switch is on", async () => {
		await world();
		await w.run();
		expect(await queue(w)).toEqual([]);
		expect(
			await w.deps.db
				.select()
				.from(followUpSwitches)
				.where(
					eq(
						followUpSwitches.switchKey,
						"automations.x_invoice_reminders.enabled",
					),
				),
		).toEqual([]);
	});

	test("waits for the owner's yes, then one reminder states what is open, and asks for no card", async () => {
		await world();
		await turnOn();
		await w.run();
		const [row] = await queue(w);
		expect(row).toMatchObject({
			triggerId: "invoice_due",
			state: "pending_approval",
		});
		expect(await sentFor(w, "invoice_due")).toEqual([]);
		await must(approveSend(w.deps, { queue_id: row?.id ?? "" }));
		await w.run();
		await w.run();
		const sent = await sentFor(w, "invoice_due");
		expect(sent).toHaveLength(1);
		expect(sent[0]?.body).toContain("invoice 1, $850.00 CAD is open");
		expect(sent[0]?.body).not.toMatch(/card|pay here|https?:/i);
		/* The second day makes a second reminder, asked again. */
		w.advance(7 * DAY);
		await w.run();
		expect((await queue(w)).map((r) => r.state).sort()).toEqual([
			"pending_approval",
			"sent",
		]);
	});

	test("without the number of reminders per invoice, nothing is ever asked or sent", async () => {
		await world(DAYS);
		await turnOn();
		await w.run();
		expect(
			(await queue(w)).filter((r) => r.state === "pending_approval"),
		).toEqual([]);
		expect(await sentFor(w, "invoice_due")).toEqual([]);
	});

	test("without the days, nothing is due", async () => {
		await world(CAPS);
		await turnOn();
		await w.run();
		expect(await queue(w)).toEqual([]);
	});

	test("a payment after the yes changes the words, so the yes no longer covers it; a paid or disputed one never goes", async () => {
		const { invoice_id } = await world();
		await turnOn();
		await w.run();
		const [row] = await queue(w);
		const id = row?.id ?? "";
		await must(approveSend(w.deps, { queue_id: id }));
		await must(
			recordPayment(w.deps, {
				invoice_id,
				amount: "100",
				method: "cheque",
				received_on: w.now().toISOString().slice(0, 10),
			}),
		);
		await w.run();
		expect(await sentFor(w, "invoice_due")).toEqual([]);
		expect((await queue(w))[0]?.state).toBe("pending_approval");
		await must(setInvoiceDisputed(w.deps, { invoice_id, disputed: true }));
		expect(await approveSend(w.deps, { queue_id: id })).toMatchObject({
			ok: false,
			error: { message: "The invoice is no longer owed." },
		});
		await w.run();
		expect(await sentFor(w, "invoice_due")).toEqual([]);
	});

	test("declined: it never goes", async () => {
		await world();
		await turnOn();
		await w.run();
		const [row] = await queue(w);
		await must(declineSend(w.deps, { queue_id: row?.id ?? "" }));
		await w.run();
		expect(await sentFor(w, "invoice_due")).toEqual([]);
	});

	test("without consent to service messages it is never asked or sent", async () => {
		await world();
		await w.deps.db.delete(messageConsents);
		await turnOn();
		await w.run();
		expect(await sentFor(w, "invoice_due")).toEqual([]);
		expect(
			(await queue(w)).filter((r) => r.state === "pending_approval"),
		).toEqual([]);
	});
});
