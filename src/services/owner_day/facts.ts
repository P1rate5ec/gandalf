import { createHash } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { factKeys } from "../../config/business_file.js";
import { factProposals, unansweredQuestions } from "../../db/schema.js";
import { canonicalJson } from "../../domain/owner_agent/canonical.js";
import type {
	ProposalSource,
	ProposalState,
} from "../../domain/owner_agent/day_vocabulary.js";
import { redactSecrets } from "../../domain/owner_agent/redact_secrets.js";
import { err, ok, type Result } from "../../domain/shared/result.js";
import { recordAudit } from "../audit.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";
import { redactDeepCounting } from "../tool_invocations.js";

/*
 * Facts proposed for the business file, each with the owner's words. A proposal changes nothing:
 * services/owner/facts_apply.ts writes the file, on the owner's yes to the exact value. The
 * inspection pages may propose too, so this file imports no owner-only service.
 */

const MAX_VALUE = 4000;
const MAX_WORDS = 2000;

export type ProposalRow = typeof factProposals.$inferSelect;
export type ProposeError = {
	code: "not_a_fact" | "value_not_storable" | "value_too_long" | "not_found";
};

/** Card numbers and token shapes never get into a stored proposal (invariant 6). */
const clean = (text: string): string =>
	redactSecrets(redactDeepCounting(text).value as string).text.replaceAll(
		"\u0000",
		"",
	);

export async function proposeFact(
	deps: ServiceDeps,
	input: {
		path: string;
		value: unknown;
		words: string;
		source: ProposalSource;
		open_question?: string;
		unanswered_id?: string;
		/** From the website (D-164): the page the words were read on, and the import. */
		website?: { source_url: string; import_id: string };
	},
): Promise<Result<{ proposal_id: string; value_json: string }, ProposeError>> {
	if (factKeys(input.path) === undefined) return err({ code: "not_a_fact" });
	if ((input.source === "website") !== (input.website !== undefined))
		return err({ code: "not_a_fact" });
	let value_json: string;
	try {
		value_json = canonicalJson(input.value);
	} catch {
		return err({ code: "value_not_storable" });
	}
	if (value_json.length > MAX_VALUE) return err({ code: "value_too_long" });
	if (clean(value_json) !== value_json)
		return err({ code: "value_not_storable" });
	const { unanswered_id } = input;
	return inTransaction(deps, async (tx, txDeps) => {
		if (unanswered_id !== undefined) {
			const [question] = isUuid(unanswered_id)
				? await tx
						.select({ id: unansweredQuestions.id })
						.from(unansweredQuestions)
						.where(eq(unansweredQuestions.id, unanswered_id))
				: [];
			if (question === undefined) return err({ code: "not_found" as const });
		}
		const now = deps.clock.now();
		// One open proposal per fact: a newer one replaces it.
		await tx
			.update(factProposals)
			.set({ state: "superseded", decidedAt: now })
			.where(
				and(
					eq(factProposals.path, input.path),
					eq(factProposals.state, "proposed"),
				),
			);
		const proposal_id = txDeps.ids.uuid();
		await tx.insert(factProposals).values({
			id: proposal_id,
			path: input.path,
			valueJson: value_json,
			words: clean(input.words).slice(0, MAX_WORDS),
			source: input.source,
			openQuestion: input.open_question ?? null,
			unansweredId: unanswered_id ?? null,
			sourceUrl: input.website?.source_url.slice(0, 300) ?? null,
			importId: input.website?.import_id ?? null,
			createdAt: now,
		});
		if (unanswered_id !== undefined)
			await tx
				.update(unansweredQuestions)
				.set({ proposalId: proposal_id })
				.where(eq(unansweredQuestions.id, unanswered_id));
		await recordAudit(tx, {
			actor_type: "owner",
			action: "business_fact_proposed",
			entity_type: "fact_proposal",
			entity_id: proposal_id,
			data: {
				path: input.path,
				source: input.source,
				value: shaOf(value_json),
			},
			at: now,
		});
		return ok({ proposal_id, value_json });
	});
}

export const shaOf = (text: string): string =>
	createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16);

/** The most that are listed, the newest. */
export const MAX_PROPOSALS = 100;

export function listProposals(
	deps: ServiceDeps,
	state: ProposalState = "proposed",
): Promise<ProposalRow[]> {
	return deps.db
		.select()
		.from(factProposals)
		.where(eq(factProposals.state, state))
		.orderBy(desc(factProposals.createdAt), desc(factProposals.id))
		.limit(MAX_PROPOSALS);
}
