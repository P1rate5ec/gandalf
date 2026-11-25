import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";
import { appointments, tasks } from "../../../src/db/schema.js";
import { decideGate } from "../../../src/domain/owner_agent/effects.js";
import { draftEstimate } from "../../../src/services/office/estimates.js";
import { draftInvoiceFromLines } from "../../../src/services/office/invoice_drafts.js";
import { OWNER_PAGE } from "../../../src/services/office/owner_words.js";
import { CRM_TOOLS } from "../../../src/tools/owner/crm_tools.js";
import { DESK_TOOLS } from "../../../src/tools/owner/desk_tools.js";
import { JOB_TOOLS } from "../../../src/tools/owner/job_tools.js";
import { OFFICE_TOOLS } from "../../../src/tools/owner/office_tools.js";
import { OUTBOX_TOOLS } from "../../../src/tools/owner/outbox_tools.js";
import {
	RESALE_PHOTO_TOOLS,
	RESALE_TOOLS,
} from "../../../src/tools/owner/resale_tools.js";
import { must } from "../follow_ups/support.js";
import { customer, ownerLine, TAXED } from "../office/support.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { type Bench, toolBench } from "./tool_bench.js";

/* Review L10 and the second half of L12: what the owner is asked says what the id stands for. */

let deps: TestDeps;
let bench: Bench;
async function open(config: object = TAXED) {
	deps = await createTestDeps(config as never);
	bench = await toolBench(deps);
	return customer(deps);
}
afterEach(async () => {
	await deps?.close();
});

describe("what an approval carries", () => {
	/* Their arguments hold the whole content already; the id in them is one of several facts. */
	const COMPLETE = new Set([
		"supplier_save",
		"price_book_set_item",
		"price_book_use_item",
	]);
	test.each(
		[
			...CRM_TOOLS,
			...DESK_TOOLS,
			...JOB_TOOLS,
			...OFFICE_TOOLS,
			...OUTBOX_TOOLS,
			...RESALE_TOOLS,
			...RESALE_PHOTO_TOOLS,
		]
			.filter((t) => !COMPLETE.has(t.name))
			.map((t) => [t.name, t] as const),
	)("%s reads the record an id names, if it can be gated", (_, tool) => {
		const { properties } = z.toJSONSchema(tool.args as z.ZodType, {
			io: "input",
		}) as { properties: Record<string, unknown> };
		const named = Object.keys(properties).some((p) => p.endsWith("_id"));
		/* The answers that make an act of it, where the effects depend on them. */
		const effects = tool.effects({
			reopen: true,
			action: "activate",
			step: "decline",
		} as never);
		if (named && decideGate(effects) !== "run")
			expect(typeof tool.record, tool.name).toBe("function");
	});
});

describe("an id-only act", () => {
	test("cancelling a visit names whose and when; one that moved meanwhile is refused", async () => {
		const who = await open();
		const [visit] = await deps.db
			.insert(appointments)
			.values({
				contactId: who.contact_id,
				resourceId: "crew",
				startsAt: new Date("2030-01-09T15:00:00Z"),
				endsAt: new Date("2030-01-09T16:00:00Z"),
				purpose: "Look at the deck",
			})
			.returning();
		const args = { appointment_id: visit?.id };
		expect(
			await bench.run("cancel_appointment", args, () =>
				deps.db
					.update(appointments)
					.set({ startsAt: new Date("2030-01-09T15:30:00Z") })
					.where(eq(appointments.id, visit?.id ?? "")),
			),
		).toMatchObject({ status: "refused", code: "changed" });
		expect(bench.asked()).toMatchObject({
			...args,
			recipient_name: "Pat Example",
			contact_id: who.contact_id,
			visit_starts_at: "2030-01-09T15:00:00.000Z",
			purpose: "Look at the deck",
		});
		expect((await deps.db.select().from(appointments))[0]?.status).toBe(
			"booked",
		);
	});

	test("closing an urgent task says what it is", async () => {
		const who = await open();
		const [task] = await deps.db
			.insert(tasks)
			.values({
				kind: "urgent",
				title: "Roof leaking",
				body: "Water through the ceiling",
				contactId: who.contact_id,
			})
			.returning();
		await bench.run("complete_urgent_task", { task_id: task?.id });
		expect(bench.asked()).toMatchObject({
			title: "Roof leaking",
			body: "Water through the ceiling",
			recipient_name: "Pat Example",
		});
	});

	test("no such record: refused, and the owner is not asked", async () => {
		await open();
		expect(
			await bench.run("cancel_appointment", {
				appointment_id: "00000000-0000-4000-8000-000000000999",
			}),
		).toMatchObject({ status: "refused", code: "not_found" });
		expect(bench.asked()).toBeNull();
	});

	test("an invoice in another currency is never read as CAD", async () => {
		const who = await open({
			...TAXED,
			locale: { ...TAXED.locale, currency: "EUR" },
		});
		const made = await must(
			draftInvoiceFromLines(
				deps,
				{
					contact_id: who.contact_id,
					job_id: "",
					kind: "other",
					title: "Call-out",
					lines: [ownerLine({ quantity: "1", amount: "100" })],
				},
				OWNER_PAGE,
			),
		);
		await bench.run("invoice_void", {
			invoice_id: made.invoice_id,
			number: made.number,
			total_minor: made.total_minor,
		});
		expect(bench.asked()).toMatchObject({
			currency: "EUR",
			total: "113.00 EUR",
			title: "Call-out",
			recipient_name: "Pat Example",
		});
		expect(JSON.stringify(bench.asked())).not.toMatch(/CAD|\$/);
		expect(bench.said()).toContain("113.00 EUR");
	});

	test("an estimate step whose stated total is not the stored one is refused", async () => {
		const who = await open();
		const made = await must(
			draftEstimate(
				deps,
				{
					...who,
					product_request_id: "",
					title: "Deck",
					notes: "",
					valid_until: "",
					lines: [ownerLine({ quantity: "1", amount: "1000" })],
				},
				OWNER_PAGE,
			),
		);
		const args = {
			estimate_id: made.estimate_id,
			number: made.number,
			version: 1,
			total_minor: made.total_minor,
			to: "approved",
		};
		expect(
			await bench.run("estimate_step", { ...args, total_minor: 1 }),
		).toMatchObject({ status: "refused", code: "changed" });
		expect(await bench.run("estimate_step", args)).toMatchObject({
			status: "ok",
		});
		expect(bench.asked()).toMatchObject({
			lines: ["Labour: 1 hour, $1,000.00 CAD"],
			total: "$1,130.00 CAD",
		});
		expect(bench.said()).toContain("total $1,130.00 CAD");
	});
});
