import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import type { PhotoStore } from "../../adapters/photo_store/port.js";
import type { StockDescriber } from "../../adapters/stock_describer/port.js";
import { stockItems } from "../../db/schema.js";
import { redactCardsInNormalForm } from "../../domain/safety/index.js";
import type { Result } from "../../domain/shared/result.js";
import { recordAudit } from "../audit.js";
import { type DbOrTx, isUuid, type ServiceDeps, type Tx } from "../deps.js";

/*
 * OWNER ONLY (an owner folder of the import-boundary table): shared by the resale desk's
 * services. They are called from the owner's agent (through its gates) and from the
 * inspection pages behind the owner's login, never from a public path.
 */

export interface ResaleDeps extends ServiceDeps {
	readonly photos?: PhotoStore;
	readonly describer?: StockDescriber;
}

export interface ResaleError {
	/** A fixed word. */
	readonly code: string;
	/** One plain sentence for the owner; never text from outside. */
	readonly message: string;
}
export type ResaleResult<T> = Result<T, ResaleError>;

export const no = (
	code: string,
	message: string,
): { ok: false; error: ResaleError } => ({
	ok: false,
	error: { code, message },
});
export const done = <T>(value: T): { ok: true; value: T } => ({
	ok: true,
	value,
});

export const NO_ITEM = no("not_found", "There is no such stock item.");

export type StockItem = typeof stockItems.$inferSelect;

/** Free text as it is stored: card numbers out, trimmed, bounded; null when nothing is left. */
export function cleanText(
	text: string | null | undefined,
	max: number,
): string | null {
	if (text === null || text === undefined) return null;
	// D-137: counted in the digit normal form, and that form is what is kept.
	const redacted = redactCardsInNormalForm(text);
	const kept = redacted.redactions > 0 ? redacted.text : redacted.normal;
	const out = kept
		.replace(/[^\P{C}\n\t]/gu, " ")
		.trim()
		.slice(0, max);
	return out === "" ? null : out;
}

export const sha256 = (data: string | Uint8Array): string =>
	createHash("sha256").update(data).digest("hex");

/** Ids, codes and counts only. */
export async function audit(
	db: DbOrTx,
	deps: ServiceDeps,
	action: string,
	entity_type: string,
	entity_id: string,
	data?: Record<string, unknown>,
	actor_type: "owner" | "system" = "owner",
): Promise<void> {
	await recordAudit(db, {
		actor_type,
		action,
		entity_type,
		entity_id,
		...(data === undefined ? {} : { data }),
		at: deps.clock.now(),
	});
}

/** The item, locked for the rest of the transaction. */
export async function lockItem(
	tx: Tx,
	item_id: string,
): Promise<StockItem | undefined> {
	if (!isUuid(item_id)) return undefined;
	const [row] = await tx
		.select()
		.from(stockItems)
		.where(eq(stockItems.id, item_id))
		.for("update");
	return row;
}
