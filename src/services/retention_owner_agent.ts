import {
	and,
	eq,
	inArray,
	isNotNull,
	lt,
	ne,
	notInArray,
	sql,
} from "drizzle-orm";
import {
	ownerAgentApprovals,
	ownerAgentEvents,
	ownerAgentQuestions,
	ownerAgentRuns,
	ownerAgentSessions,
	ownerAgentSpecialists,
	ownerAgentSteps,
	ownerAgentTasks,
} from "../db/schema.js";
import type { DbOrTx } from "./deps.js";
import { DELETED, EXPIRED } from "./retention_markers.js";

/*
 * The owner agent's record holds what it read about customers. A finished task is blanked when
 * it is as old as call data may get; a task that read or named a contact is blanked with that
 * contact, whole, and ended if it was still live. Shared by retention_erase.ts and
 * retention_age.ts; it imports no owner code.
 */

/** Finished tasks older than the cutoff. Answers how many were blanked. */
export async function expireOwnerAgentRecord(
	db: DbOrTx,
	cutoff: Date,
): Promise<number> {
	const old = await db
		.select({ id: ownerAgentTasks.id })
		.from(ownerAgentTasks)
		.where(
			and(
				isNotNull(ownerAgentTasks.finishedAt),
				lt(ownerAgentTasks.finishedAt, cutoff),
				notInArray(ownerAgentTasks.request, [EXPIRED, DELETED]),
			),
		);
	await blankTasks(
		db,
		old.map((row) => row.id),
		EXPIRED,
	);
	return old.length;
}

/** Every task whose record holds this contact's id, live ones too. */
export async function eraseOwnerAgentRecord(
	db: DbOrTx,
	contact_id: string,
	now: Date,
	before: Date | undefined,
): Promise<number> {
	const like = `%${contact_id}%`;
	const named = sql`(
		${ownerAgentTasks.request} like ${like}
		or exists (select 1 from ${ownerAgentSteps} where ${ownerAgentSteps.taskId} = ${ownerAgentTasks.id}
			and (${ownerAgentSteps.text} like ${like} or ${ownerAgentSteps.args}::text like ${like} or ${ownerAgentSteps.result}::text like ${like}))
		or exists (select 1 from ${ownerAgentApprovals} where ${ownerAgentApprovals.taskId} = ${ownerAgentTasks.id}
			and ${ownerAgentApprovals.payloadText} like ${like})
		or exists (select 1 from ${ownerAgentRuns} join ${ownerAgentSessions} on ${ownerAgentSessions.runId} = ${ownerAgentRuns.id}
			where ${ownerAgentRuns.taskId} = ${ownerAgentTasks.id}
			and (${ownerAgentRuns.brief} like ${like} or ${ownerAgentSessions.messages}::text like ${like}))
	)`;
	const rows = await db
		.select({ id: ownerAgentTasks.id })
		.from(ownerAgentTasks)
		.where(
			before === undefined
				? named
				: and(named, lt(ownerAgentTasks.createdAt, before)),
		);
	const ids = rows.map((row) => row.id);
	if (ids.length === 0) return 0;
	const live = and(
		inArray(ownerAgentTasks.id, ids),
		sql`${ownerAgentTasks.finishedAt} is null`,
	);
	await db
		.update(ownerAgentTasks)
		.set({ state: "stopped", stopRequestedAt: now, finishedAt: now })
		.where(live);
	await db
		.update(ownerAgentRuns)
		.set({ state: "stopped", finishedAt: now })
		.where(
			and(
				inArray(ownerAgentRuns.taskId, ids),
				sql`${ownerAgentRuns.finishedAt} is null`,
			),
		);
	await blankTasks(db, ids, DELETED);
	// What these tasks taught a specialist may name the contact.
	await db
		.update(ownerAgentSpecialists)
		.set({ purpose: DELETED, instructions: DELETED })
		.where(inArray(ownerAgentSpecialists.createdByTaskId, ids));
	return ids.length;
}

async function blankTasks(
	db: DbOrTx,
	ids: readonly string[],
	marker: string,
): Promise<void> {
	if (ids.length === 0) return;
	const of = [...ids];
	await db
		.update(ownerAgentTasks)
		.set({ request: marker, finalText: null })
		.where(inArray(ownerAgentTasks.id, of));
	await db
		.update(ownerAgentSessions)
		.set({ messages: [], handover: null })
		.where(
			inArray(
				ownerAgentSessions.runId,
				db
					.select({ id: ownerAgentRuns.id })
					.from(ownerAgentRuns)
					.where(inArray(ownerAgentRuns.taskId, of)),
			),
		);
	await db
		.update(ownerAgentRuns)
		.set({ brief: marker, resultText: null })
		.where(inArray(ownerAgentRuns.taskId, of));
	await db
		.update(ownerAgentSteps)
		.set({ text: null, args: null, result: null })
		.where(inArray(ownerAgentSteps.taskId, of));
	await db
		.update(ownerAgentQuestions)
		.set({ question: marker, answer: null })
		.where(inArray(ownerAgentQuestions.taskId, of));
	await db
		.update(ownerAgentQuestions)
		.set({ state: "withdrawn" })
		.where(
			and(
				inArray(ownerAgentQuestions.taskId, of),
				eq(ownerAgentQuestions.state, "open"),
			),
		);
	await db
		.update(ownerAgentEvents)
		.set({ speak: marker })
		.where(inArray(ownerAgentEvents.taskId, of));
	// A blanked payload no longer matches any hash, so it can never be claimed or approved.
	await db
		.update(ownerAgentApprovals)
		.set({
			payloadText: marker,
			payloadHash: marker,
			payloadSha256: marker,
			summary: marker,
		})
		.where(
			and(
				inArray(ownerAgentApprovals.taskId, of),
				ne(ownerAgentApprovals.payloadText, marker),
			),
		);
}
