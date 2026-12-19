import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import {
	estimateAnswerOutcomes,
	estimateAnswers,
	estimates,
} from "../../db/schema.js";
import type {
	AnswerOutcome,
	EstimateAnswerKind,
} from "../../db/schema_quotes.js";
import { recordAudit } from "../audit.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";
import { done, type OwnerResult, refuse } from "../follow_ups/owner_common.js";
import { advanceLeadInTx } from "../lead_status.js";
import { customerEstimate } from "../quotes/customer_view.js";
import { lockEstimate } from "./estimates.js";

/*
 * Lane quotes (D-166). The owner's side of a customer's answer on an estimate's link. The site may
 * only record an answer; this applies it. An acceptance is applied when, with the estimate locked,
 * it names the estimate's current version, the estimate is still out with the customer (`sent`), its
 * last day was not over when the customer accepted, and the hash of what the customer was shown is
 * the hash of that version now. Otherwise it is kept as `stale`, with the reason, and the estimate is
 * not touched. A question is kept for the owner to answer. Every answer is settled once.
 *
 * Settling runs before the owner's estimate lists and answers are read (phone and computer), so the
 * owner always sees the estimate as the customer left it, and by itself on the owner's timers
 * (`settleAnswersTick`, FL-272, D-183): the owner server's day tick and the phone API's minute
 * tick, so an answer is applied within about a minute while either runs.
 */

export interface AnswerView {
	readonly id: string;
	readonly estimate_id: string;
	readonly estimate_number: number;
	readonly estimate_title: string;
	readonly version: number;
	readonly kind: EstimateAnswerKind;
	readonly signer_name: string | null;
	readonly question: string | null;
	readonly answered_at: Date;
	readonly outcome: AnswerOutcome | null;
	readonly detail: string | null;
	readonly seen: boolean;
}

async function settleOne(
	deps: ServiceDeps,
	answer: typeof estimateAnswers.$inferSelect,
): Promise<AnswerOutcome | undefined> {
	return inTransaction(deps, async (tx, txDeps) => {
		const row = await lockEstimate(tx, answer.estimateId);
		if (row === undefined) return undefined;
		// Two settlers lock the same estimate: the second finds the outcome and stops.
		const [already] = await tx
			.select({ outcome: estimateAnswerOutcomes.outcome })
			.from(estimateAnswerOutcomes)
			.where(eq(estimateAnswerOutcomes.answerId, answer.id));
		if (already !== undefined) return already.outcome;
		const at = deps.clock.now();
		const keep = async (outcome: AnswerOutcome, detail: string | null) => {
			await tx.insert(estimateAnswerOutcomes).values({
				answerId: answer.id,
				outcome,
				detail,
				settledAt: at,
			});
			return outcome;
		};
		if (answer.kind === "question") return keep("question", null);
		const shown = await customerEstimate(
			tx,
			deps.config.business.name,
			row.id,
			answer.version,
		);
		const stale =
			row.version !== answer.version
				? `It was accepted as version ${answer.version}; the estimate is at version ${row.version} now.`
				: row.state !== "sent"
					? `The estimate was ${row.state.replace("_", " ")} when the acceptance arrived.`
					: row.validUntil !== null && row.validUntil < answer.answeredAt
						? "Its last day was over when it was accepted."
						: shown === undefined || shown.version_hash !== answer.versionHash
							? "What the customer was shown is not the estimate as it stands."
							: undefined;
		if (stale !== undefined) {
			await recordAudit(tx, {
				actor_type: "system",
				action: "estimate_acceptance_stale",
				entity_type: "estimate",
				entity_id: row.id,
				data: { answer_id: answer.id, version: answer.version },
				at,
			});
			return keep("stale", stale);
		}
		await tx
			.update(estimates)
			.set({ state: "accepted", closedAt: at, updatedAt: at })
			.where(eq(estimates.id, row.id));
		if (row.leadId !== null) {
			const won = await advanceLeadInTx(
				tx,
				txDeps,
				row.leadId,
				"won",
				"system",
			);
			if (!won.ok)
				await recordAudit(tx, {
					actor_type: "system",
					action: "lead_not_won",
					entity_type: "lead",
					entity_id: row.leadId,
					data: { code: won.error.code },
					at,
				});
		}
		await recordAudit(tx, {
			actor_type: "system",
			action: "estimate_accepted",
			entity_type: "estimate",
			entity_id: row.id,
			data: {
				by: "customer_link",
				answer_id: answer.id,
				version: row.version,
				version_hash: answer.versionHash,
				total_minor: row.totalMinor,
			},
			at,
		});
		return keep("applied", null);
	});
}

/** Settles every answer not settled yet, oldest first. Returns how many were applied. */
export async function settleAnswers(
	deps: ServiceDeps,
): Promise<{ applied: number; stale: number; questions: number }> {
	const waiting = await deps.db
		.select({ answer: estimateAnswers })
		.from(estimateAnswers)
		.leftJoin(
			estimateAnswerOutcomes,
			eq(estimateAnswerOutcomes.answerId, estimateAnswers.id),
		)
		.where(isNull(estimateAnswerOutcomes.answerId))
		.orderBy(asc(estimateAnswers.answeredAt))
		.limit(200);
	const counts = { applied: 0, stale: 0, questions: 0 };
	for (const { answer } of waiting) {
		const outcome = await settleOne(deps, answer);
		if (outcome === "applied") counts.applied++;
		else if (outcome === "stale") counts.stale++;
		else if (outcome === "question") counts.questions++;
	}
	return counts;
}

/**
 * The background settler (FL-272): the same settling, for a timer. Never throws: a failure answers
 * null and the next tick tries again (every answer is settled once, whoever settles it).
 */
export async function settleAnswersTick(
	deps: ServiceDeps,
): Promise<{ applied: number; stale: number; questions: number } | null> {
	try {
		return await settleAnswers(deps);
	} catch {
		return null;
	}
}

/** Answers, newest first: of one estimate, or the ones the owner has not looked at. */
export async function listAnswers(
	deps: ServiceDeps,
	which: { estimate_id: string } | { unseen: true } | { all: true },
): Promise<AnswerView[]> {
	if ("estimate_id" in which && !isUuid(which.estimate_id)) return [];
	const rows = await deps.db
		.select({
			answer: estimateAnswers,
			outcome: estimateAnswerOutcomes,
			number: estimates.number,
			title: estimates.title,
		})
		.from(estimateAnswers)
		.innerJoin(estimates, eq(estimates.id, estimateAnswers.estimateId))
		.leftJoin(
			estimateAnswerOutcomes,
			eq(estimateAnswerOutcomes.answerId, estimateAnswers.id),
		)
		.where(
			"estimate_id" in which
				? eq(estimateAnswers.estimateId, which.estimate_id)
				: "unseen" in which
					? isNull(estimateAnswerOutcomes.seenAt)
					: undefined,
		)
		.orderBy(desc(estimateAnswers.answeredAt))
		.limit(100);
	return rows.map(({ answer, outcome, number, title }) => ({
		id: answer.id,
		estimate_id: answer.estimateId,
		estimate_number: number,
		estimate_title: title,
		version: answer.version,
		kind: answer.kind,
		signer_name: answer.signerName,
		question: answer.question,
		answered_at: answer.answeredAt,
		outcome: outcome?.outcome ?? null,
		detail: outcome?.detail ?? null,
		seen: outcome?.seenAt != null,
	}));
}

/** The owner has looked at these answers (settled ones only). */
export async function markAnswersSeen(
	deps: ServiceDeps,
	ids: readonly string[],
): Promise<OwnerResult<{ seen: number }>> {
	const wanted = ids.filter(isUuid);
	if (wanted.length === 0 || wanted.length !== ids.length)
		return refuse("not_found", "There is no such answer.");
	const changed = await deps.db
		.update(estimateAnswerOutcomes)
		.set({ seenAt: deps.clock.now() })
		.where(
			and(
				inArray(estimateAnswerOutcomes.answerId, wanted),
				isNull(estimateAnswerOutcomes.seenAt),
			),
		)
		.returning({ id: estimateAnswerOutcomes.answerId });
	return done({ seen: changed.length });
}
