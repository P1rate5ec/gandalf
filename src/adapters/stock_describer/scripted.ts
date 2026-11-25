import { parseStockProposal } from "../../domain/resale/proposal.js";
import type {
	DescriberFailure,
	DescriberInput,
	DescriberResult,
	StockDescriber,
} from "./port.js";

type Step = Record<string, unknown> | { readonly fail: DescriberFailure };

/** For tests and the test drive: one queued proposal per call; then it fails. */
export class ScriptedStockDescriber implements StockDescriber {
	readonly name = "scripted";
	readonly requests: DescriberInput[] = [];
	readonly #steps: Step[];

	constructor(steps: readonly Step[]) {
		this.#steps = [...steps];
	}

	async describe(
		input: DescriberInput,
		_signal: AbortSignal,
	): Promise<DescriberResult> {
		this.requests.push(input);
		const step = this.#steps.shift();
		if (step === undefined) return { ok: false, code: "provider_error" };
		if ("fail" in step)
			return { ok: false, code: step.fail as DescriberFailure };
		const proposal = parseStockProposal(step);
		return proposal === undefined
			? { ok: false, code: "bad_answer" }
			: { ok: true, proposal };
	}
}
