import { parseEstimateProposal } from "../../domain/office/estimate_proposal.js";
import type {
	DrafterFailure,
	DrafterInput,
	DrafterResult,
	EstimateDrafter,
} from "./port.js";

type Step = Record<string, unknown> | { readonly fail: DrafterFailure };

/** For tests and the test drive: one queued proposal per call; then it fails. */
export class ScriptedEstimateDrafter implements EstimateDrafter {
	readonly name = "scripted";
	readonly requests: DrafterInput[] = [];
	readonly #steps: Step[];

	constructor(steps: readonly Step[]) {
		this.#steps = [...steps];
	}

	async draft(
		input: DrafterInput,
		_signal: AbortSignal,
	): Promise<DrafterResult> {
		this.requests.push(input);
		const step = this.#steps.shift();
		if (step === undefined) return { ok: false, code: "provider_error" };
		if ("fail" in step) return { ok: false, code: step.fail as DrafterFailure };
		const proposal = parseEstimateProposal(step);
		return proposal === undefined
			? { ok: false, code: "bad_answer" }
			: { ok: true, proposal };
	}
}
