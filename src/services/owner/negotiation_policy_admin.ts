import { asc, eq } from "drizzle-orm";
import { negotiationPolicies } from "../../db/schema.js";
import {
	type CatalogIssue,
	type NegotiationPolicy,
	parseNegotiationPolicy,
	validatePolicyAgainstCatalog,
} from "../../domain/pricing/index.js";
import { err, ok, type Result } from "../../domain/shared/result.js";
import { recordAudit } from "../audit.js";
import { listActiveCatalogForPolicyCheck } from "../catalog.js";
import { inTransaction, type ServiceDeps } from "../deps.js";

/**
 * OWNER ONLY, as negotiation_policy.ts: what the owner's policy command needs around the
 * activation itself. Nothing here activates a version.
 */
export type PolicyRow = typeof negotiationPolicies.$inferSelect;

export type PreviewError =
	| { code: "invalid_policy"; issues: string[] }
	| { code: "catalog_issues"; issues: CatalogIssue[] };

/** Parses the rules and runs the activation's catalog check; writes nothing. */
export async function previewNegotiationPolicy(
	deps: ServiceDeps,
	rules: unknown,
): Promise<Result<NegotiationPolicy, PreviewError>> {
	const parsed = parseNegotiationPolicy(rules);
	if (!parsed.ok) return parsed;
	const issues = validatePolicyAgainstCatalog(
		parsed.value,
		await listActiveCatalogForPolicyCheck(deps),
	);
	return issues.length > 0
		? err({ code: "catalog_issues", issues })
		: ok(parsed.value);
}

export type DraftError =
	| { code: "invalid_policy"; issues: string[] }
	| { code: "version_used"; version: number };

/**
 * Stores the rules as the draft of their version. A draft may be corrected; a version that was
 * ever active is history and is never written again.
 */
export async function saveDraftNegotiationPolicy(
	deps: ServiceDeps,
	rules: unknown,
): Promise<Result<{ policy_id: string; version: number }, DraftError>> {
	const parsed = parseNegotiationPolicy(rules);
	if (!parsed.ok) return parsed;
	const policy = parsed.value;
	return inTransaction(deps, async (tx, txDeps) => {
		const now = deps.clock.now();
		const [existing] = await tx
			.select()
			.from(negotiationPolicies)
			.where(eq(negotiationPolicies.version, policy.version))
			.for("update");
		if (existing !== undefined && existing.status !== "draft")
			return err({ code: "version_used" as const, version: policy.version });
		const policy_id = existing?.id ?? txDeps.ids.uuid();
		if (existing === undefined)
			await tx.insert(negotiationPolicies).values({
				id: policy_id,
				version: policy.version,
				status: "draft",
				rules: policy,
				createdAt: now,
			});
		else
			await tx
				.update(negotiationPolicies)
				.set({ rules: policy })
				.where(eq(negotiationPolicies.id, policy_id));
		await recordAudit(tx, {
			actor_type: "owner",
			action: "negotiation_policy_drafted",
			entity_type: "negotiation_policy",
			entity_id: policy_id,
			data: { version: policy.version },
			at: now,
		});
		return ok({ policy_id, version: policy.version });
	});
}

/** Retires the active version, if any: negotiation is off again from the next offer on. */
export async function deactivateNegotiationPolicy(
	deps: ServiceDeps,
): Promise<{ version: number } | undefined> {
	return inTransaction(deps, async (tx) => {
		const [retired] = await tx
			.update(negotiationPolicies)
			.set({ status: "retired" })
			.where(eq(negotiationPolicies.status, "active"))
			.returning({
				id: negotiationPolicies.id,
				version: negotiationPolicies.version,
			});
		if (retired === undefined) return undefined;
		await recordAudit(tx, {
			actor_type: "owner",
			action: "negotiation_policy_deactivated",
			entity_type: "negotiation_policy",
			entity_id: retired.id,
			data: { version: retired.version },
			at: deps.clock.now(),
		});
		return { version: retired.version };
	});
}

/** Every stored version, oldest first. */
export async function listNegotiationPolicies(
	deps: ServiceDeps,
): Promise<PolicyRow[]> {
	return deps.db
		.select()
		.from(negotiationPolicies)
		.orderBy(asc(negotiationPolicies.version));
}
