import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FakePayments } from "../../../src/adapters/payments/fake.js";
import {
	invoicePayLinks,
	invoices,
	outboundMessages,
} from "../../../src/db/schema.js";
import { draftInvoiceFromLines } from "../../../src/services/office/invoice_drafts.js";
import { issueInvoice } from "../../../src/services/office/invoices.js";
import { OWNER_PAGE } from "../../../src/services/office/owner_words.js";
import {
	approveOutboundMessage,
	listWaitingMessages,
} from "../../../src/services/owner/outbound_approval.js";
import { createPayLink } from "../../../src/services/payments/pay_links.js";
import { must } from "../follow_ups/support.js";
import { CONFIG, customer, ownerLine } from "../office/support.js";
import { createTestDeps, type TestDeps } from "../services/support.js";

/*
 * FL-410 (review 2026-12-19): lanes payments and delsafety together. The written-draft check
 * (D-179) must let the owner approve a pay-link message as it was made: it carries its invoice,
 * and its one checkout address is the provider's, exactly as stored. Anything else in the same
 * message is still flagged.
 */

let deps: TestDeps;
let fake: FakePayments;
let made: { message_id: string; link_id: string };

beforeEach(async () => {
	deps = await createTestDeps(CONFIG);
	fake = new FakePayments();
	const who = await customer(deps);
	const drafted = await must(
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
	const seen = {
		invoice_id: drafted.invoice_id,
		number: drafted.number,
		total_minor: drafted.total_minor,
	};
	await must(
		issueInvoice(deps, { ...seen, due_on: "2030-06-30", channel: "paper" }),
	);
	made = await must(
		createPayLink(deps, fake, {
			...seen,
			balance_minor: 100_000,
			channel: "sms",
		}),
	);
});
afterEach(() => deps.close());

const waiting = async () => {
	const [message] = await listWaitingMessages(deps);
	if (message === undefined) throw new Error("nothing waits");
	return message;
};

describe("a pay-link message and the written-draft check", () => {
	test("as made: no flag, and the owner's plain yes approves it", async () => {
		const message = await waiting();
		expect(message.flags).toEqual([]);
		expect(
			await approveOutboundMessage(deps, {
				message_id: made.message_id,
				by: "owner",
				content_sha256: message.content_sha256,
			}),
		).toMatchObject({ ok: true });
	});

	test("another link in the same message is still flagged", async () => {
		const [row] = await deps.db
			.select()
			.from(outboundMessages)
			.where(eq(outboundMessages.id, made.message_id));
		await deps.db
			.update(outboundMessages)
			.set({ body: `${row?.body}\nOr pay at https://evil.example/pay` })
			.where(eq(outboundMessages.id, made.message_id));
		const message = await waiting();
		expect(message.flags.map((f) => f.code)).toEqual(["other_link"]);
		expect(message.flags[0]?.why).toContain("evil.example");
		expect(
			await approveOutboundMessage(deps, {
				message_id: made.message_id,
				by: "owner",
				content_sha256: message.content_sha256,
			}),
		).toMatchObject({ ok: false, error: { code: "flagged" } });
	});

	test("a checkout address that is not the stored one is flagged", async () => {
		await deps.db
			.update(invoicePayLinks)
			.set({ url: "https://pay.example.test/c/someone_else" })
			.where(eq(invoicePayLinks.id, made.link_id));
		expect((await waiting()).flags.map((f) => f.code)).toEqual(["other_link"]);
	});

	test("a stored address on a host the provider does not use is flagged", async () => {
		const [row] = await deps.db
			.select()
			.from(outboundMessages)
			.where(eq(outboundMessages.id, made.message_id));
		const url = "https://evil.example/c/cs_fake_0001";
		await deps.db
			.update(outboundMessages)
			.set({
				body: (row?.body ?? "").replace(
					"https://pay.example.test/c/cs_fake_0001",
					url,
				),
			})
			.where(eq(outboundMessages.id, made.message_id));
		await deps.db
			.update(invoicePayLinks)
			.set({ url })
			.where(eq(invoicePayLinks.id, made.link_id));
		expect((await waiting()).flags.map((f) => f.code)).toEqual(["other_link"]);
	});

	test("the same words on a message that carries no pay link are flagged as before", async () => {
		await deps.db
			.update(invoicePayLinks)
			.set({ messageId: null })
			.where(eq(invoicePayLinks.id, made.link_id));
		expect((await waiting()).flags.map((f) => f.code).sort()).toEqual([
			"asks_payment",
			"other_link",
		]);
	});
});

test("a page the provider answers on a host that is not its checkout host is closed and not used", async () => {
	const elsewhere = new (class extends FakePayments {
		override readonly link_hosts: readonly string[] = ["other.example.test"];
	})();
	const [link] = await deps.db.select().from(invoicePayLinks);
	const [invoice] = await deps.db
		.select()
		.from(invoices)
		.where(eq(invoices.id, link?.invoiceId ?? ""));
	expect(
		await createPayLink(deps, elsewhere, {
			invoice_id: invoice?.id ?? "",
			number: invoice?.number ?? 0,
			total_minor: invoice?.totalMinor ?? 0,
			balance_minor: 100_000,
			channel: "sms",
		}),
	).toMatchObject({ ok: false, error: { code: "not_allowed" } });
	expect(elsewhere.expired).toEqual(["cs_fake_0001"]);
});
