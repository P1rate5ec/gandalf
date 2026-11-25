import { and, asc, eq, gte, inArray, isNull } from "drizzle-orm";
import { calls, carrierDeliveries, ownerAlerts } from "../../db/schema.js";
import { nextAlertStep } from "../../domain/delivery/alert_steps.js";
import type { ServiceDeps } from "../deps.js";
import {
	type Candidate,
	type DeliverySettings,
	floorOf,
	type Loaded,
} from "./settings.js";
import { MAX_CANDIDATES } from "./source_outbound.js";

/*
 * An emergency nobody has acknowledged: the first person is told, then told again, then the
 * second, until somebody acknowledges it (`pnpm alerts --ack`). Day and night, and beside the
 * customers' daily cap; never past the switch or the allow-list. The text holds no word of the
 * call and no number.
 */

const KEY = /^alert:([0-9a-f-]{36}):([12]):(\d{1,2})$/;

export const alertKey = (id: string, person: number, time: number): string =>
	`alert:${id}:${person}:${time}`;

export async function alertCandidates(
	deps: ServiceDeps,
	settings: DeliverySettings,
	now: Date,
): Promise<Candidate[]> {
	const floor = floorOf(settings, now);
	if (floor === undefined) return [];
	const alerts = await deps.db
		.select({ id: ownerAlerts.id })
		.from(ownerAlerts)
		.where(
			and(
				isNull(ownerAlerts.acknowledgedAt),
				inArray(ownerAlerts.status, ["queued", "sent", "failed"]),
				gte(ownerAlerts.createdAt, floor),
			),
		)
		.orderBy(asc(ownerAlerts.createdAt), asc(ownerAlerts.id))
		.limit(MAX_CANDIDATES);
	const out: Candidate[] = [];
	const push = (id: string, person: number, time: number) =>
		out.push({
			source: "owner_alert",
			source_id: id,
			key: alertKey(id, person, time),
			recipient_kind: "owner",
		});
	for (const alert of alerts) {
		const rows = await deps.db
			.select()
			.from(carrierDeliveries)
			.where(
				and(
					eq(carrierDeliveries.source, "owner_alert"),
					eq(carrierDeliveries.sourceId, alert.id),
				),
			);
		const sent = rows.flatMap((row) => {
			const step = KEY.exec(row.idempotencyKey);
			return step === null
				? []
				: [
						{
							person: Number(step[2]),
							time: Number(step[3]),
							at: row.createdAt.getTime(),
							dead: ["failed", "blocked", "undelivered"].includes(row.state),
							waiting: row.state === "retry",
						},
					];
		});
		for (const one of sent)
			if (one.waiting) push(alert.id, one.person, one.time);
		const next = nextAlertStep({
			now: now.getTime(),
			has_second: settings.alert.second !== undefined,
			chase_ms: settings.alert.chase_ms,
			max_per_person: settings.alert.max_per_person,
			sent,
		});
		if (next !== undefined) push(alert.id, next.person, next.time);
	}
	return out;
}

export async function loadAlert(
	deps: ServiceDeps,
	settings: DeliverySettings,
	candidate: Candidate,
): Promise<Loaded | undefined> {
	const step = KEY.exec(candidate.key);
	const [row] = await deps.db
		.select({
			alert: ownerAlerts,
			simulated: calls.isSimulated,
			seeded: calls.isSeeded,
		})
		.from(ownerAlerts)
		.innerJoin(calls, eq(calls.id, ownerAlerts.callId))
		.where(eq(ownerAlerts.id, candidate.source_id));
	if (row === undefined || step === null) return undefined;
	const { alert } = row;
	const { channel, first, second } = settings.alert;
	const address = step[2] === "2" ? second : first;
	const again = step[3] === "1" ? "" : ` (reminder ${step[3]})`;
	return {
		contact_id: null,
		channel,
		address: address ?? "",
		body: `Emergency call${again}: a caller reported something urgent and nobody has acknowledged it yet. Open the urgent task now. Alert ${alert.id.slice(0, 8)}.`,
		facts: {
			switch_on: settings.owner_alerts,
			channel_configured: settings.channels.has(channel),
			address: address ?? null,
			allow_list: settings.allow_list,
			simulated: row.simulated || row.seeded,
			wanted: alert.acknowledgedAt === null ? true : { block: "acknowledged" },
			opted_out: "no",
			consent: true,
			quiet: null,
			sent_today: 0,
			sent_today_to_address: 0,
			complained: false,
			daily_cap: 0,
			daily_cap_per_recipient: 0,
			// The people are the owner's own choice, by name, in the settings.
			exempt: { opt_out: true, consent: true, quiet: true, caps: true },
		},
	};
}
