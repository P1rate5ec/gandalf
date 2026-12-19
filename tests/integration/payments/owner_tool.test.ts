import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FakePayments } from "../../../src/adapters/payments/fake.js";
import { invoicePayLinks, outboundMessages } from "../../../src/db/schema.js";
import { draftInvoiceFromLines } from "../../../src/services/office/invoice_drafts.js";
import { issueInvoice } from "../../../src/services/office/invoices.js";
import { OWNER_PAGE } from "../../../src/services/office/owner_words.js";
import { must } from "../follow_ups/support.js";
import { CONFIG, customer, ownerLine } from "../office/support.js";
import { toolBench } from "../owner/tool_bench.js";
import { createTestDeps, type TestDeps } from "../services/support.js";

// FL-370: the owner's agent may ask for a pay link only through a typed tool, behind his yes.
let deps: TestDeps;
let args: {
	invoice_id: string;
	number: number;
	total_minor: number;
	balance_minor: number;
	channel: "sms";
};

beforeEach(async () => {
	deps = await createTestDeps(CONFIG);
	const who = await customer(deps);
	const made = await must(
		draftInvoiceFromLines(
			deps,
			{
				contact_id: who.contact_id,
				job_id: "",
				kind: "other",
				title: "Deck repair",
				lines: [ownerLine({ quantity: "1", amount: "1000" })],
			},
			OWNER_PAGE,
		),
	);
	await must(
		issueInvoice(deps, {
			invoice_id: made.invoice_id,
			number: made.number,
			total_minor: made.total_minor,
			due_on: "2030-06-30",
			channel: "paper",
		}),
	);
	args = {
		invoice_id: made.invoice_id,
		number: made.number,
		total_minor: made.total_minor,
		balance_minor: made.total_minor,
		channel: "sms",
	};
});
afterEach(() => deps.close());

describe("invoice_pay_link (owner tool)", () => {
	test("needs the owner's yes; then one page for what is owed and one message waiting for release", async () => {
		const fake = new FakePayments();
		const bench = await toolBench(deps, { payments: fake });
		expect(bench.gate("invoice_pay_link", args)).toBe("approve");
		expect((await bench.bare("invoice_pay_link", args)).status).not.toBe("ok");
		expect(fake.created).toEqual([]);
		const done = await bench.run("invoice_pay_link", args);
		expect(done).toMatchObject({
			status: "ok",
			data: { amount_minor: 100_000, currency: "CAD" },
		});
		expect(bench.said()).toMatch(/pay link for invoice \d+/);
		expect(fake.created).toHaveLength(1);
		const messages = await deps.db.select().from(outboundMessages);
		expect(messages.map((m) => m.status)).toEqual(["pending_approval"]);
	});

	test("refused: no provider set up, a stale balance, a card in the arguments; nothing is made", async () => {
		const off = await toolBench(deps);
		expect(await off.run("invoice_pay_link", args)).toMatchObject({
			status: "refused",
			code: "not_allowed",
		});
		const fake = new FakePayments();
		const bench = await toolBench(deps, { payments: fake });
		expect(
			await bench.run("invoice_pay_link", { ...args, balance_minor: 5 }),
		).toMatchObject({ status: "refused" });
		expect(
			bench.gate("invoice_pay_link", { ...args, card_number: "4242" }),
		).not.toBe("approve");
		expect(fake.created).toEqual([]);
		expect(await deps.db.select().from(invoicePayLinks)).toEqual([]);
	});
});
