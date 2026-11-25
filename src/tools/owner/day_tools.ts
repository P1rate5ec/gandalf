import { z } from "zod";
import { recordEvent } from "../../services/owner/agent_events.js";
import {
	addReminder,
	addStandingTask,
	cancelSchedule,
	listSchedules,
} from "../../services/owner/agent_schedules.js";
import {
	type BriefingKind,
	buildBriefing,
	callLines,
} from "../../services/owner_day/briefing.js";
import { harvestUnanswered } from "../../services/owner_day/unanswered.js";
import { instant, settle, uuid } from "./results.js";
import { type AnyOwnerTool, defineOwnerTool } from "./types.js";

/** The owner's day: the briefing in code's words, reminders, and standing tasks. */

const brief = (
	name: string,
	kind: BriefingKind,
	description: string,
): AnyOwnerTool =>
	defineOwnerTool({
		name,
		scope: "owner",
		description,
		args: z.strictObject({}),
		effects: () => ["read"],
		summary: () => (kind === "briefing" ? "brief the owner" : "sum up the day"),
		async execute(ctx) {
			await harvestUnanswered(ctx.deps);
			const made = await buildBriefing(ctx.deps, kind);
			// Read out in code's words, so no figure passes through a model.
			await recordEvent(ctx.deps.db, ctx.deps, { kind, speak: made.words });
			return {
				status: "ok",
				data: {
					read_out: true,
					note: "It has been read to the owner word for word. Do not repeat or change its figures.",
					figures: made.figures,
					visits_today: made.visits_today,
				},
			};
		},
	});

const lines = defineOwnerTool({
	name: "list_call_lines",
	scope: "owner",
	description:
		"One line for each of the latest calls: when, how long, and what it left behind.",
	args: z.strictObject({}),
	effects: () => ["read"],
	summary: () => "look at the latest calls, one line each",
	async execute(ctx) {
		return settle({
			ok: true as const,
			value: { calls: await callLines(ctx.deps) },
		});
	},
});

const reminder = defineOwnerTool({
	name: "set_reminder",
	scope: "owner",
	description:
		"Remind the owner once, at a moment, in the owner's own words. It is spoken on the owner's page.",
	args: z.strictObject({ text: z.string().min(1).max(1000), at: instant }),
	effects: () => ["crm_note"],
	summary: (a) => `set a reminder for ${a.at}`,
	execute: (ctx, a) =>
		settle(
			addReminder(ctx.deps, {
				text: a.text,
				at: new Date(a.at),
				task_id: ctx.task_id,
			}),
		),
});

const standing = defineOwnerTool({
	name: "set_standing_task",
	scope: "owner",
	description:
		"Do something again and again on given days at a time (business time; 0 is Sunday). Each time it starts a normal task, and every step that needs approval still asks. The owner is asked to approve it.",
	args: z.strictObject({
		text: z.string().min(1).max(1000),
		days: z.array(z.int().min(0).max(6)).min(1).max(7),
		time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
	}),
	effects: () => ["owner_rule"],
	summary: (a) => {
		const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
		return `do this every ${a.days.map((d) => days[d]).join(", ")} at ${a.time}`;
	},
	execute: (ctx, a) =>
		settle(
			addStandingTask(ctx.deps, {
				text: a.text,
				repeat: { days: a.days, time: a.time },
				task_id: ctx.task_id,
			}),
		),
});

const list = defineOwnerTool({
	name: "list_schedules",
	scope: "owner",
	description: "The reminders and standing tasks that are set.",
	args: z.strictObject({}),
	effects: () => ["read"],
	summary: () => "look at the reminders",
	async execute(ctx) {
		const rows = await listSchedules(ctx.deps);
		return {
			status: "ok",
			data: {
				schedules: rows.map((r) => ({
					schedule_id: r.id,
					kind: r.kind,
					next_at: r.nextAt?.toISOString() ?? null,
					repeat: r.repeat,
				})),
			},
			untrusted: rows.map((r) => ({
				source: "schedule.text",
				id: r.id,
				text: r.text,
				max_chars: 1000,
			})),
		};
	},
});

const cancel = defineOwnerTool({
	name: "cancel_schedule",
	scope: "owner",
	description: "Take a reminder or a standing task off.",
	args: z.strictObject({ schedule_id: uuid }),
	effects: () => ["crm_note"],
	summary: () => "take a reminder or a standing task off",
	execute: (ctx, a) => settle(cancelSchedule(ctx.deps, a.schedule_id)),
});

export const DAY_TOOLS: readonly AnyOwnerTool[] = [
	brief(
		"morning_briefing",
		"briefing",
		"Brief the owner: calls, leads, urgent work, visits, follow-ups, approvals and unanswered questions. Code reads the figures out.",
	),
	brief(
		"evening_debrief",
		"debrief",
		"Sum up the owner's day. Code reads the figures out.",
	),
	lines,
	reminder,
	standing,
	list,
	cancel,
];
