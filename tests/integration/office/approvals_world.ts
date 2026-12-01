import { randomUUID } from "node:crypto";
import {
	ownerAgentApprovals,
	ownerAgentRuns,
	productRequests,
	products,
} from "../../../src/db/schema.js";
import {
	addAnnouncement,
	prepareCampaignRun,
} from "../../../src/services/follow_ups/owner_campaigns.js";
import { setExtraSwitch } from "../../../src/services/follow_ups/owner_switches.js";
import type { MessagePort } from "../../../src/services/office/approvals_types.js";
import { draftInvoiceFromLines } from "../../../src/services/office/invoice_drafts.js";
import { issueInvoice } from "../../../src/services/office/invoices.js";
import { OWNER_PAGE } from "../../../src/services/office/owner_words.js";
import {
	approveOutboundMessage,
	changeWaitingWords,
	dropOutboundMessage,
	listWaitingMessages,
} from "../../../src/services/owner/outbound_approval.js";
import { proposeFact } from "../../../src/services/owner_day/facts.js";
import {
	approved,
	completedJob,
	contactWith,
	createWorld,
	must,
	on,
	queue,
	type World,
} from "../follow_ups/support.js";
import { ownerLine, TAXED, taskSaying } from "./support.js";

/*
 * One of each thing that waits for the owner's yes, made the way the product makes it where a
 * service exists. Every name, number and address is made up.
 */

export const approvalsWorld = (): Promise<World> =>
	createWorld(
		{
			caps: { invoice_due: { max_sends_per_trigger: 2 } },
			invoice_reminder_days: [0, 7],
		},
		TAXED,
	);

/** What src/cli/admin_server.ts injects: `by` is set here, never from what is given. */
export const realPort = (w: World): MessagePort => ({
	list: () => listWaitingMessages(w.deps),
	approve: (input) => approveOutboundMessage(w.deps, { ...input, by: "owner" }),
	drop: (input) => dropOutboundMessage(w.deps, { ...input, by: "owner" }),
	change: (input) => changeWaitingWords(w.deps, { ...input, by: "owner" }),
});

/** A reminder about money that waits for a yes. */
export async function waitingReminder(
	w: World,
): Promise<{ queue_id: string; phone: string; invoice_id: string }> {
	const person = await contactWith(w, "service", { fullName: "Robin Payer" });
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
	await must(
		issueInvoice(w.deps, {
			invoice_id: made.invoice_id,
			total_minor: made.total_minor,
			due_on: w.now().toISOString().slice(0, 10),
			channel: "paper",
		}),
	);
	await approved(w, "invoice_due");
	await must(
		setExtraSwitch(w.deps, { item_id: "invoice_reminders", enabled: true }),
	);
	await w.run();
	const row = (await queue(w)).find((r) => r.contactId === person.id);
	if (row?.state !== "pending_approval") throw new Error("no reminder waits");
	return {
		queue_id: row.id,
		phone: person.phone,
		invoice_id: made.invoice_id,
	};
}

/** An announcement to two people that waits for a yes. */
export async function waitingCampaign(
	w: World,
	subject = "cedar fencing",
	fullName = "Casey Audience",
): Promise<string> {
	await approved(w, "announcement_run");
	for (const name of [fullName, "Drew Audience"]) {
		const person = await contactWith(w, "marketing", { fullName: name });
		await completedJob(w, person.id);
	}
	await on(w, 25);
	const { announcement_id } = await must(addAnnouncement(w.deps, { subject }));
	const { run_id } = await must(
		prepareCampaignRun(w.deps, {
			trigger_id: "announcement_run",
			announcement_id,
		}),
	);
	return run_id;
}

export async function buyerRequest(
	w: World,
	over: Partial<typeof productRequests.$inferInsert> & { name?: string } = {},
): Promise<string> {
	const { name = "Cedar Panel", ...rest } = over;
	const productId = randomUUID();
	await w.deps.db
		.insert(products)
		.values({ id: productId, sku: `SKU-${productId}`, name });
	const id = randomUUID();
	await w.deps.db.insert(productRequests).values({
		id,
		productId,
		quantity: 2,
		kind: "hold",
		createdAt: w.now(),
		updatedAt: w.now(),
		...rest,
	});
	return id;
}

export async function proposedFact(
	w: World,
	words = "We are open on Mondays",
): Promise<string> {
	const { proposal_id } = await must(
		proposeFact(w.deps, {
			path: "business.name",
			value: "Example Build Co",
			words,
			source: "assistant",
		}),
	);
	return proposal_id;
}

/** A line of the owner's assistant, as its own process writes it. */
export async function assistantLine(
	w: World,
	over: Partial<typeof ownerAgentApprovals.$inferInsert> = {},
): Promise<string> {
	const task_id = await taskSaying(w.deps, "Something");
	const run_id = randomUUID();
	const createdAt = w.now();
	await w.deps.db.insert(ownerAgentRuns).values({
		id: run_id,
		taskId: task_id,
		title: "Something",
		brief: "Something",
		createdAt,
	});
	const id = randomUUID();
	await w.deps.db.insert(ownerAgentApprovals).values({
		id,
		taskId: task_id,
		runId: run_id,
		toolCallId: "call-1",
		action: "computer_task",
		payloadText: "{}",
		payloadHash: "0".repeat(16),
		payloadSha256: "0".repeat(64),
		summary: "Open the calendar",
		requestedById: `agent:${run_id}`,
		createdAt,
		expiresAt: new Date(createdAt.getTime() + 15 * 60_000),
		...over,
	});
	return id;
}
