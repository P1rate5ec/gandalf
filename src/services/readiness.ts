import { sql } from "drizzle-orm";
import { printableClass } from "../db/errors.js";
import type { DbOrTx } from "./deps.js";

export type ReadinessResult =
	| { ok: true }
	| { ok: false; code: "database_unavailable"; error_class: string };

/** Dependency readiness only; it proves nothing about end-to-end function. */
export async function checkDatabase(db: DbOrTx): Promise<ReadinessResult> {
	try {
		await db.execute(sql`select 1`);
		return { ok: true };
	} catch (error) {
		return {
			ok: false,
			code: "database_unavailable",
			// An identifier-shaped class name only: a forged name could carry a host (review remark 2).
			error_class: printableClass(error),
		};
	}
}
