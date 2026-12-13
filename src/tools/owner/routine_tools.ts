import { z } from "zod";
import {
	NTH_WORDS,
	type RoutineSchedule,
} from "../../domain/recurring/schedule.js";
import {
	deleteRoutine,
	getRoutine,
	listRoutines,
	pauseRoutine,
	proposeFromParts,
	proposeFromWords,
	type RoutineView,
	type RunView,
	resumeRoutine,
	routineHistory,
	runRoutineNow,
	saveRoutine,
} from "../../services/recurring/routines.js";
import { settle, uuid } from "./results.js";
import {
	type AnyOwnerTool,
	type ApprovalRecord,
	defineOwnerTool,
	type OwnerToolResult,
	type UntrustedText,
} from "./types.js";

/*
 * Routines from the owner's chat (D-156). The words are read by code (read_routine_words); the
 * model may also propose the schedule as a structure, but code checks it (the same gate as the
 * phone) and writes the read-back itself. Saving is a gated step: the owner approves the exact
 * read-back code wrote ("Every Monday at 8:00 AM Toronto time: check unpaid invoices and tell
 * me."), never the model's paraphrase. Flat arguments, no unions and no optional parameters
 * (PROVIDER_TOOL_LIMITS): fields that do not belong to the kind carry their "none" value, and
 * anything else is refused, not repaired.
 */

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

const flatSchedule = z.strictObject({
	kind: z.enum([
		"daily",
		"weekly",
		"monthly_day",
		"monthly_last_day",
		"monthly_weekday",
	]),
	days: z
		.array(z.int().min(0).max(6))
		.max(7)
		.describe("weekly only: 0 Sunday to 6 Saturday; [] for any other kind"),
	day_of_month: z
		.int()
		.min(0)
		.max(31)
		.describe("monthly_day only: 1 to 28; 0 for any other kind"),
	nth: z
		.enum([...NTH_WORDS, "none"])
		.describe("monthly_weekday only; none for any other kind"),
	weekday: z
		.int()
		.min(-1)
		.max(6)
		.describe(
			"monthly_weekday only: 0 Sunday to 6 Saturday; -1 for any other kind",
		),
	time: time.describe("HH:MM, 24 hours, the business's own time"),
	instruction: z.string().min(1).max(500),
});
type Flat = z.infer<typeof flatSchedule>;

/** The structure, or undefined when a field that does not belong to the kind is set. */
function structured(a: Flat): unknown {
	const rest = {
		days: a.days.length === 0,
		day: a.day_of_month === 0,
		nth: a.nth === "none",
		weekday: a.weekday === -1,
	};
	const only = (...keep: (keyof typeof rest)[]) =>
		Object.entries(rest).every(
			([k, unset]) => keep.includes(k as keyof typeof rest) || unset,
		);
	switch (a.kind) {
		case "daily":
		case "monthly_last_day":
			return only() ? { kind: a.kind, time: a.time } : undefined;
		case "weekly":
			return only("days")
				? { kind: a.kind, days: a.days, time: a.time }
				: undefined;
		case "monthly_day":
			return only("day")
				? { kind: a.kind, day: a.day_of_month, time: a.time }
				: undefined;
		case "monthly_weekday":
			return only("nth", "weekday")
				? { kind: a.kind, nth: a.nth, weekday: a.weekday, time: a.time }
				: undefined;
	}
}

const refused = (code: string, question: string): OwnerToolResult => ({
	status: "refused",
	code,
	data: { question },
});

const runData = (r: RunView | null) =>
	r === null
		? null
		: {
				run_id: r.id,
				trigger: r.trigger,
				state: r.state,
				due_at: r.due_at.toISOString(),
				missed: r.missed,
				finished_at: r.finished_at?.toISOString() ?? null,
			};

const routineData = (r: RoutineView) => ({
	routine_id: r.id,
	state: r.state,
	schedule: r.schedule,
	timezone: r.timezone,
	next_run_at: r.next_run_at?.toISOString() ?? null,
	last_run: runData(r.last_run),
});

/** The owner's words and a run's result, fenced by the registry before a model sees them. */
const routineText = (r: RoutineView): UntrustedText[] => [
	{ source: "routine.read_back", id: r.id, text: r.read_back, max_chars: 700 },
	...(r.last_run?.result
		? [
				{
					source: "routine.result",
					id: r.last_run.id,
					text: r.last_run.result,
					max_chars: 2000,
				},
			]
		: []),
];

const read = defineOwnerTool({
	name: "read_routine_words",
	scope: "owner",
	description:
		"Read a routine from the owner's own sentence, like 'every Monday at 8, check unpaid invoices and tell me'. Code reads it: the answer is the read-back to show the owner, or one question to ask him when it is not clear. Nothing is saved.",
	args: z.strictObject({ words: z.string().min(1).max(600) }),
	effects: () => ["read"],
	summary: () => "read a routine from the owner's words",
	async execute(ctx, a) {
		const p = proposeFromWords(ctx.deps, a.words);
		if (!p.ok) return refused(p.error.code, p.error.question);
		const flat = toFlat(p.value.schedule);
		return {
			status: "ok",
			data: {
				read_back: p.value.read_back,
				ask_owner: p.value.question,
				first_run_at: p.value.first_run_at.toISOString(),
				to_save: { ...flat, instruction: p.value.instruction },
			},
		};
	},
});

function toFlat(s: RoutineSchedule): Omit<Flat, "instruction"> {
	return {
		kind: s.kind,
		days: s.kind === "weekly" ? [...s.days] : [],
		day_of_month: s.kind === "monthly_day" ? s.day : 0,
		nth: s.kind === "monthly_weekday" ? s.nth : "none",
		weekday: s.kind === "monthly_weekday" ? s.weekday : -1,
		time: s.time,
	};
}

const save = defineOwnerTool({
	name: "save_routine",
	scope: "owner",
	description:
		"Save a routine the owner asked for: it runs on its schedule (business time) and each run is a normal task whose every gated step still asks. Pass to_save from read_routine_words, or a schedule you read yourself; code checks it and the owner approves the read-back code writes.",
	args: flatSchedule,
	effects: () => ["owner_rule"],
	summary: (_a, record) =>
		typeof record?.read_back === "string"
			? `save this routine: ${record.read_back}`
			: "save a routine",
	async record(ctx, a) {
		// Refused before the owner is asked: a field that does not belong to the kind is set.
		const schedule = structured(a);
		if (schedule === undefined)
			return {
				ok: false,
				result: refused(
					"not_a_schedule",
					"That schedule has a field that does not belong to its kind. Read the owner's words again with read_routine_words.",
				),
			};
		const p = proposeFromParts(ctx.deps, {
			schedule,
			instruction: a.instruction,
		});
		if (!p.ok)
			return {
				ok: false,
				result: refused(
					p.error.code === "not_understood" ? p.error.reason : p.error.code,
					p.error.question,
				),
			};
		const record: ApprovalRecord = {
			read_back: p.value.read_back,
			timezone: p.value.timezone,
			read_back_sha256: p.value.read_back_sha256,
		};
		return { ok: true, record };
	},
	async execute(ctx, a, record) {
		const saved = await saveRoutine(ctx.deps, {
			schedule: structured(a),
			instruction: a.instruction,
			read_back_sha256: String(record?.read_back_sha256 ?? ""),
			via: "assistant",
		});
		if (!saved.ok) {
			const e = saved.error;
			return refused(
				e.code === "not_understood" ? e.reason : e.code,
				e.question,
			);
		}
		const r = saved.value.routine;
		return {
			status: "ok",
			data: { saved: true, ...routineData(r) },
			untrusted: routineText(r),
		};
	},
});

const list = defineOwnerTool({
	name: "list_routines",
	scope: "owner",
	description:
		"The owner's routines: on or paused, the next run, and the last run with its result.",
	args: z.strictObject({}),
	effects: () => ["read"],
	summary: () => "look at the routines",
	async execute(ctx) {
		const rows = await listRoutines(ctx.deps);
		return {
			status: "ok",
			data: { routines: rows.map(routineData) },
			untrusted: rows.flatMap(routineText),
		};
	},
});

const history = defineOwnerTool({
	name: "routine_history",
	scope: "owner",
	description:
		"The last runs of one routine, newest first, with their results.",
	args: z.strictObject({ routine_id: uuid }),
	effects: () => ["read"],
	summary: () => "look at a routine's runs",
	async execute(ctx, a) {
		const runs = await routineHistory(ctx.deps, a.routine_id, 10);
		if (runs === undefined) return { status: "refused", code: "not_found" };
		return {
			status: "ok",
			data: { runs: runs.map(runData) },
			untrusted: runs.flatMap((r) =>
				r.result === null
					? []
					: [
							{
								source: "routine.result",
								id: r.id,
								text: r.result,
								max_chars: 2000,
							},
						],
			),
		};
	},
});

const ACTIONS = ["pause", "resume", "run_now", "delete"] as const;

const change = defineOwnerTool({
	name: "change_routine",
	scope: "owner",
	description:
		"Pause a routine, turn it back on, run it once now, or delete it. Deleting asks the owner first.",
	args: z.strictObject({ routine_id: uuid, action: z.enum(ACTIONS) }),
	// Pausing, resuming and one run now are reversible and seen only by the owner; a run's own
	// steps still ask. Deleting is not undone, so it asks.
	effects: (a) => (a.action === "delete" ? ["owner_rule"] : ["crm_note"]),
	summary: (a, record) => {
		const what =
			typeof record?.read_back === "string" ? `: ${record.read_back}` : "";
		const verb = {
			pause: "pause the routine",
			resume: "turn the routine back on",
			run_now: "run the routine once now",
			delete: "delete the routine",
		}[a.action];
		return `${verb}${what}`;
	},
	async record(ctx, a) {
		const r = await getRoutine(ctx.deps, a.routine_id);
		if (r === undefined)
			return { ok: false, result: { status: "refused", code: "not_found" } };
		return { ok: true, record: { read_back: r.read_back, state: r.state } };
	},
	async execute(ctx, a) {
		const id = a.routine_id;
		if (a.action === "delete") return settle(deleteRoutine(ctx.deps, id));
		if (a.action === "run_now") {
			const r = await runRoutineNow(ctx.deps, id);
			return settle(
				r.ok ? { ok: true, value: { run: runData(r.value.run) } } : r,
			);
		}
		const r =
			a.action === "pause"
				? await pauseRoutine(ctx.deps, id)
				: await resumeRoutine(ctx.deps, id);
		// The owner's words go out fenced, never in data.
		return settle(r.ok ? { ok: true, value: routineData(r.value.routine) } : r);
	},
});

export const ROUTINE_TOOLS: readonly AnyOwnerTool[] = [
	read,
	save,
	list,
	history,
	change,
];
