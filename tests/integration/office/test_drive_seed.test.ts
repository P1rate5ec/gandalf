import { afterEach, beforeEach, expect, test } from "vitest";
import { loadTestdriveBusiness } from "../../../src/cli/testdrive_business.js";
import {
	changeOrders,
	contacts,
	deliveries,
	estimates,
	invoices,
	outboundMessages,
	priceBookItems,
	purchaseRequests,
	supplierRecords,
	suppliers,
	tasks,
} from "../../../src/db/schema.js";
import { moneyView } from "../../../src/services/office/money.js";
import { seedTestDriveOffice } from "../../../src/services/office/test_drive_seed.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { CONFIG } from "./support.js";

let deps: TestDeps;
beforeEach(async () => {
	deps = await createTestDeps(CONFIG);
});
afterEach(async () => {
	await deps.close();
});

test("fictional, flagged, once; nothing is written to send; the money view says so", async () => {
	expect(await seedTestDriveOffice(deps)).toBe(true);
	expect(await seedTestDriveOffice(deps)).toBe(false);
	for (const table of [
		priceBookItems,
		estimates,
		changeOrders,
		invoices,
		suppliers,
		purchaseRequests,
		supplierRecords,
		deliveries,
		contacts,
		tasks,
	]) {
		const rows = (await deps.db.select().from(table)) as {
			isSeeded: boolean;
		}[];
		expect(rows.length).toBeGreaterThan(0);
		expect(rows.every((row) => row.isSeeded)).toBe(true);
	}
	for (const person of await deps.db.select().from(contacts))
		expect(person.phoneE164).toMatch(/^\+1\d{3}55501\d\d$/);
	expect(await deps.db.select().from(outboundMessages)).toEqual([]);
	const view = await moneyView(deps);
	expect(view.has_seeded).toBe(true);
	expect(view.currencies[0]?.owed.days_31_60).toBe(34000);
	expect(view.currencies[0]?.unbilled).toHaveLength(1);
});

test("without a currency nothing is made up; the test drive's own business has one", async () => {
	const bare = await createTestDeps({ business: { name: "X" } });
	expect(await seedTestDriveOffice(bare)).toBe(false);
	expect(await bare.db.select().from(priceBookItems)).toEqual([]);
	await bare.close();
	const own = await createTestDeps();
	Object.assign(own, { config: loadTestdriveBusiness() });
	expect(await seedTestDriveOffice(own)).toBe(true);
	await own.close();
});
