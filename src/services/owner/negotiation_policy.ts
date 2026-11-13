import { eq } from "drizzle-orm";
import { negotiationPolicies } from "../../db/schema.js";
import {
	type CatalogIssue,
	parseNegotiationPolicy,
	validatePolicyAgainstCatalog,
} from "../../domain/pricing/index.js";
import { err, ok, type Result } from "../../domain/shared/result.js";
import { recordAudit } from "../audit.js";
import { listActiveCatalogForPolicyCheck } from "../catalog.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";

export type ActivationError =
	| { code: "not_found" }
	| { code: "not_draft" }
	| { code: "invalid_policy"; issues: string[] }
	| { code: "catalog_issues"; issues: CatalogIssue[] };

type Activated = {
	policy_id: string;
	version: number;
	retired_version: number | null;
};

type Refusal = {
	refused: ActivationError;
	version: number | null;
	policy_id?: string;
};

function issueCount(error: ActivationError): number {
	return "issues" in error ? error.issues.length : 0;
}

/**
 * OWNER ONLY. Activates a draft negotiation policy: the rules must parse, carry the
 * row's version, and pass the catalog check (O-3) against the active catalog, read in
 * the same transaction. The current active policy, if any, is retired. A refusal leaves
 * every row unchanged and is audited after the transaction, so the audit persists.
 */
export async function activateNegotiationPolicy(
	deps: ServiceDeps,
	input: { policy_id: string; approved_by: string },
): Promise<Result<Activated, ActivationError>> {
	const outcome = await inTransaction(
		deps,
		async (tx, txDeps): Promise<Activated | Refusal> => {
			if (!isUuid(input.policy_id)) {
				return { refused: { code: "not_found" }, version: null };
			}
			const [row] = await tx
				.select()
				.from(negotiationPolicies)
				.where(eq(negotiationPolicies.id, input.policy_id))
				.for("update");
			if (row === undefined) {
				return { refused: { code: "not_found" }, version: null };
			}
			const refuse = (refused: ActivationError): Refusal => ({
				refused,
				version: row.version,
				policy_id: row.id,
			});
			if (row.status !== "draft") return refuse({ code: "not_draft" });
			const parsed = parseNegotiationPolicy(row.rules);
			if (!parsed.ok) {
				return refuse({ code: "invalid_policy", issues: parsed.error.issues });
			}
			if (parsed.value.version !== row.version) {
				return refuse({
					code: "invalid_policy",
					issues: ["version: does not match the row"],
				});
			}
			const issues = validatePolicyAgainstCatalog(
				parsed.value,
				await listActiveCatalogForPolicyCheck(txDeps),
			);
			if (issues.length > 0) return refuse({ code: "catalog_issues", issues });

			const now = deps.clock.now();
			const retired = await tx
				.update(negotiationPolicies)
				.set({ status: "retired" })
				.where(eq(negotiationPolicies.status, "active"))
				.returning({ version: negotiationPolicies.version });
			await tx
				.update(negotiationPolicies)
				.set({
					status: "active",
					approvedBy: input.approved_by,
					approvedAt: now,
				})
				.where(eq(negotiationPolicies.id, row.id));
			const retired_version = retired[0]?.version ?? null;
			await recordAudit(tx, {
				actor_type: "owner",
				action: "negotiation_policy_activated",
				entity_type: "negotiation_policy",
				entity_id: row.id,
				data: { version: row.version, retired_version },
				at: now,
			});
			return { policy_id: row.id, version: row.version, retired_version };
		},
	);
	if ("refused" in outcome) {
		await recordAudit(deps.db, {
			actor_type: "owner",
			action: "negotiation_policy_activation_refused",
			entity_type: "negotiation_policy",
			...(outcome.policy_id === undefined
				? {}
				: { entity_id: outcome.policy_id }),
			data: {
				version: outcome.version,
				code: outcome.refused.code,
				issue_count: issueCount(outcome.refused),
			},
			at: deps.clock.now(),
		});
		return err(outcome.refused);
	}
	return ok(outcome);
}
