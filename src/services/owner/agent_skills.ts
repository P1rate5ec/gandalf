import { asc, eq, inArray } from "drizzle-orm";
import type { SkillStore } from "../../adapters/skills/port.js";
import { ownerAgentSkills } from "../../db/schema.js";
import { recordAudit } from "../audit.js";
import { inTransaction, type ServiceDeps } from "../deps.js";
import { recordEvent } from "./agent_events.js";
import { scrubText } from "./agent_redact.js";

/*
 * Skills found for the owner's agents. A row is for one exact content hash: quarantined until
 * the owner approves that hash (through an approval like any other), and re-hashed at each use.
 */

export type SkillRow = typeof ownerAgentSkills.$inferSelect;

export function listSkills(deps: ServiceDeps): Promise<SkillRow[]> {
	return deps.db
		.select()
		.from(ownerAgentSkills)
		.orderBy(asc(ownerAgentSkills.createdAt))
		.limit(200);
}

export async function skillByHash(
	deps: ServiceDeps,
	sha256: string,
): Promise<SkillRow | undefined> {
	const [row] = await deps.db
		.select()
		.from(ownerAgentSkills)
		.where(eq(ownerAgentSkills.contentSha256, sha256));
	return row;
}

/** Records a quarantined skill; the same bytes are the same row, whatever its state. */
export async function recordQuarantined(
	deps: ServiceDeps,
	input: {
		task_id: string;
		run_id: string;
		name: string;
		source: string;
		description: string;
		content_sha256: string;
		findings: unknown;
	},
): Promise<SkillRow> {
	return inTransaction(deps, async (tx, txDeps) => {
		const [row] = await tx
			.insert(ownerAgentSkills)
			.values({
				id: txDeps.ids.uuid(),
				// It is read by a model as a name: plain characters only.
				name: input.name.replace(/[^A-Za-z0-9 ._-]/g, "").slice(0, 60),
				source: scrubText(input.source).slice(0, 300),
				description: scrubText(input.description).slice(0, 1000),
				contentSha256: input.content_sha256,
				findings: input.findings,
				state: "quarantined",
				createdAt: deps.clock.now(),
			})
			.onConflictDoNothing()
			.returning();
		if (row !== undefined) {
			await recordEvent(tx, deps, {
				task_id: input.task_id,
				run_id: input.run_id,
				kind: "skill_quarantined",
				ref_id: row.id,
				speak:
					"I found a skill and put it in quarantine. It needs your approval.",
			});
			return row;
		}
		const existing = await skillByHash(txDeps, input.content_sha256);
		if (existing === undefined) throw new Error("recordQuarantined: lost row");
		return existing;
	});
}

/** Run only by an approved `approve_skill` call: the registry claimed the owner's approval. */
export async function admitSkill(
	deps: ServiceDeps,
	sha256: string,
): Promise<boolean> {
	const rows = await deps.db
		.update(ownerAgentSkills)
		.set({ state: "approved", decidedAt: deps.clock.now() })
		.where(eq(ownerAgentSkills.contentSha256, sha256))
		.returning({ id: ownerAgentSkills.id });
	const id = rows[0]?.id;
	if (id === undefined) return false;
	await recordAudit(deps.db, {
		actor_type: "owner",
		action: "owner_skill_approved",
		entity_type: "owner_agent_skill",
		entity_id: id,
		data: { content_sha256: sha256 },
		at: deps.clock.now(),
	});
	return true;
}

/** A specialist's skills as text: approved hashes whose bytes still match, and no other. */
export async function attachedSkills(
	deps: ServiceDeps,
	store: SkillStore | undefined,
	hashes: readonly string[],
): Promise<{ name: string; text: string }[]> {
	if (store === undefined || hashes.length === 0) return [];
	const rows = await deps.db
		.select()
		.from(ownerAgentSkills)
		.where(inArray(ownerAgentSkills.contentSha256, [...hashes]));
	// In the order of the hashes given (the specialist's own), not the database's: the skills
	// sit in the cached system prompt, so their order must not change between requests.
	const byHash = new Map(rows.map((row) => [row.contentSha256, row]));
	const out: { name: string; text: string }[] = [];
	for (const hash of new Set(hashes)) {
		const row = byHash.get(hash);
		if (row === undefined || row.state !== "approved") continue;
		const files = await store.read(row.contentSha256);
		if (files === undefined) continue;
		out.push({
			name: row.name,
			text: files.map((f) => `# ${f.path}\n${f.text}`).join("\n\n"),
		});
	}
	return out;
}
