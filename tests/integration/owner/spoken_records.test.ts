// An approval says whom and what it is about: the ids of its payload are read from the records.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	appointments,
	changeOrders,
	contacts,
	invoices,
	jobs,
	purchaseRequests,
	suppliers,
} from "../../../src/db/schema.js";
import { canonicalJson } from "../../../src/domain/owner_agent/canonical.js";
import { speakRequest } from "../../../src/domain/owner_agent/spoken.js";
import { speakContext } from "../../../src/services/owner/spoken_records.js";
import { createTestDeps, type TestDeps } from "../services/support.js";

const CONTACT = "00000000-0000-4000-8000-0000000000c1";
const JOB = "00000000-0000-4000-8000-0000000000c2";
const DOC = "00000000-0000-4000-8000-0000000000c3";
const NOBODY = "00000000-0000-4000-8000-0000000000ff";
let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps({
		business: { name: "Example" },
		locale: {
			timezone: "America/Toronto",
			default_country: "CA",
			currency: "CAD",
		},
	});
	await deps.db
		.insert(contacts)
		.values({ id: CONTACT, fullName: "Dana Fischer" });
	await deps.db
		.insert(jobs)
		.values({ id: JOB, contactId: CONTACT, serviceId: "cedar_deck" });
});
afterEach(() => deps.close());

const totals = {
	currency: "USD",
	subtotalMinor: 54805,
	taxStatus: "unknown",
	taxMinor: null,
	totalMinor: 54805,
};
const say = async (action: string, payload: object) => {
	const payload_text = canonicalJson(payload);
	return speakRequest(
		"office",
		{ action, summary: "do it", payload_text },
		await speakContext(deps, payload_text),
	);
};

describe("the records behind an approval", () => {
	test("a change order: the job's customer and the document's own currency", async () => {
		await deps.db
			.insert(changeOrders)
			.values({ id: DOC, jobId: JOB, title: "Extra stairs", ...totals });
		const said = await say("change_order_send", {
			change_order_id: DOC,
			number: 1,
			total_minor: 54805,
			channel: "email",
		});
		expect(said).toContain(
			'the change order "Extra stairs" on the cedar deck job for Dana Fischer',
		);
		expect(said).toContain("Total: 548.05 US dollars.");
		expect(said).toContain("Sent by: email.");
		expect(said).not.toContain(DOC);
	});
	test("an invoice, a request to a supplier and a visit", async () => {
		await deps.db.insert(invoices).values({
			id: DOC,
			contactId: CONTACT,
			kind: "final",
			title: "Deck",
			...totals,
		});
		expect(await say("invoice_void", { invoice_id: DOC })).toContain(
			'the final invoice "Deck" for Dana Fischer',
		);
		await deps.db.insert(suppliers).values({ id: DOC, name: "Maple Lumber" });
		await deps.db.insert(purchaseRequests).values({
			id: DOC,
			supplierId: DOC,
			items: "20 cedar boards\n4 posts",
			neededBy: "2030-01-08",
		});
		expect(
			await say("purchase_request_send", {
				purchase_request_id: DOC,
				channel: "sms",
			}),
		).toContain(
			"a request to Maple Lumber for 20 cedar boards / 4 posts, needed by Tuesday, January 8, 2030. Sent by: text message.",
		);
		await deps.db.insert(appointments).values({
			id: DOC,
			contactId: CONTACT,
			resourceId: "estimator-1",
			startsAt: new Date("2030-01-08T15:00:00Z"),
			endsAt: new Date("2030-01-08T16:00:00Z"),
		});
		expect(await say("cancel_appointment", { appointment_id: DOC })).toContain(
			"It is: Dana Fischer's visit on Tuesday, January 8, 2030 at 10:00 AM.",
		);
	});
	test.each([
		"contact_id",
		"lead_id",
		"job_id",
		"appointment_id",
		"estimate_id",
		"change_order_id",
		"invoice_id",
		"payment_id",
		"supplier_id",
		"purchase_request_id",
		"supplier_record_id",
		"delivery_id",
		"product_request_id",
		"item_id",
		"listing_id",
		"buy_lead_id",
		"sale_id",
		"queue_id",
		"campaign_id",
		"task_id",
		"call_id",
		"alert_id",
		"photo_id",
		"policy_id",
		"template_id",
		"proposal_id",
	])(
		"%s of nothing on file is said honestly and breaks nothing",
		async (key) => {
			const said = await say("some_tool", { [key]: NOBODY });
			expect(said).not.toContain(NOBODY);
			expect(said).toMatch(/on your page|not on file|no title/);
		},
	);
	test("a skill's hash of nothing on file", async () => {
		expect(
			await say("admit_skill", { content_sha256: "a".repeat(64) }),
		).toContain("on your page");
	});
});
