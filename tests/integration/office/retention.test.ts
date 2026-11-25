import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	contacts,
	deliveries,
	estimates,
	invoices,
	jobPhotos,
	officeLines,
	outboundMessages,
	payments,
	purchaseRequests,
	supplierRecords,
	suppliers,
} from "../../../src/db/schema.js";
import { planDelivery } from "../../../src/services/office/deliveries.js";
import {
	draftEstimate,
	openJobFromEstimate,
	sendEstimate,
	stepEstimate,
} from "../../../src/services/office/estimates.js";
import { draftDeposit } from "../../../src/services/office/invoice_drafts.js";
import {
	issueInvoice,
	recordPayment,
} from "../../../src/services/office/invoices.js";
import { OWNER_PAGE } from "../../../src/services/office/owner_words.js";
import {
	draftPurchaseRequest,
	sendPurchaseRequest,
} from "../../../src/services/office/purchases.js";
import { recordSupplierWords } from "../../../src/services/office/supplier_words.js";
import { saveSupplier } from "../../../src/services/office/suppliers.js";
import { deleteContactData } from "../../../src/services/retention.js";
import { purgeExpiredPersonalData } from "../../../src/services/retention_age.js";
import { DAY, must } from "../follow_ups/support.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { CONFIG, customer, ownerLine } from "./support.js";

/* R-21 for the back office: an erase blanks what was said and keeps the books. */

const SECRET = "Quentin Privately of 9 Hidden Lane";
let deps: TestDeps;
let contact_id: string;
let supplier_id: string;
let job_id: string;

beforeEach(async () => {
	deps = await createTestDeps(CONFIG);
	const who = await customer(deps, { fullName: "Quentin Privately" });
	contact_id = who.contact_id;
	const made = await must(
		draftEstimate(
			deps,
			{
				...who,
				product_request_id: "",
				title: `Deck for ${SECRET}`,
				notes: SECRET,
				valid_until: "",
				lines: [
					ownerLine({ quantity: "1", amount: "1000", description: SECRET }),
				],
			},
			OWNER_PAGE,
		),
	);
	const seen = {
		estimate_id: made.estimate_id,
		version: 1,
		total_minor: made.total_minor,
	};
	await must(stepEstimate(deps, { ...seen, to: "approved" }));
	await must(sendEstimate(deps, { ...seen, channel: "paper" }));
	await must(stepEstimate(deps, { ...seen, to: "accepted" }));
	job_id = (
		await must(openJobFromEstimate(deps, { estimate_id: made.estimate_id }))
	).job_id;
	const deposit = await must(
		draftDeposit(
			deps,
			{
				estimate_id: made.estimate_id,
				amount: "300",
				percent: "",
				owner_words: "",
			},
			OWNER_PAGE,
		),
	);
	await must(
		issueInvoice(deps, {
			invoice_id: deposit.invoice_id,
			total_minor: deposit.total_minor,
			due_on: "2030-02-01",
			channel: "paper",
		}),
	);
	await must(
		recordPayment(deps, {
			invoice_id: deposit.invoice_id,
			amount: "300",
			method: "cheque",
			received_on: "2030-01-07",
		}),
	);
	supplier_id = (
		await must(
			saveSupplier(deps, {
				supplier_id: "",
				name: "Example Lumber",
				contact_id: "",
				phone: "",
				email: "desk@lumber.test",
				notes: "",
				active: true,
			}),
		)
	).supplier_id;
	const base = { supplier_id, job_id, purchase_request_id: "", items: SECRET };
	const request = await must(
		draftPurchaseRequest(deps, { ...base, needed_by: "" }),
	);
	await must(sendPurchaseRequest(deps, { ...request, channel: "email" }));
	await must(
		planDelivery(deps, {
			...base,
			day: "2030-02-01",
			from: "08:00",
			to: "09:00",
		}),
	);
	await must(
		recordSupplierWords(
			deps,
			{
				...base,
				call_task_id: "",
				kind: "backorder",
				said: SECRET,
				amount: "",
			},
			OWNER_PAGE,
		),
	);
	await deps.db.insert(jobPhotos).values({
		jobId: job_id,
		fileName: `${"a".repeat(32)}.png`,
		mediaType: "image/png",
		bytes: 20,
		contentSha256: "b".repeat(64),
		caption: SECRET,
		stage: "before",
		createdAt: deps.clock.now(),
	});
});
afterEach(async () => {
	await deps.close();
});

/** Every row of the office, as text. */
async function everything(): Promise<string> {
	const out: unknown[] = [];
	for (const table of [
		outboundMessages,
		estimates,
		invoices,
		officeLines,
		supplierRecords,
		purchaseRequests,
		deliveries,
		jobPhotos,
	])
		out.push(await deps.db.select().from(table));
	return JSON.stringify(out);
}

describe("erasing a customer", () => {
	test("reaches every free text of the office and takes the photo out of view; the amounts and the payment stay", async () => {
		expect(await everything()).toContain("Quentin");
		await must(deleteContactData(deps, contact_id, "admin"));
		const after = await everything();
		for (const word of ["Quentin", "Hidden Lane"])
			expect(after).not.toContain(word);
		for (const message of await deps.db.select().from(outboundMessages))
			expect(message.status).toBe("cancelled");
		const [photo] = await deps.db.select().from(jobPhotos);
		expect(photo?.removedAt).not.toBeNull();
		const [invoice] = await deps.db.select().from(invoices);
		expect(invoice).toMatchObject({ totalMinor: 30000, paidMinor: 30000 });
		expect(await deps.db.select().from(payments)).toHaveLength(1);
		/* The supplier is another party: nothing of theirs goes with the customer. */
		const [supplier] = await deps.db.select().from(suppliers);
		expect(supplier?.name).toBe("Example Lumber");
	});

	test("a supplier that is a contact is erased with it", async () => {
		await must(
			saveSupplier(deps, {
				supplier_id,
				name: "Quentin Privately",
				contact_id,
				phone: "+14165550142",
				email: "q@example.test",
				notes: SECRET,
				active: true,
			}),
		);
		await must(deleteContactData(deps, contact_id, "admin"));
		const [row] = await deps.db
			.select()
			.from(suppliers)
			.where(eq(suppliers.id, supplier_id));
		expect(row).toMatchObject({
			phoneE164: null,
			email: null,
			notes: null,
			isActive: false,
		});
		expect(row?.name).not.toContain("Quentin");
	});
});

describe("the age purge", () => {
	const erased = async () =>
		(
			await deps.db
				.select({ at: contacts.deletedAt })
				.from(contacts)
				.where(eq(contacts.id, contact_id))
		)[0]?.at !== null;

	test("keeps a customer whose invoice is still owed, however old", async () => {
		await deps.db.update(invoices).set({ state: "issued", paidMinor: 0 });
		deps.clock.advance(4000 * DAY);
		await purgeExpiredPersonalData(deps, deps.clock.now());
		expect(await erased()).toBe(false);
	});

	test("a supplier record on no job is expired by age once decided, an open flag is not", async () => {
		const base = {
			supplier_id,
			job_id: "",
			purchase_request_id: "",
			call_task_id: "",
			amount: "",
		};
		await must(
			recordSupplierWords(
				deps,
				{ ...base, kind: "note", said: "An old note" },
				OWNER_PAGE,
			),
		);
		await must(
			recordSupplierWords(
				deps,
				{ ...base, kind: "backorder", said: "Still waiting" },
				OWNER_PAGE,
			),
		);
		deps.clock.advance(4000 * DAY);
		await purgeExpiredPersonalData(deps, deps.clock.now());
		const said = (await deps.db.select().from(supplierRecords)).map(
			(r) => r.said,
		);
		expect(said).not.toContain("An old note");
		expect(said).toContain("Still waiting");
	});
});
