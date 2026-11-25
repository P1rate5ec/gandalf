import { and, eq } from "drizzle-orm";
import { type WriteError, writeFacts } from "../../config/business_file.js";
import { factProposals, unansweredQuestions } from "../../db/schema.js";
import { err, ok, type Result } from "../../domain/shared/result.js";
import { recordAudit } from "../audit.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";
import { shaOf } from "../owner_day/facts.js";

/*
 * OWNER ONLY. The one place a proposal becomes a fact: after the owner's yes to the exact path
 * and value, the file is written whole and valid, with the version before it kept. The file is
 * written first; asked again after a failure, the file already says so and the row catches up.
 */

export type ApplyError = {
	code: "not_found" | "not_open" | "changed" | WriteError;
	message?: string;
};

export function confirmFact(
	deps: ServiceDeps,
	input: {
		proposal_id: string;
		/** What the owner was shown. */
		path: string;
		value_json: string;
		file: string;
		client_file?: boolean;
	},
): Promise<
	Result<{ path: string; sha256: string; previous: string | null }, ApplyError>
> {
	return inTransaction(deps, async (tx) => {
		if (!isUuid(input.proposal_id)) return err({ code: "not_found" as const });
		const [row] = await tx
			.select()
			.from(factProposals)
			.where(eq(factProposals.id, input.proposal_id))
			.for("update");
		if (row === undefined) return err({ code: "not_found" as const });
		if (row.state !== "proposed") return err({ code: "not_open" as const });
		if (row.path !== input.path || row.valueJson !== input.value_json)
			return err({ code: "changed" as const });
		const now = deps.clock.now();
		const written = writeFacts(
			input.file,
			[{ path: row.path, value: JSON.parse(row.valueJson) as unknown }],
			{ now, ...(input.client_file === true ? { client_file: true } : {}) },
		);
		if (!written.ok)
			return err({ code: written.code, message: written.message });
		await tx
			.update(factProposals)
			.set({ state: "confirmed", decidedAt: now, fileSha256: written.sha256 })
			.where(eq(factProposals.id, row.id));
		if (row.unansweredId !== null)
			await tx
				.update(unansweredQuestions)
				.set({ state: "answered" })
				.where(
					and(
						eq(unansweredQuestions.id, row.unansweredId),
						eq(unansweredQuestions.state, "open"),
					),
				);
		await recordAudit(tx, {
			actor_type: "owner",
			action: "business_fact_confirmed",
			entity_type: "fact_proposal",
			entity_id: row.id,
			data: {
				path: row.path,
				value: shaOf(row.valueJson),
				file: written.sha256.slice(0, 16),
			},
			at: now,
		});
		return ok({
			path: row.path,
			sha256: written.sha256,
			previous: written.previous ?? null,
		});
	});
}

export async function declineFact(
	deps: ServiceDeps,
	proposal_id: string,
): Promise<Result<{ proposal_id: string }, ApplyError>> {
	if (!isUuid(proposal_id)) return err({ code: "not_found" });
	const now = deps.clock.now();
	return inTransaction(deps, async (tx) => {
		const [row] = await tx
			.update(factProposals)
			.set({ state: "declined", decidedAt: now })
			.where(
				and(
					eq(factProposals.id, proposal_id),
					eq(factProposals.state, "proposed"),
				),
			)
			.returning({ id: factProposals.id, path: factProposals.path });
		if (row === undefined) return err({ code: "not_open" as const });
		await recordAudit(tx, {
			actor_type: "owner",
			action: "business_fact_declined",
			entity_type: "fact_proposal",
			entity_id: row.id,
			data: { path: row.path },
			at: now,
		});
		return ok({ proposal_id });
	});
}

/** The owner does not want this question answered by the receptionist. */
export async function dismissUnanswered(
	deps: ServiceDeps,
	question_id: string,
): Promise<Result<{ question_id: string }, ApplyError>> {
	if (!isUuid(question_id)) return err({ code: "not_found" });
	const rows = await deps.db
		.update(unansweredQuestions)
		.set({ state: "dismissed" })
		.where(
			and(
				eq(unansweredQuestions.id, question_id),
				eq(unansweredQuestions.state, "open"),
			),
		)
		.returning({ id: unansweredQuestions.id });
	if (rows.length === 0) return err({ code: "not_open" });
	await recordAudit(deps.db, {
		actor_type: "owner",
		action: "unanswered_question_dismissed",
		entity_type: "unanswered_question",
		entity_id: question_id,
		at: deps.clock.now(),
	});
	return ok({ question_id });
}
