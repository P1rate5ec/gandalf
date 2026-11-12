import { asc, eq } from "drizzle-orm";
import { ManualClock } from "../../../src/adapters/clock/manual.js";
import { SequentialIdGenerator } from "../../../src/adapters/ids/sequential.js";
import {
	type BusinessConfig,
	parseBusinessConfig,
} from "../../../src/config/business.js";
import type { Database } from "../../../src/db/client.js";
import { auditEvents } from "../../../src/db/schema.js";
import type { ServiceDeps } from "../../../src/services/deps.js";
import { createTestDatabase } from "../../support/db.js";

/** Monday 2030-01-07 15:00 UTC = 10:00 in America/Toronto. */
export const START = new Date("2030-01-07T15:00:00.000Z");

export const SCHEDULING_CONFIG = {
	locale: {
		timezone: "America/Toronto",
		default_country: "CA",
		currency: "CAD",
	},
	scheduling: {
		enabled: true,
		resource_id: "estimator",
		weekly: [1, 2, 3, 4, 5].map((day) => ({
			day,
			open: "09:00",
			close: "17:00",
		})),
		slot_minutes: 60,
		buffer_minutes: 0,
		min_lead_minutes: 60,
		max_days_ahead: 14,
	},
};

export interface TestDeps extends ServiceDeps {
	readonly db: Database;
	readonly clock: ManualClock;
	close(): Promise<void>;
}

export async function createTestDeps(
	rawConfig: unknown = {},
): Promise<TestDeps> {
	const t = await createTestDatabase();
	const config: BusinessConfig = parseBusinessConfig(rawConfig);
	return {
		db: t.db,
		clock: new ManualClock(START),
		ids: new SequentialIdGenerator(),
		config,
		close: () => t.close(),
	};
}

export async function auditActions(
	db: Database,
	callId?: string,
): Promise<string[]> {
	const rows =
		callId === undefined
			? await db.select().from(auditEvents).orderBy(asc(auditEvents.id))
			: await db
					.select()
					.from(auditEvents)
					.where(eq(auditEvents.callId, callId))
					.orderBy(asc(auditEvents.id));
	return rows.map((row) => row.action);
}

export async function auditRows(db: Database, action: string) {
	return db
		.select()
		.from(auditEvents)
		.where(eq(auditEvents.action, action))
		.orderBy(asc(auditEvents.id));
}

/** A Luhn-valid test card number (Visa test range). */
export const TEST_CARD = "4111 1111 1111 1111";
