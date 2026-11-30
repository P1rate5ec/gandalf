import { and, count, eq, gte, lte, max, notInArray } from "drizzle-orm";
import { tasks, unansweredHits, unansweredQuestions } from "../../db/schema.js";
import type { UnansweredKind } from "../../domain/owner_agent/day_vocabulary.js";
import type { ServiceDeps } from "../deps.js";
import {
	DELETED,
	EXPIRED,
	TASK_DELETED,
	TASK_EXPIRED,
} from "../retention_markers.js";

/*
 * The weekly ranked report of what the receptionist could not answer, or passed to the team,
 * with one step for the owner each. Reads only: harvest first (unanswered.ts). Counts, the
 * harvested labels and code's own task titles; never a task body, a caller's words, a number or
 * a call.
 */

export interface UnknownReportRow {
	readonly kind: UnansweredKind | "passed_to_team";
	readonly id: string;
	readonly label: string;
	readonly hits: number;
	readonly last_at: Date;
	/** A step the owner can ask for: an owner tool by name, with what it needs. */
	readonly action: {
		readonly tool: string;
		readonly path?: string;
		readonly unanswered_id?: string;
	};
}

/*
 * Owner tool names, written here because services do not import the owner tools; a test holds
 * them to the owner registry.
 */
const PROPOSE_FACT = "propose_fact";
const LIST_UNANSWERED = "list_unanswered";
const LIST_TASKS = "list_tasks";

const MAX_DAYS = 90;
const DAY_MS = 86_400_000;

function actionOf(
	kind: UnansweredKind,
	id: string,
	label: string,
): UnknownReportRow["action"] {
	// No owner tool adds a product to the catalogue: look at the question instead.
	if (kind === "product") return { tool: LIST_UNANSWERED, unanswered_id: id };
	const path =
		kind === "fact"
			? `topics.${label}`
			: kind === "service"
				? "topics.services"
				: "topics.service_area";
	return { tool: PROPOSE_FACT, path, unanswered_id: id };
}

const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export async function weeklyUnknownReport(
	deps: ServiceDeps,
	options: { readonly now: Date; readonly days: number },
): Promise<UnknownReportRow[]> {
	const { now, days } = options;
	if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS)
		throw new RangeError(`days is a whole number from 1 to ${MAX_DAYS}`);
	if (Number.isNaN(now.getTime())) throw new RangeError("now is not a date");
	const since = new Date(now.getTime() - days * DAY_MS);

	const questions = await deps.db
		.select({
			id: unansweredQuestions.id,
			kind: unansweredQuestions.kind,
			label: unansweredQuestions.label,
			hits: count(unansweredHits.sourceId),
			last_at: max(unansweredHits.at),
		})
		.from(unansweredQuestions)
		.innerJoin(
			unansweredHits,
			eq(unansweredHits.questionId, unansweredQuestions.id),
		)
		.where(
			and(
				eq(unansweredQuestions.state, "open"),
				notInArray(unansweredQuestions.label, [DELETED, EXPIRED]),
				gte(unansweredHits.at, since),
				lte(unansweredHits.at, now),
			),
		)
		.groupBy(unansweredQuestions.id);

	// What was passed to the team about an appointment, open or done, by code's own title.
	const passed = await deps.db
		.select({
			title: tasks.title,
			hits: count(tasks.id),
			last_at: max(tasks.createdAt),
		})
		.from(tasks)
		.where(
			and(
				eq(tasks.kind, "appointment_change_notice"),
				eq(tasks.isSeeded, false),
				notInArray(tasks.title, [DELETED, EXPIRED, TASK_DELETED, TASK_EXPIRED]),
				gte(tasks.createdAt, since),
				lte(tasks.createdAt, now),
			),
		)
		.groupBy(tasks.title);

	const rows: UnknownReportRow[] = [
		...questions.map((q) => {
			const kind = q.kind as UnansweredKind;
			return {
				kind,
				id: q.id,
				label: q.label,
				hits: q.hits,
				last_at: q.last_at as Date,
				action: actionOf(kind, q.id, q.label),
			};
		}),
		...passed.map((task) => ({
			kind: "passed_to_team" as const,
			id: `passed_to_team:${task.title}`,
			label: task.title,
			hits: task.hits,
			last_at: task.last_at as Date,
			action: { tool: LIST_TASKS },
		})),
	];
	return rows.sort(
		(a, b) =>
			b.hits - a.hits ||
			b.last_at.getTime() - a.last_at.getTime() ||
			order(a.id, b.id),
	);
}
