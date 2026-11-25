import { desc } from "drizzle-orm";
import { carrierDeliveries } from "../../db/schema.js";
import type { ServiceDeps } from "../deps.js";

/** The newest deliveries, with no address and no word of any message. */
export async function listDeliveries(deps: ServiceDeps) {
	return deps.db
		.select({
			id: carrierDeliveries.id,
			source: carrierDeliveries.source,
			channel: carrierDeliveries.channel,
			state: carrierDeliveries.state,
			error_code: carrierDeliveries.errorCode,
			created_at: carrierDeliveries.createdAt,
		})
		.from(carrierDeliveries)
		.orderBy(desc(carrierDeliveries.createdAt), desc(carrierDeliveries.id))
		.limit(100);
}
