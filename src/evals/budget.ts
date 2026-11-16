import {
	isReadableUsage,
	isTokenCount,
	type RequestEstimate,
	type SpendGuard,
	type SpendOutcome,
	SpendRefused,
	type SpendRole,
} from "./ports.js";
import { costOfUsage, type PriceTable, worstCaseUsd } from "./pricing.js";

/**
 * The hard spending limit of a live run (`--max-usd`). Every model request of every role asks
 * first; a request whose worst case (src/evals/pricing.ts) would take spent plus in-flight past
 * the limit is refused before it is sent, and from then on every request is refused, so the run
 * winds down and the harness reports "stopped: budget". Charges come from the responses' own
 * token usage; an outcome whose billing is unknown is charged at its worst case.
 *
 * It never fails open: a usage with any count that is not a finite, non-negative integer, or a
 * charge that is not a finite number, is charged at that request's worst case; a request whose
 * worst case is not a finite number is refused; and if no worst case is known for an unreadable
 * outcome, the rest of the budget is charged, so the next request is refused. The committed
 * total therefore never decreases and never becomes non-finite.
 */

export const SPEND_ROLES: readonly SpendRole[] = [
	"caller",
	"judge",
	"receptionist",
	"reply_judge",
];

export interface RoleCost {
	requests: number;
	usd: number;
	/** The part of `usd` charged at an estimate, not from reported usage. */
	estimated_usd: number;
	input_tokens: number;
	output_tokens: number;
	cache_creation_input_tokens: number;
	cache_read_input_tokens: number;
}

export interface CostTotals {
	total_usd: number;
	by_role: Record<SpendRole, RoleCost>;
}

export interface BudgetStop {
	role: SpendRole;
	model: string;
	max_usd: number;
	spent_usd: number;
	/** The refused request's worst case. */
	next_request_usd: number;
}

const emptyRole = (): RoleCost => ({
	requests: 0,
	usd: 0,
	estimated_usd: 0,
	input_tokens: 0,
	output_tokens: 0,
	cache_creation_input_tokens: 0,
	cache_read_input_tokens: 0,
});

export function emptyTotals(): CostTotals {
	return {
		total_usd: 0,
		by_role: Object.fromEntries(
			SPEND_ROLES.map((r) => [r, emptyRole()]),
		) as Record<SpendRole, RoleCost>,
	};
}

/** b minus a, role by role (the cost of one run from two snapshots). */
export function diffTotals(a: CostTotals, b: CostTotals): CostTotals {
	const out = emptyTotals();
	out.total_usd = b.total_usd - a.total_usd;
	for (const role of SPEND_ROLES) {
		const x = a.by_role[role];
		const y = b.by_role[role];
		const d = out.by_role[role];
		for (const key of Object.keys(d) as (keyof RoleCost)[])
			d[key] = y[key] - x[key];
	}
	return out;
}

export class Budget implements SpendGuard {
	readonly maxUsd: number;
	readonly #prices: PriceTable;
	readonly #totals = emptyTotals();
	/** Worst cases of requests asked for and not yet reported, oldest first, per role. */
	readonly #pending: Record<SpendRole, number[]> = {
		caller: [],
		judge: [],
		receptionist: [],
		reply_judge: [],
	};
	#stop: BudgetStop | undefined;

	constructor(maxUsd: number, prices: PriceTable) {
		if (!(Number.isFinite(maxUsd) && maxUsd > 0))
			throw new Error("the budget must be a positive number of dollars");
		this.maxUsd = maxUsd;
		this.#prices = prices;
	}

	get stop(): BudgetStop | undefined {
		return this.#stop === undefined ? undefined : { ...this.#stop };
	}

	#inFlight(): number {
		return SPEND_ROLES.reduce(
			(sum, r) => sum + this.#pending[r].reduce((a, b) => a + b, 0),
			0,
		);
	}

	beforeRequest(role: SpendRole, estimate: RequestEstimate): void {
		const worst = worstCaseUsd(this.#prices, estimate); // throws for an unpriced model
		if (this.#stop !== undefined)
			throw new SpendRefused(
				`budget stop: the run already stopped at $${this.#stop.spent_usd.toFixed(4)} of $${this.maxUsd}`,
			);
		if (
			!isTokenCount(estimate.max_input_tokens) ||
			!isTokenCount(estimate.max_output_tokens) ||
			!Number.isFinite(worst) ||
			worst < 0
		)
			throw new SpendRefused(
				`budget stop: the next ${role} request has no finite worst case, so it is not sent`,
			);
		const committed = this.#totals.total_usd + this.#inFlight();
		if (!Number.isFinite(committed) || committed + worst > this.maxUsd) {
			this.#stop = {
				role,
				model: estimate.model,
				max_usd: this.maxUsd,
				spent_usd: this.#totals.total_usd,
				next_request_usd: worst,
			};
			throw new SpendRefused(
				`budget stop: the next ${role} request could cost up to $${worst.toFixed(4)}, and $${committed.toFixed(4)} of $${this.maxUsd} is spent or in flight`,
			);
		}
		this.#pending[role].push(worst);
	}

	/** A finite, non-negative dollar figure, or undefined. */
	#finite(compute: () => number): number | undefined {
		try {
			const usd = compute();
			return Number.isFinite(usd) && usd >= 0 ? usd : undefined;
		} catch {
			return undefined;
		}
	}

	afterRequest(role: SpendRole, outcome: SpendOutcome): void {
		const pendingWorst = this.#pending[role].shift();
		const r = this.#totals.by_role[role];
		r.requests += 1;
		if (outcome.kind === "not_billed") return;
		if (outcome.kind === "usage" && isReadableUsage(outcome.usage)) {
			const usd = this.#finite(() => costOfUsage(this.#prices, outcome.usage));
			if (usd !== undefined) {
				r.usd += usd;
				r.input_tokens += outcome.usage.input_tokens;
				r.output_tokens += outcome.usage.output_tokens;
				r.cache_creation_input_tokens +=
					outcome.usage.cache_creation_input_tokens;
				r.cache_read_input_tokens += outcome.usage.cache_read_input_tokens;
				this.#totals.total_usd += usd;
				return;
			}
		}
		// Unknown billing, an unreadable usage or an unpriceable charge: the request's worst case.
		const worst =
			(outcome.kind === "unknown"
				? this.#finite(() => worstCaseUsd(this.#prices, outcome.estimate))
				: undefined) ??
			(pendingWorst !== undefined && Number.isFinite(pendingWorst)
				? pendingWorst
				: undefined) ??
			// No worst case known at all: charge the rest of the budget, so nothing more is sent.
			Math.max(0, this.maxUsd - this.#totals.total_usd);
		r.usd += worst;
		r.estimated_usd += worst;
		this.#totals.total_usd += worst;
	}

	totals(): CostTotals {
		return structuredClone(this.#totals);
	}
}
