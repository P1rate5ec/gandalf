import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	invoices,
	leads,
	outboundApprovals,
	outboundMessages,
	quoteSentEvents,
} from "../../../src/db/schema.js";
import { getEstimate } from "../../../src/services/office/estimate_views.js";
import {
	draftEstimate,
	reviseEstimate,
	sendEstimate,
	stepEstimate,
} from "../../../src/services/office/estimates.js";
import { draftInvoiceFromLines } from "../../../src/services/office/invoice_drafts.js";
import {
	getInvoice,
	issueInvoice,
	recordPayment,
	voidInvoice,
} from "../../../src/services/office/invoices.js";
import { moneyView } from "../../../src/services/office/money.js";
import { OWNER_PAGE } from "../../../src/services/office/owner_words.js";
import {
	draftPurchaseRequest,
	listPurchaseRequests,
	sendPurchaseRequest,
} from "../../../src/services/office/purchases.js";
import { saveSupplier } from "../../../src/services/office/suppliers.js";
import {
	approveOutboundMessage,
	dropOutboundMessage,
	listWaitingMessages,
} from "../../../src/services/owner/outbound_approval.js";
import { deleteContactData } from "../../../src/services/retention.js";
import { must } from "../follow_ups/support.js";
import { type Bench, toolBench } from "../owner/tool_bench.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { customer, ownerLine, releaseAll, TAXED } from "./support.js";

/* Review H1 and M1: nothing of the office counts as sent before the owner's release of its words. */

let deps: TestDeps;
let who: { contact_id: string; lead_id: string };
let bench: Bench;
beforeEach(async () => {
	deps = await createTestDeps(TAXED);
	who = await customer(deps);
	bench = await toolBench(deps);
});
afterEach(async () => {
	await deps.close();
});

async function estimate(channel: "sms" | "email" | null = "email") {
	const made = await must(
		draftEstimate(
			deps,
			{
				...who,
				product_request_id: "",
				title: "Deck",
				notes: "",
				valid_until: "2030-01-31",
				lines: [ownerLine({ quantity: "1", amount: "1000" })],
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
	if (channel !== null) await must(sendEstimate(deps, { ...seen, channel }));
	return { ...seen, number: made.number };
}
async function invoice() {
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
	await must(
		issueInvoice(deps, {
			invoice_id: made.invoice_id,
			total_minor: made.total_minor,
			due_on: "2030-01-20",
			channel: "email",
		}),
	);
	return made;
}
const waitingId = async () =>
	(await listWaitingMessages(deps))[0]?.id ?? "none waits";
const messages = () => deps.db.select().from(outboundMessages);

describe("an estimate by message", () => {
	test("waits: no quote_sent, the lead not quoted, not out; the release does all three", async () => {
		const seen = await estimate();
		expect(await messages()).toMatchObject([{ status: "pending_approval" }]);
		expect(await deps.db.select().from(outboundApprovals)).toEqual([]);
		expect(await deps.db.select().from(quoteSentEvents)).toEqual([]);
		expect((await deps.db.select().from(leads))[0]?.status).toBe("new");
		expect(await getEstimate(deps, seen.estimate_id)).toMatchObject({
			state: "awaiting_release",
			sent_at: null,
		});
		expect((await moneyView(deps)).currencies).toEqual([]);
		expect(await stepEstimate(deps, { ...seen, to: "accepted" })).toMatchObject(
			{ ok: false, error: { code: "invalid_transition" } },
		);
		expect(
			await sendEstimate(deps, { ...seen, channel: "email" }),
		).toMatchObject({ ok: false, error: { code: "invalid_transition" } });
		await releaseAll(deps);
		expect(await messages()).toMatchObject([{ status: "approved" }]);
		expect(await deps.db.select().from(outboundApprovals)).toHaveLength(1);
		expect(await deps.db.select().from(quoteSentEvents)).toMatchObject([
			{ leadId: who.lead_id, channel: "email" },
		]);
		expect((await deps.db.select().from(leads))[0]?.status).toBe("quoted");
		expect(await getEstimate(deps, seen.estimate_id)).toMatchObject({
			state: "sent",
		});
	});

	test("a new version or closing it takes the waiting message back", async () => {
		const seen = await estimate();
		const old = await waitingId();
		await must(
			reviseEstimate(
				deps,
				{
					estimate_id: seen.estimate_id,
					title: "Deck",
					notes: "",
					valid_until: "",
					lines: [ownerLine({ quantity: "2", amount: "1000" })],
					reopen: true,
				},
				OWNER_PAGE,
			),
		);
		expect(await messages()).toMatchObject([{ status: "cancelled" }]);
		expect(
			await approveOutboundMessage(deps, { message_id: old, by: "owner" }),
		).toMatchObject({ ok: false, error: { code: "not_waiting" } });
		const second = await estimate();
		await must(stepEstimate(deps, { ...second, to: "expired" }));
		expect(await listWaitingMessages(deps)).toEqual([]);
		expect(await deps.db.select().from(quoteSentEvents)).toEqual([]);
	});

	test("past its last day the release is refused, and nothing is written", async () => {
		const seen = await estimate();
		deps.clock.advance(40 * 86_400_000);
		expect(
			await approveOutboundMessage(deps, {
				message_id: await waitingId(),
				by: "owner",
			}),
		).toMatchObject({ ok: false, error: { code: "document_refused" } });
		expect(await deps.db.select().from(outboundApprovals)).toEqual([]);
		expect(await deps.db.select().from(quoteSentEvents)).toEqual([]);
		expect(await getEstimate(deps, seen.estimate_id)).toMatchObject({
			state: "awaiting_release",
		});
	});

	test("dropped, it is approved again and can go in anew", async () => {
		const seen = await estimate();
		await must(
			dropOutboundMessage(deps, { message_id: await waitingId(), by: "owner" }),
		);
		expect(await getEstimate(deps, seen.estimate_id)).toMatchObject({
			state: "approved",
		});
		await must(sendEstimate(deps, { ...seen, channel: "sms" }));
		expect((await messages()).map((m) => m.status).sort()).toEqual([
			"cancelled",
			"pending_approval",
		]);
		await releaseAll(deps);
		expect(await getEstimate(deps, seen.estimate_id)).toMatchObject({
			state: "sent",
		});
	});

	test("the owner's record that they sent it themselves counts at once, and no message stays", async () => {
		const seen = await estimate("email");
		const args = {
			document: "estimate",
			document_id: seen.estimate_id,
			number: seen.number,
			version: 1,
			total_minor: seen.total_minor,
			due_on: "",
			channel: "email",
		};
		expect(bench.gate("document_sent_myself", args)).toBe("approve");
		expect(await bench.bare("document_sent_myself", args)).toMatchObject({
			status: "refused",
			code: "needs_approval",
		});
		expect(await bench.run("document_sent_myself", args)).toMatchObject({
			status: "ok",
			data: { state: "sent", message_id: null },
		});
		expect(await listWaitingMessages(deps)).toEqual([]);
		expect(await deps.db.select().from(quoteSentEvents)).toHaveLength(1);
	});
});

describe("an invoice by message", () => {
	test("is owed, counted and reminded of only from its release", async () => {
		const made = await invoice();
		expect(await getInvoice(deps, made.invoice_id)).toMatchObject({
			state: "awaiting_release",
			issued_at: null,
			due_minor: 0,
		});
		expect(
			await recordPayment(deps, {
				invoice_id: made.invoice_id,
				amount: "10",
				method: "cash",
				received_on: "2030-01-07",
			}),
		).toMatchObject({ ok: false, error: { code: "invalid_transition" } });
		await releaseAll(deps);
		expect(await getInvoice(deps, made.invoice_id)).toMatchObject({
			state: "issued",
			due_minor: 11_300,
			due_on: "2030-01-20",
		});
	});

	test("its due day over, the release is refused; void takes the message back", async () => {
		const made = await invoice();
		deps.clock.advance(20 * 86_400_000);
		expect(
			await approveOutboundMessage(deps, {
				message_id: await waitingId(),
				by: "owner",
			}),
		).toMatchObject({ ok: false, error: { code: "document_refused" } });
		await must(
			voidInvoice(deps, {
				invoice_id: made.invoice_id,
				total_minor: made.total_minor,
			}),
		);
		expect(await listWaitingMessages(deps)).toEqual([]);
	});

	test("erasing the contact cancels what waits; nothing is left to release", async () => {
		const made = await invoice();
		await estimate();
		await deleteContactData(deps, who.contact_id, "owner");
		expect((await messages()).map((m) => m.status)).toEqual([
			"cancelled",
			"cancelled",
		]);
		const [row] = await deps.db
			.select()
			.from(invoices)
			.where(eq(invoices.id, made.invoice_id));
		expect(row?.state).toBe("draft");
	});
});

describe("released in conversation", () => {
	test("the owner is asked for the recipient, the address, the channel, the whole text and its hash", async () => {
		await estimate();
		const [row] = await messages();
		const message_id = row?.id ?? "";
		const listed = await bench.run("outgoing_list");
		expect(listed.data).toMatchObject({
			messages: [{ message_id, channel: "email", template: "estimate" }],
		});
		expect(JSON.stringify(listed)).not.toContain("pat@example.test");
		expect(bench.gate("outgoing_release", { message_id })).toBe("approve");
		expect(await bench.bare("outgoing_release", { message_id })).toMatchObject({
			status: "refused",
			code: "needs_approval",
		});
		expect(await bench.run("outgoing_release", { message_id })).toMatchObject({
			status: "ok",
		});
		expect(bench.asked()).toMatchObject({
			message_id,
			recipient_name: "Pat Example",
			channel: "email",
			to_address: "pat@example.test",
			body: row?.body,
			content_sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
		});
		expect(await messages()).toMatchObject([{ status: "approved" }]);
	});

	test.each([
		["its words", { body: "Other words" }],
		["its address", { toAddress: "other@example.test" }],
	])(
		"%s changed after the yes: refused, and nothing is released",
		async (_, set) => {
			await estimate();
			const message_id = await waitingId();
			expect(
				await bench.run("outgoing_release", { message_id }, () =>
					deps.db.update(outboundMessages).set(set),
				),
			).toMatchObject({ status: "refused", code: "changed" });
			expect(await messages()).toMatchObject([{ status: "pending_approval" }]);
			expect(await deps.db.select().from(quoteSentEvents)).toEqual([]);
		},
	);

	test("no such message, or one no longer waiting, is refused without asking", async () => {
		await estimate();
		const message_id = await waitingId();
		await releaseAll(deps);
		expect(await bench.run("outgoing_release", { message_id })).toMatchObject({
			status: "refused",
			code: "not_found",
		});
	});

	test("putting one in the outbox names the recipient, the address and the total in its currency", async () => {
		const seen = await estimate(null);
		const args = { ...seen, channel: "email" };
		expect(await bench.run("estimate_send", args)).toMatchObject({
			status: "ok",
			data: { state: "awaiting_release" },
		});
		expect(bench.asked()).toMatchObject({
			recipient_name: "Pat Example",
			to_address: "pat@example.test",
			total: "$1,130.00 CAD",
		});
		expect(
			await bench.run("estimate_send", { ...args, channel: "paper" }),
		).toMatchObject({ status: "refused", code: "invalid_arguments" });
	});
});

test("a purchase request counts as sent from its release; the supplier is named", async () => {
	const { supplier_id } = await must(
		saveSupplier(deps, {
			supplier_id: "",
			name: "Example Lumber",
			contact_id: "",
			phone: "",
			email: "desk@lumber.test",
			notes: "",
			active: true,
		}),
	);
	const made = await must(
		draftPurchaseRequest(deps, {
			supplier_id,
			job_id: "",
			items: "20 boards",
			needed_by: "",
		}),
	);
	await must(sendPurchaseRequest(deps, { ...made, channel: "email" }));
	expect(await listPurchaseRequests(deps)).toMatchObject([
		{ state: "awaiting_release", sent_at: null },
	]);
	await bench.run("outgoing_release", { message_id: await waitingId() });
	expect(bench.asked()).toMatchObject({
		recipient_name: "Example Lumber",
		to_address: "desk@lumber.test",
	});
	expect(await listPurchaseRequests(deps)).toMatchObject([{ state: "sent" }]);
});
