import { inArray } from "drizzle-orm";
import { carrierDeliveries } from "../../db/schema.js";
import type { DeliveryState } from "../../db/schema_carrier.js";
import type { ServiceDeps } from "../deps.js";

/*
 * What became of the messages a page shows, from each one's own delivery record, found by the
 * record's own key (the worker's: source_outbound.ts, source_follow_up.ts). Reads only.
 */

export interface ShownDelivery {
	readonly state: DeliveryState;
	/** When the record was last written. */
	readonly at: Date;
}

export const outboundKey = (message_id: string): string =>
	`outbound:${message_id}`;
export const followUpKey = (outbox_id: string): string =>
	`follow_up:${outbox_id}`;

/** One query for all of them, and none for no key; a key with no record is not in the answer. */
export async function deliveriesOf(
	deps: ServiceDeps,
	keys: readonly string[],
): Promise<Map<string, ShownDelivery>> {
	if (keys.length === 0) return new Map();
	const rows = await deps.db
		.select({
			key: carrierDeliveries.idempotencyKey,
			state: carrierDeliveries.state,
			at: carrierDeliveries.updatedAt,
		})
		.from(carrierDeliveries)
		.where(inArray(carrierDeliveries.idempotencyKey, [...keys]));
	return new Map(rows.map(({ key, state, at }) => [key, { state, at }]));
}

/** The records a page needs; `unreadable` is not "none": it says nothing of any message. */
export type Deliveries = ReadonlyMap<string, ShownDelivery> | "unreadable";

/** Never throws: a page opens, and says of each message that it is not known. */
export async function readDeliveries(
	deps: ServiceDeps,
	keys: readonly string[],
): Promise<Deliveries> {
	try {
		return await deliveriesOf(deps, keys);
	} catch {
		return "unreadable";
	}
}

/** The state that decides a message's words; undefined when it has no record. */
export function stateOf(
	deliveries: Deliveries,
	key: string,
): DeliveryState | undefined {
	return deliveries === "unreadable" ? "unknown" : deliveries.get(key)?.state;
}
