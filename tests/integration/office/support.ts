import { randomUUID } from "node:crypto";
import { contacts, leads, ownerAgentTasks } from "../../../src/db/schema.js";
import { decideGate } from "../../../src/domain/owner_agent/effects.js";
import type { ServiceDeps } from "../../../src/services/deps.js";
import type { LineInput } from "../../../src/services/office/lines.js";
import { savePriceBookItem } from "../../../src/services/office/price_book.js";
import {
	approveOutboundMessage,
	listWaitingMessages,
} from "../../../src/services/owner/outbound_approval.js";
import { OFFICE_TOOLS } from "../../../src/tools/owner/office_tools.js";
import type {
	OwnerToolContext,
	OwnerToolResult,
} from "../../../src/tools/owner/types.js";
import { must } from "../follow_ups/support.js";
import type { TestDeps } from "../services/support.js";

export const CONFIG = {
	business: { name: "Example Build Co" },
	locale: {
		timezone: "America/Toronto",
		default_country: "CA",
		currency: "CAD",
	},
};
export const TAXED = {
	...CONFIG,
	pricing: { tax: { mode: "added", rate_bps: 1300 } },
};

/** A task of the owner's with these words: what an agent may quote. */
export async function taskSaying(
	deps: TestDeps,
	request: string,
): Promise<string> {
	const id = randomUUID();
	const now = deps.clock.now();
	await deps.db.insert(ownerAgentTasks).values({
		id,
		conversationId: randomUUID(),
		source: "terminal",
		request,
		runnerId: "test",
		heartbeatAt: now,
		createdAt: now,
	});
	return id;
}

export function toolNamed(name: string) {
	const tool = OFFICE_TOOLS.find((t) => t.name === name);
	if (tool === undefined) throw new Error(`no tool ${name}`);
	return tool;
}

export const gateOf = (name: string, args: unknown) =>
	decideGate(toolNamed(name).effects(toolNamed(name).args.parse(args)));

let calls = 0;
/** Runs the tool's own code, past the gate (the gate has its own tests). */
export async function callTool(
	deps: ServiceDeps,
	task_id: string,
	name: string,
	args: unknown,
	over: Partial<OwnerToolContext> = {},
): Promise<OwnerToolResult> {
	const tool = toolNamed(name);
	calls++;
	const ctx: OwnerToolContext = {
		deps,
		task_id,
		run_id: task_id,
		call_key: `c${calls}`,
		signal: new AbortController().signal,
		control: {} as never,
		...over,
	};
	const given = tool.args.parse(args);
	const read = await tool.record?.(ctx, given);
	if (read?.ok === false) return read.result;
	return tool.execute(ctx, given, read?.record);
}

/** A contact with a construction lead that has what an estimate needs. */
export async function customer(
	deps: TestDeps,
	over: Partial<typeof contacts.$inferInsert> = {},
): Promise<{ contact_id: string; lead_id: string }> {
	const [contact] = await deps.db
		.insert(contacts)
		.values({
			fullName: "Pat Example",
			phoneE164: "+14165550123",
			phoneOwnership: "caller_id",
			email: "pat@example.test",
			...over,
		})
		.returning({ id: contacts.id });
	const [lead] = await deps.db
		.insert(leads)
		.values({
			contactId: contact?.id,
			kind: "construction",
			jobType: "Deck",
			locationText: "12 Sample Street",
			timingText: "spring",
		})
		.returning({ id: leads.id });
	if (contact === undefined || lead === undefined) throw new Error("no rows");
	return { contact_id: contact.id, lead_id: lead.id };
}

export const ownerLine = (over: Partial<LineInput> = {}): LineInput => ({
	item_code: "",
	description: "Labour",
	quantity: "10",
	unit: "hour",
	amount: "85.00",
	tax_class: "standard",
	markup_percent: "",
	owner_words: "",
	...over,
});

export const bookLine = (over: Partial<LineInput> = {}): LineInput => ({
	item_code: "DECK",
	description: "",
	quantity: "2.5",
	unit: "",
	amount: "",
	tax_class: "standard",
	markup_percent: "",
	owner_words: "",
	...over,
});

/** DECK is 12.50 per sqft. */
export const stockPriceBook = (deps: ServiceDeps) =>
	must(
		savePriceBookItem(deps, {
			code: "DECK",
			description: "Cedar decking",
			unit: "sqft",
			price: "12.50",
			cost: "4.10",
			tax_class: "standard",
		}),
	);

/** The owner's yes to each waiting message, as it stands. */
export async function releaseAll(deps: ServiceDeps): Promise<void> {
	for (const m of await listWaitingMessages(deps)) {
		const done = await approveOutboundMessage(deps, {
			message_id: m.id,
			by: "owner",
			content_sha256: m.content_sha256,
		});
		if (!done.ok) throw new Error(done.error.code);
	}
}
