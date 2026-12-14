import { and, desc, eq, isNull } from "drizzle-orm";
import { readBusinessFile } from "../../config/business_file.js";
import {
	calls,
	connections,
	ownerAgentPhoneDevices,
	ownerAgentPhonePushTokens,
} from "../../db/schema.js";
import {
	type SetupView,
	setupChecklist,
} from "../../domain/onboarding/setup.js";
import type { ServiceDeps } from "../deps.js";

/*
 * What the setup checklist is made from (D-164): the business file as it is now on disk, the last
 * call that was not a simulation, connections that are on, paired phones and phones taking alerts.
 * A source that cannot be read is "not known" on the list, never "done".
 */

async function readOr<T>(work: () => Promise<T>): Promise<T | undefined> {
	try {
		return await work();
	} catch {
		return undefined;
	}
}

export async function setupStatus(
	deps: ServiceDeps,
	file: string | undefined,
): Promise<SetupView> {
	let raw: unknown = null;
	if (file !== undefined)
		try {
			raw = readBusinessFile(file).raw ?? {};
		} catch {
			raw = null;
		}
	const real_call_at = await readOr(async () => {
		const [row] = await deps.db
			.select({ at: calls.startedAt })
			.from(calls)
			.where(eq(calls.isSimulated, false))
			.orderBy(desc(calls.startedAt))
			.limit(1);
		return row?.at ?? null;
	});
	const connections_on = await readOr(
		async () =>
			(
				await deps.db
					.select({ name: connections.name })
					.from(connections)
					.where(
						and(
							eq(connections.state, "connected"),
							eq(connections.switchedOn, true),
						),
					)
			).length,
	);
	const paired_phones = await readOr(
		async () =>
			(
				await deps.db
					.select({ id: ownerAgentPhoneDevices.id })
					.from(ownerAgentPhoneDevices)
					.where(isNull(ownerAgentPhoneDevices.revokedAt))
			).length,
	);
	const alert_phones = await readOr(
		async () =>
			(
				await deps.db
					.select({ id: ownerAgentPhonePushTokens.deviceId })
					.from(ownerAgentPhonePushTokens)
					.innerJoin(
						ownerAgentPhoneDevices,
						eq(ownerAgentPhoneDevices.id, ownerAgentPhonePushTokens.deviceId),
					)
					.where(
						and(
							isNull(ownerAgentPhonePushTokens.droppedAt),
							isNull(ownerAgentPhoneDevices.revokedAt),
						),
					)
			).length,
	);
	return setupChecklist({
		raw,
		real_call_at,
		connections_on,
		paired_phones,
		alert_phones,
		now: deps.clock.now(),
	});
}
