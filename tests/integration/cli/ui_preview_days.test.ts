import { afterEach, describe, expect, test } from "vitest";
import { ManualClock } from "../../../src/adapters/clock/manual.js";
import { RandomIdGenerator } from "../../../src/adapters/ids/random.js";
import { seedPreviewRows } from "../../../src/cli/ui_preview_rows.js";
import { PREVIEW_LOCALE } from "../../../src/cli/ui_preview_settings.js";
import { parseBusinessConfig } from "../../../src/config/business.js";
import { createTestDatabase, type TestDatabase } from "../../support/db.js";

/*
 * The preview's made-up office rows name their days ("yesterday", "in a week") for services
 * that read a day in the business's time zone. Those days must be the business's days too:
 * in the evening the UTC date is already tomorrow's, and a payment "received yesterday" in
 * UTC days is received today, or not yet. The clock is injected at fixed instants; nothing
 * here reads the real time of day.
 */

const ZONE = PREVIEW_LOCALE.timezone;

/** Fixed instants, named by their wall clock in the business zone (America/Toronto, EST). */
const INSTANTS: readonly { readonly name: string; readonly at: string }[] = [
	{ name: "23:30 business time", at: "2026-11-21T04:30:00.000Z" },
	{ name: "00:30 business time", at: "2026-11-20T05:30:00.000Z" },
	{ name: "12:00 business time", at: "2026-11-20T17:00:00.000Z" },
];

function wallClock(at: Date): string {
	return new Intl.DateTimeFormat("en-CA", {
		timeZone: ZONE,
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).format(at);
}

let database: TestDatabase | undefined;
afterEach(async () => {
	await database?.close();
	database = undefined;
});

describe("ui:preview rows: days are the business's days", () => {
	test("the instants are the wall-clock times they are named for", () => {
		expect(ZONE).toBe("America/Toronto");
		for (const { name, at } of INSTANTS)
			expect(`${wallClock(new Date(at))} business time`).toBe(name);
	});

	for (const { name, at } of INSTANTS)
		test(`seeds every row with the clock at ${name}`, async () => {
			database = await createTestDatabase();
			const clock = new ManualClock(new Date(at));
			await expect(
				seedPreviewRows(
					{
						db: database.db,
						clock,
						ids: new RandomIdGenerator(),
						config: parseBusinessConfig({ locale: PREVIEW_LOCALE }),
					},
					clock,
					PREVIEW_LOCALE,
				),
			).resolves.toBeUndefined();
		}, 60_000);
});
