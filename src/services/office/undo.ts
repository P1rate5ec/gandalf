import { inTransaction, type ServiceDeps, type Tx } from "../deps.js";
import type { OwnerResult } from "../follow_ups/owner_common.js";

/** A refusal after the first write takes everything back: `must` is for those. */
export type Must = <T>(result: OwnerResult<T>) => T;

type Refusal = Extract<OwnerResult<never>, { ok: false }>;

class Undo extends Error {
	constructor(readonly refusal: Refusal) {
		super("undo");
	}
}

export async function undoable<T>(
	deps: ServiceDeps,
	work: (tx: Tx, txDeps: ServiceDeps, must: Must) => Promise<OwnerResult<T>>,
): Promise<OwnerResult<T>> {
	try {
		return await inTransaction(deps, (tx, txDeps) =>
			work(tx, txDeps, (result) => {
				if (!result.ok) throw new Undo(result);
				return result.value;
			}),
		);
	} catch (error) {
		if (error instanceof Undo) return error.refusal;
		throw error;
	}
}

class Dry extends Error {}

/** Whether it would be refused now; whatever it writes is taken back. */
export async function wouldRefuse(
	deps: ServiceDeps,
	work: (txDeps: ServiceDeps) => Promise<OwnerResult<unknown>>,
): Promise<Refusal | undefined> {
	let refusal: Refusal | undefined;
	try {
		await inTransaction(deps, async (_tx, txDeps) => {
			const result = await work(txDeps);
			if (!result.ok) refusal = result;
			throw new Dry();
		});
	} catch (error) {
		if (!(error instanceof Dry)) throw error;
	}
	return refusal;
}
