import type { Facts } from "../../services/owner/approval_facts.js";
import { NOT_FOUND } from "./results.js";
import type { OwnerToolContext, Recorded } from "./types.js";

/** What an argument's id stands for, as part of what the owner approves (types.ts, `record`). */

export type Reader = (
	deps: OwnerToolContext["deps"],
	id: string,
) => Promise<Facts | undefined>;

const GONE: Recorded = { ok: false, result: NOT_FOUND };

/** The facts of the record this argument names; no such record refuses the call unasked. */
export const about =
	<K extends string>(name: K, reader: Reader) =>
	(
		ctx: OwnerToolContext,
		args: Readonly<Record<K, string>>,
	): Promise<Recorded> =>
		aboutId(ctx, args[name], reader);

export async function aboutId(
	{ deps }: OwnerToolContext,
	id: string,
	reader: Reader,
): Promise<Recorded> {
	const record = await reader(deps, id);
	return record === undefined ? GONE : { ok: true, record };
}

/** Several in one; "" names none. */
export async function aboutEach(
	ctx: OwnerToolContext,
	parts: readonly (readonly [id: string, reader: Reader])[],
): Promise<Recorded> {
	let record: Facts = {};
	for (const [id, reader] of parts) {
		if (id === "") continue;
		const read = await aboutId(ctx, id, reader);
		if (!read.ok) return read;
		record = { ...record, ...(read.record as Facts) };
	}
	return { ok: true, record };
}
