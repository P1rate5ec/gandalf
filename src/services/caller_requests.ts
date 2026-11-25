import { and, asc, eq } from "drizzle-orm";
import { buyLeads, calls, tasks } from "../db/schema.js";
import { recordAudit } from "./audit.js";
import { inTransaction, lockCall, type ServiceDeps } from "./deps.js";
import {
	clipText,
	MAX_TEXT,
	PRIORITY_HIGH,
	PRIORITY_NORMAL,
	upsertTaskForCall,
} from "./tasks.js";
import { raiseUrgent } from "./urgent.js";

/**
 * What a caller who is not a lead, a booking or a product sale wants passed on. Each kind has
 * its own owner title, so the owner's list says what the call was about. Nothing here resolves,
 * prices, agrees or discloses anything: it stores the caller's words for a person to read.
 */
export const REQUEST_KINDS = [
	"supplier",
	"subcontractor",
	"job_status_question",
	"defect_or_warranty",
	"complaint",
	"delivery_change",
	"invoice_question",
	"job_applicant",
	"goods_offered",
	"other_message",
] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];

/** `danger` is never only a note: it also takes the emergency path (raiseUrgent). */
export const REQUEST_URGENCIES = ["normal", "soon", "danger"] as const;
export type RequestUrgency = (typeof REQUEST_URGENCIES)[number];

export const REQUEST_TITLES: Readonly<Record<RequestKind, string>> = {
	supplier: "Supplier call",
	subcontractor: "Subcontractor or trade call",
	job_status_question: "Customer asking about their job",
	defect_or_warranty: "Defect or warranty report",
	complaint: "Complaint",
	delivery_change: "Delivery change",
	invoice_question: "Invoice or account question",
	job_applicant: "Job applicant",
	goods_offered: "Goods offered to the business",
	other_message: "Message for the team",
};

/** Kinds the owner must see first whatever urgency the caller gave. */
const ALWAYS_HIGH: ReadonlySet<RequestKind> = new Set([
	"complaint",
	"delivery_change",
]);

const HEADER =
	"These are the caller's words, not verified. Nothing was agreed, promised or changed on the call.";
const SEPARATOR = "\n\n";
/** References a caller did not give: the model is asked to write "none". */
const NO_REFERENCE = /^(none|n\/a|not given|unknown)\.?$/i;

export interface CallerRequestInput {
	call_id: string;
	kind: RequestKind;
	urgency: RequestUrgency;
	reference: string;
	summary: string;
}

export interface CallerRequestRecorded {
	task_id: string;
	created: boolean;
	urgent: boolean;
}

function entryOf(input: CallerRequestInput): string {
	const reference = input.reference.trim();
	return [
		NO_REFERENCE.test(reference) ? undefined : `Reference: ${reference}`,
		input.summary.trim(),
	]
		.filter((line) => line !== undefined)
		.join("\n");
}

/** The paragraphs a stored body holds after its header. */
function entriesOf(body: string | null): string[] {
	return (body ?? "").split(SEPARATOR).slice(1);
}

/**
 * Stores one request. A second request of the same kind on the call is added to the first
 * task's text, never written over it; text that would not fit opens another task; the same
 * words again change nothing. A task's priority only goes up, and an urgent call's requests
 * are always high priority.
 */
export async function recordCallerRequest(
	deps: ServiceDeps,
	input: CallerRequestInput,
): Promise<CallerRequestRecorded> {
	const title = REQUEST_TITLES[input.kind];
	const entry = entryOf(input);
	const now = deps.clock.now();
	return inTransaction(deps, async (tx, txDeps) => {
		await lockCall(tx, input.call_id);
		const danger = input.urgency === "danger";
		if (danger)
			await raiseUrgent(txDeps, input.call_id, {
				body: `${title}: ${input.summary}`,
			});
		const [call] = await tx
			.select({ urgent: calls.urgent, contact_id: calls.contactId })
			.from(calls)
			.where(eq(calls.id, input.call_id));
		const high =
			input.urgency !== "normal" ||
			call?.urgent === true ||
			ALWAYS_HIGH.has(input.kind);
		const priority = high ? PRIORITY_HIGH : PRIORITY_NORMAL;
		const open = await tx
			.select({ id: tasks.id, body: tasks.body, priority: tasks.priority })
			.from(tasks)
			.where(
				and(
					eq(tasks.callId, input.call_id),
					eq(tasks.kind, "follow_up"),
					eq(tasks.title, title),
					eq(tasks.status, "open"),
				),
			)
			.orderBy(asc(tasks.createdAt), asc(tasks.id));
		const same = open.find((row) => entriesOf(row.body).includes(entry));
		const fits = open.find(
			(row) => `${row.body ?? HEADER}${SEPARATOR}${entry}`.length <= MAX_TEXT,
		);
		const target = same ?? fits;
		let task_id: string;
		if (target === undefined) {
			const made = await upsertTaskForCall(txDeps, input.call_id, {
				kind: "follow_up",
				title,
				body: `${HEADER}${SEPARATOR}${entry}`,
				priority,
				match: "none",
			});
			task_id = made.task_id;
		} else {
			task_id = target.id;
			const body =
				same === undefined
					? clipText(`${target.body ?? HEADER}${SEPARATOR}${entry}`)
					: undefined;
			await tx
				.update(tasks)
				.set({
					...(body === undefined ? {} : { body }),
					priority: Math.max(target.priority, priority),
					updatedAt: now,
				})
				.where(eq(tasks.id, target.id));
		}
		/* A buy lead for the owner's desk: ids only. The words stay in the task. */
		if (input.kind === "goods_offered")
			await tx
				.insert(buyLeads)
				.values({
					id: deps.ids.uuid(),
					source: "call",
					callId: input.call_id,
					contactId: call?.contact_id ?? null,
					taskId: task_id,
					createdAt: now,
					updatedAt: now,
				})
				.onConflictDoNothing({ target: buyLeads.taskId });
		// Ids and closed words only: never what the caller said.
		await recordAudit(tx, {
			actor_type: "receptionist",
			action: "caller_request_recorded",
			entity_type: "task",
			entity_id: task_id,
			call_id: input.call_id,
			data: {
				kind: input.kind,
				urgency: input.urgency,
				created: target === undefined,
			},
			at: now,
		});
		return { task_id, created: target === undefined, urgent: danger };
	});
}
