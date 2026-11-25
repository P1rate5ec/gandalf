import { and, eq } from "drizzle-orm";
import { carrierDeliveries, type DeliveryState } from "../../db/schema.js";
import { recordAudit } from "../audit.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";
import { providerOf } from "./ledger.js";

/*
 * What the provider says became of a message. Reports come in any order and more than once
 * (https://www.twilio.com/docs/messaging/guides/track-outbound-message-status, read 2026-11-24),
 * so a state only moves forward. A row whose answer was lost (`unknown`) is settled here too: the
 * address the provider reports to names the row.
 */

export interface DeliveryStatus {
	readonly provider: "twilio" | "resend";
	readonly delivery_id: string | undefined;
	readonly provider_message_id: string;
	readonly status: string;
	readonly error_code: string | undefined;
}

/** The provider has it: anything that is not an end of the story. */
const ON_ITS_WAY = new Set([
	"accepted",
	"scheduled",
	"queued",
	"sending",
	"sent",
]);
const END: Readonly<Record<string, DeliveryState>> = {
	delivered: "delivered",
	read: "delivered",
	undelivered: "undelivered",
	failed: "failed",
	canceled: "failed",
	// Arrived, and the person marked it as spam.
	complained: "delivered",
};
/** States a report may still move. */
const OPEN = new Set<DeliveryState>(["sending", "unknown", "sent"]);

function next(
	current: DeliveryState,
	status: string,
): DeliveryState | undefined {
	const end = END[status];
	if (end !== undefined) return OPEN.has(current) ? end : undefined;
	return ON_ITS_WAY.has(status) && current === "unknown" ? "sent" : undefined;
}

export type StatusResult = "updated" | "unchanged" | "not_found";

export async function recordDeliveryStatus(
	base: ServiceDeps,
	report: DeliveryStatus,
): Promise<StatusResult> {
	const named =
		report.delivery_id !== undefined && isUuid(report.delivery_id)
			? report.delivery_id
			: undefined;
	if (report.delivery_id !== undefined && named === undefined)
		return "not_found";
	return inTransaction(base, async (tx, deps): Promise<StatusResult> => {
		const [row] = await tx
			.select()
			.from(carrierDeliveries)
			.where(
				named === undefined
					? and(
							eq(carrierDeliveries.provider, report.provider),
							eq(
								carrierDeliveries.providerMessageId,
								report.provider_message_id,
							),
						)
					: eq(carrierDeliveries.id, named),
			)
			.for("update");
		if (
			row === undefined ||
			providerOf(row.channel) !== report.provider ||
			row.state === "blocked" ||
			row.state === "retry" ||
			(row.providerMessageId !== null &&
				row.providerMessageId !== report.provider_message_id)
		)
			return "not_found";
		const state = next(row.state, report.status);
		const complained =
			report.status === "complained" && row.errorCode !== "complained";
		const learned = row.providerMessageId === null;
		if (state === undefined && !complained && !learned) return "unchanged";
		const now = deps.clock.now();
		const code =
			report.error_code !== undefined &&
			/^[A-Za-z0-9_]{1,40}$/.test(report.error_code)
				? report.error_code
				: null;
		await tx
			.update(carrierDeliveries)
			.set({
				...(state === undefined ? {} : { state, leasedUntil: null }),
				provider: report.provider,
				providerMessageId: report.provider_message_id,
				errorCode: complained
					? "complained"
					: state === "delivered" || state === "sent"
						? null
						: (code ?? row.errorCode),
				updatedAt: now,
			})
			.where(eq(carrierDeliveries.id, row.id));
		if (state !== undefined || complained)
			await recordAudit(tx, {
				actor_type: "system",
				action: "delivery_status",
				entity_type: "carrier_delivery",
				entity_id: row.id,
				data: {
					from: row.state,
					to: state ?? row.state,
					...(complained ? { complained: true } : {}),
					...(code === null ? {} : { code }),
				},
				at: now,
			});
		return state === undefined && !complained ? "unchanged" : "updated";
	});
}
