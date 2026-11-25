import { afterEach, expect, test } from "vitest";
import { loadTestdriveBusiness } from "../../../src/cli/testdrive_business.js";
import { seedTestdriveResale } from "../../../src/cli/testdrive_resale.js";
import {
	buyingLimits,
	buyLeads,
	outboundMessages,
	products,
	stockItems,
} from "../../../src/db/schema.js";
import { transitiveImporters } from "../../support/import_graph.js";
import { createTestDeps, type TestDeps } from "../services/support.js";

let deps: TestDeps | undefined;
afterEach(async () => {
	await deps?.close();
	deps = undefined;
});

test("the test drive's desk is fictional, marked seeded, written once, and sends nothing", async () => {
	const desk = Object.assign(await createTestDeps(), {
		config: loadTestdriveBusiness(),
	});
	deps = desk;
	expect(await seedTestdriveResale(desk)).toEqual({ seeded: true });
	expect(await seedTestdriveResale(desk)).toEqual({ seeded: false });
	const items = await desk.db.select().from(stockItems);
	expect(items.map((i) => i.state).sort()).toEqual([
		"available",
		"available",
		"proposed",
	]);
	for (const item of items) {
		expect(item.isSeeded).toBe(true);
		expect(item.ownerWords).toContain("FICTIONAL");
	}
	for (const product of await desk.db.select().from(products))
		expect(product.isSeeded).toBe(true);
	expect((await desk.db.select().from(buyLeads))[0]?.description).toContain(
		"FICTIONAL",
	);
	expect((await desk.db.select().from(buyingLimits))[0]?.status).toBe("draft");
	expect(await desk.db.select().from(outboundMessages)).toEqual([]);
});

test("the brain's process reaches none of it", () => {
	const importers = transitiveImporters("src", "src/services/resale/common.ts");
	expect(importers).not.toContain("src/cli/testdrive_brain.ts");
	expect(importers).toContain("src/cli/testdrive_resale.ts");
});
