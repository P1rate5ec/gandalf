import { and, asc, desc, eq, gt, inArray, like } from "drizzle-orm";
import {
	auditEvents,
	ownerAgentApprovals,
	ownerAgentRuns,
	ownerAgentSchedules,
	ownerAgentTasks,
} from "../../db/schema.js";
import type { ServiceDeps } from "../deps.js";

/*
 * What the owner's assistant did and what it waits for, to look at. Reads only: an approval is
 * answered on the owner's own server, never from here, and no approval text is returned.
 */

const TASKS = 25;

export interface AssistantView {
	readonly tasks: readonly {
		readonly id: string;
		readonly created_at: Date;
		readonly state: string;
		readonly source: string;
		readonly request: string;
		readonly final_text: string | null;
		readonly error_code: string | null;
		readonly turns: number;
		readonly tokens: number;
	}[];
	readonly runs: readonly {
		readonly id: string;
		readonly task_id: string;
		readonly title: string;
		readonly state: string;
		readonly created_at: Date;
	}[];
	readonly approvals: readonly {
		readonly id: string;
		readonly action: string;
		readonly summary: string;
		readonly created_at: Date;
		readonly expires_at: Date;
	}[];
	readonly history: readonly {
		readonly at: Date;
		readonly tool: string;
		readonly outcome: string;
	}[];
	readonly schedules: readonly {
		readonly id: string;
		readonly kind: string;
		readonly text: string;
		readonly next_at: Date | null;
	}[];
}

export async function getAssistantView(
	deps: ServiceDeps,
): Promise<AssistantView> {
	const { db } = deps;
	const tasks = await db
		.select({
			id: ownerAgentTasks.id,
			created_at: ownerAgentTasks.createdAt,
			state: ownerAgentTasks.state,
			source: ownerAgentTasks.source,
			request: ownerAgentTasks.request,
			final_text: ownerAgentTasks.finalText,
			error_code: ownerAgentTasks.errorCode,
			turns: ownerAgentTasks.turnCount,
			input: ownerAgentTasks.inputTokens,
			output: ownerAgentTasks.outputTokens,
		})
		.from(ownerAgentTasks)
		.orderBy(desc(ownerAgentTasks.createdAt))
		.limit(TASKS);
	const ids = tasks.map((task) => task.id);
	const runs =
		ids.length === 0
			? []
			: await db
					.select({
						id: ownerAgentRuns.id,
						task_id: ownerAgentRuns.taskId,
						title: ownerAgentRuns.title,
						state: ownerAgentRuns.state,
						created_at: ownerAgentRuns.createdAt,
					})
					.from(ownerAgentRuns)
					.where(inArray(ownerAgentRuns.taskId, ids))
					.orderBy(desc(ownerAgentRuns.createdAt))
					.limit(100);
	const approvals = await db
		.select({
			id: ownerAgentApprovals.id,
			action: ownerAgentApprovals.action,
			summary: ownerAgentApprovals.summary,
			created_at: ownerAgentApprovals.createdAt,
			expires_at: ownerAgentApprovals.expiresAt,
		})
		.from(ownerAgentApprovals)
		.where(
			and(
				eq(ownerAgentApprovals.state, "open"),
				gt(ownerAgentApprovals.expiresAt, deps.clock.now()),
			),
		)
		.orderBy(asc(ownerAgentApprovals.createdAt))
		.limit(50);
	const audit = await db
		.select({
			at: auditEvents.at,
			action: auditEvents.action,
			data: auditEvents.data,
		})
		.from(auditEvents)
		.where(like(auditEvents.actorId, "agent:%"))
		.orderBy(desc(auditEvents.id))
		.limit(50);
	const schedules = await db
		.select({
			id: ownerAgentSchedules.id,
			kind: ownerAgentSchedules.kind,
			text: ownerAgentSchedules.text,
			next_at: ownerAgentSchedules.nextAt,
		})
		.from(ownerAgentSchedules)
		.where(eq(ownerAgentSchedules.state, "active"))
		.orderBy(asc(ownerAgentSchedules.nextAt))
		.limit(50);
	return {
		tasks: tasks.map(({ input, output, ...task }) => ({
			...task,
			tokens: input + output,
		})),
		runs,
		approvals,
		history: audit.map((row) => {
			const data = (row.data ?? {}) as Record<string, unknown>;
			const word = (key: string): string | undefined =>
				typeof data[key] === "string" ? data[key] : undefined;
			return {
				at: row.at,
				tool: word("tool") ?? row.action,
				outcome: [word("status"), word("code")]
					.filter((part) => part !== undefined)
					.join(", "),
			};
		}),
		schedules,
	};
}
