import { asc, eq, sql } from "drizzle-orm";
import { ownerAgentSpecialists } from "../../db/schema.js";
import { err, ok, type Result } from "../../domain/shared/result.js";
import { recordAudit } from "../audit.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";
import { requireLiveTask } from "./agent_live.js";
import { scrubText } from "./agent_redact.js";

/*
 * The stockpile of specialists: name, purpose, instructions, tools, skills, usage. Instructions
 * may be written by a model, so they are never authority: a specialist's tools are cut to the
 * owner registry when it runs, and every gated act still needs the owner's approval.
 */

export const MAX_SPECIALISTS = 200;

export type SpecialistRow = typeof ownerAgentSpecialists.$inferSelect;

export interface SpecialistInput {
	name: string;
	purpose: string;
	instructions: string;
	tools: readonly string[];
	skills?: readonly string[] | undefined;
}

/** Creates a specialist, or returns the one that already has the name (it is not changed). */
export async function createSpecialist(
	deps: ServiceDeps,
	input: SpecialistInput,
	task_id?: string,
): Promise<{ specialist: SpecialistRow; created: boolean } | undefined> {
	const existing = await findSpecialist(deps, input.name);
	if (existing !== undefined) return { specialist: existing, created: false };
	const [n] = await deps.db
		.select({ n: sql<number>`count(*)::int` })
		.from(ownerAgentSpecialists);
	if ((n?.n ?? 0) >= MAX_SPECIALISTS) return undefined;
	const now = deps.clock.now();
	const [row] = await inTransaction(deps, async (tx) => {
		if (task_id !== undefined) await requireLiveTask(tx, task_id);
		return tx
			.insert(ownerAgentSpecialists)
			.values({
				id: deps.ids.uuid(),
				name: input.name,
				purpose: scrubText(input.purpose).slice(0, 500),
				instructions: scrubText(input.instructions).slice(0, 8000),
				tools: [...new Set(input.tools)],
				skills: [...new Set(input.skills ?? [])],
				createdByTaskId: task_id ?? null,
				createdAt: now,
			})
			.onConflictDoNothing()
			.returning();
	});
	if (row === undefined) {
		const raced = await findSpecialist(deps, input.name);
		return raced && { specialist: raced, created: false };
	}
	await recordAudit(deps.db, {
		actor_type: "owner",
		action: "owner_specialist_created",
		entity_type: "owner_agent_specialist",
		entity_id: row.id,
		data: { tools: row.tools },
		at: now,
	});
	return { specialist: row, created: true };
}

/** Adds tools to one specialist, up to the provider's limit. The caller holds the owner's yes. */
export async function extendSpecialist(
	deps: ServiceDeps,
	input: { specialist: string; add_tools: readonly string[] },
	max_tools: number,
	task_id?: string,
): Promise<Result<SpecialistRow, { code: "not_found" | "too_many_tools" }>> {
	return inTransaction(deps, async (tx) => {
		if (task_id !== undefined) await requireLiveTask(tx, task_id);
		const [row] = await tx
			.select()
			.from(ownerAgentSpecialists)
			.where(eq(ownerAgentSpecialists.name, input.specialist))
			.for("update");
		if (row === undefined) return err({ code: "not_found" as const });
		const tools = [...new Set([...row.tools, ...input.add_tools])];
		if (tools.length > max_tools)
			return err({ code: "too_many_tools" as const });
		await tx
			.update(ownerAgentSpecialists)
			.set({ tools })
			.where(eq(ownerAgentSpecialists.id, row.id));
		await recordAudit(tx, {
			actor_type: "owner",
			action: "owner_specialist_extended",
			entity_type: "owner_agent_specialist",
			entity_id: row.id,
			data: { added: [...input.add_tools] },
			at: deps.clock.now(),
		});
		return ok({ ...row, tools });
	});
}

export async function findSpecialist(
	deps: ServiceDeps,
	name: string,
): Promise<SpecialistRow | undefined> {
	const [row] = await deps.db
		.select()
		.from(ownerAgentSpecialists)
		.where(eq(ownerAgentSpecialists.name, name));
	return row;
}

export async function getSpecialist(
	deps: ServiceDeps,
	id: string,
): Promise<SpecialistRow | undefined> {
	if (!isUuid(id)) return undefined;
	const [row] = await deps.db
		.select()
		.from(ownerAgentSpecialists)
		.where(eq(ownerAgentSpecialists.id, id));
	return row;
}

export function listSpecialists(deps: ServiceDeps): Promise<SpecialistRow[]> {
	return deps.db
		.select()
		.from(ownerAgentSpecialists)
		.orderBy(asc(ownerAgentSpecialists.name))
		.limit(MAX_SPECIALISTS);
}

export async function noteSpecialistUse(
	deps: ServiceDeps,
	id: string,
): Promise<void> {
	await deps.db
		.update(ownerAgentSpecialists)
		.set({
			useCount: sql`${ownerAgentSpecialists.useCount} + 1`,
			lastUsedAt: deps.clock.now(),
		})
		.where(eq(ownerAgentSpecialists.id, id));
}
