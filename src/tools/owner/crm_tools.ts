import { z } from "zod";
import {
	maskContactData,
	maskEmailField,
	maskPhoneField,
} from "../../domain/safety/mask_contact_data.js";
import { TASK_KINDS } from "../../domain/shared/enums.js";
import { findSlots } from "../../services/booking.js";
import { getCallDetail } from "../../services/calls.js";
import * as acts from "../../services/owner/crm_acts.js";
import * as search from "../../services/owner/crm_search.js";
import {
	type AnyOwnerTool,
	defineOwnerTool,
	type OwnerToolResult,
	type UntrustedText,
} from "./types.js";

/**
 * The CRM, for the owner's agents. Everything a caller or a contact record says leaves inside
 * a fence, with phone numbers and emails masked before any cap (OW-27, OW-35), because it goes
 * to the model provider. Ids, statuses and times are code's own.
 */

const uuid = z
	.string()
	.regex(
		/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
		"an id from a search result",
	);
const instant = z.iso.datetime({ offset: true });
const query = z.string().min(2).max(100);

/** OW-37: one field is bounded before masking (normalisation is quadratic on mark runs). */
const MAX_FIELD = 8000;

export function outside(
	source: string,
	id: string,
	parts: Record<string, string | null | undefined>,
): UntrustedText[] {
	const text = Object.entries(parts)
		.filter(
			([, value]) => value !== null && value !== undefined && value !== "",
		)
		.map(
			([name, value]) =>
				`${name}: ${maskContactData((value ?? "").slice(0, MAX_FIELD)).text}`,
		)
		.join("\n");
	return text === "" ? [] : [{ source, id, text, max_chars: 2000 }];
}

const found = (
	data: Record<string, unknown>,
	untrusted: UntrustedText[][],
): OwnerToolResult => ({ status: "ok", data, untrusted: untrusted.flat() });

const searchContacts = defineOwnerTool({
	name: "search_contacts",
	scope: "owner",
	description: "Find contacts by name, part of a number, email or note.",
	args: z.strictObject({ query }),
	effects: () => ["read"],
	summary: () => "search contacts",
	async execute(ctx, args) {
		const rows = await search.searchContacts(ctx.deps, args.query);
		return found(
			{
				contacts: rows.map((r) => ({
					id: r.id,
					phone: maskPhoneField(r.phone),
					email: maskEmailField(r.email),
				})),
			},
			rows.map((r) =>
				outside("contacts.record", r.id, { name: r.full_name, notes: r.notes }),
			),
		);
	},
});

const searchLeads = defineOwnerTool({
	name: "search_leads",
	scope: "owner",
	description: "Find leads by job type, place, details or the person's name.",
	args: z.strictObject({ query }),
	effects: () => ["read"],
	summary: () => "search leads",
	async execute(ctx, args) {
		const rows = await search.searchLeads(ctx.deps, args.query);
		return found(
			{
				leads: rows.map((r) => ({
					id: r.id,
					contact_id: r.contact_id,
					call_id: r.call_id,
					kind: r.kind,
					status: r.status,
					created_at: r.created_at.toISOString(),
				})),
			},
			rows.map((r) =>
				outside("leads.record", r.id, {
					name: r.contact_name,
					job: r.job_type,
					place: r.location_text,
					timing: r.timing_text,
					budget: r.budget_text,
					details: r.details,
				}),
			),
		);
	},
});

const listCalls = defineOwnerTool({
	name: "list_calls",
	scope: "owner",
	description: "The latest calls, or one contact's.",
	args: z.strictObject({ contact_id: uuid.optional() }),
	effects: () => ["read"],
	summary: () => "list calls",
	async execute(ctx, args) {
		const rows = await search.recentCalls(ctx.deps, args.contact_id);
		return found(
			{
				calls: rows.map((r) => ({
					id: r.id,
					contact_id: r.contact_id,
					started_at: r.started_at.toISOString(),
					end_reason: r.end_reason,
					urgent: r.urgent,
				})),
			},
			rows.map((r) => outside("calls.summary", r.id, { summary: r.summary })),
		);
	},
});

const getCall = defineOwnerTool({
	name: "get_call",
	scope: "owner",
	description: "One call's transcript.",
	args: z.strictObject({ call_id: uuid }),
	effects: () => ["read"],
	summary: () => "read a call",
	async execute(ctx, args) {
		const detail = await getCallDetail(ctx.deps, args.call_id);
		if (!detail.ok) return { status: "refused", code: "not_found" };
		const { call, turns } = detail.value;
		return found(
			{
				call_id: call.id,
				contact_id: call.contactId,
				urgent: call.urgent,
				turns: turns.length,
			},
			turns
				.slice(0, 200)
				.map((t) =>
					outside("call_turns.text", `${t.seq}`, { [t.role]: t.text }),
				),
		);
	},
});

const listTasks = defineOwnerTool({
	name: "list_tasks",
	scope: "owner",
	description: "Open tasks, most important first.",
	args: z.strictObject({}),
	effects: () => ["read"],
	summary: () => "list tasks",
	async execute(ctx) {
		const rows = await search.openTasks(ctx.deps);
		return found(
			{
				tasks: rows.map((r) => ({
					id: r.id,
					kind: r.kind,
					status: r.status,
					contact_id: r.contact_id,
					call_id: r.call_id,
					due_at: r.due_at?.toISOString() ?? null,
				})),
			},
			rows.map((r) =>
				outside("tasks.record", r.id, { title: r.title, body: r.body }),
			),
		);
	},
});

const listAppointments = defineOwnerTool({
	name: "list_appointments",
	scope: "owner",
	description: "Upcoming booked appointments.",
	args: z.strictObject({}),
	effects: () => ["read"],
	summary: () => "list appointments",
	async execute(ctx) {
		const rows = await search.upcomingAppointments(ctx.deps);
		return found(
			{
				appointments: rows.map((r) => ({
					id: r.id,
					contact_id: r.contact_id,
					starts_at: r.starts_at.toISOString(),
					ends_at: r.ends_at.toISOString(),
				})),
				timezone: ctx.deps.config.locale.timezone ?? "unknown",
			},
			rows.map((r) =>
				outside("appointments.record", r.id, {
					name: r.contact_name,
					purpose: r.purpose,
				}),
			),
		);
	},
});

const findFreeSlots = defineOwnerTool({
	name: "find_slots",
	scope: "owner",
	description: "Free appointment times, from a moment on.",
	args: z.strictObject({ from: instant.optional() }),
	effects: () => ["read"],
	summary: () => "look for free times",
	async execute(ctx, args) {
		const slots = await findSlots(ctx.deps, {
			limit: 10,
			...(args.from === undefined ? {} : { from: new Date(args.from) }),
		});
		return slots.status === "disabled"
			? { status: "refused", code: `scheduling_${slots.reason}` }
			: {
					status: "ok",
					data: {
						timezone: slots.timezone,
						slots: slots.slots.map((s) => s.starts_at.toISOString()),
					},
				};
	},
});

const createTask = defineOwnerTool({
	name: "create_task",
	scope: "owner",
	description: "Add a task to the owner's list.",
	args: z.strictObject({
		kind: z.enum(TASK_KINDS),
		title: z.string().min(1).max(200),
		body: z.string().max(2000).optional(),
		contact_id: uuid.optional(),
		due_at: instant.optional(),
	}),
	effects: () => ["crm_note"],
	summary: (a) => `add a ${a.kind.replaceAll("_", " ")} task`,
	async execute(ctx, { due_at, body, contact_id, ...rest }) {
		const made = await acts.createOwnerTask(ctx.deps, {
			...rest,
			...(body === undefined ? {} : { body }),
			...(contact_id === undefined ? {} : { contact_id }),
			...(due_at === undefined ? {} : { due_at: new Date(due_at) }),
		});
		return { status: "ok", data: { task_id: made.task_id } };
	},
});

const completeTask = defineOwnerTool({
	name: "complete_task",
	scope: "owner",
	description:
		"Close a task that is done. An urgent task is refused here: use complete_urgent_task.",
	args: z.strictObject({ task_id: uuid }),
	effects: () => ["crm_note"],
	summary: () => "close a task",
	execute: (ctx, a) =>
		settle(acts.completeOwnerTask(ctx.deps, a.task_id, false)),
});

const completeUrgent = defineOwnerTool({
	name: "complete_urgent_task",
	scope: "owner",
	description: "Close an urgent task. The owner is asked to approve it.",
	args: z.strictObject({ task_id: uuid }),
	effects: () => ["crm_record"],
	summary: () => "close an URGENT task",
	execute: (ctx, a) =>
		settle(acts.completeOwnerTask(ctx.deps, a.task_id, true)),
});

const book = defineOwnerTool({
	name: "book_appointment",
	scope: "owner",
	description: "Book a contact. The owner is asked to approve it.",
	args: z.strictObject({
		contact_id: uuid,
		starts_at: instant,
		purpose: z.string().min(1).max(300),
	}),
	effects: () => ["crm_record"],
	summary: (a) => `book an appointment at ${a.starts_at}`,
	execute: (ctx, a) =>
		settle(
			acts.ownerBook(ctx.deps, { ...a, starts_at: new Date(a.starts_at) }),
		),
});

const move = defineOwnerTool({
	name: "move_appointment",
	scope: "owner",
	description: "Move an appointment. The owner is asked to approve it.",
	args: z.strictObject({ appointment_id: uuid, new_starts_at: instant }),
	effects: () => ["crm_record"],
	summary: (a) => `move an appointment to ${a.new_starts_at}`,
	execute: (ctx, a) =>
		settle(
			acts.ownerMove(ctx.deps, {
				appointment_id: a.appointment_id,
				new_starts_at: new Date(a.new_starts_at),
			}),
		),
});

const cancel = defineOwnerTool({
	name: "cancel_appointment",
	scope: "owner",
	description: "Cancel an appointment. The owner is asked to approve it.",
	args: z.strictObject({ appointment_id: uuid }),
	effects: () => ["crm_record"],
	summary: () => "cancel an appointment",
	execute: (ctx, a) => settle(acts.ownerCancel(ctx.deps, a.appointment_id)),
});

const draft = defineOwnerTool({
	name: "draft_message",
	scope: "owner",
	description:
		"Write a message to a contact into the approval queue. It is a draft: nothing is sent.",
	args: z.strictObject({
		contact_id: uuid,
		channel: z.enum(["sms", "email"]),
		body: z.string().min(1).max(4000),
	}),
	effects: () => ["draft"],
	summary: (a) => `draft an ${a.channel} message`,
	execute: (ctx, a) =>
		settle(
			acts.draftMessage(ctx.deps, {
				...a,
				idempotency_key: `${ctx.run_id}:${ctx.call_key}`,
			}),
		),
});

type Settled =
	| { ok: true; value: object }
	| { ok: false; error: { code: string } };

async function settle(work: Promise<Settled>): Promise<OwnerToolResult> {
	const done = await work;
	if (!done.ok) return { status: "refused", code: done.error.code };
	return {
		status: "ok",
		data: JSON.parse(JSON.stringify(done.value)) as Record<string, unknown>,
	};
}

export const CRM_TOOLS: readonly AnyOwnerTool[] = [
	searchContacts,
	searchLeads,
	listCalls,
	getCall,
	listTasks,
	listAppointments,
	findFreeSlots,
	createTask,
	completeTask,
	completeUrgent,
	book,
	move,
	cancel,
	draft,
];
