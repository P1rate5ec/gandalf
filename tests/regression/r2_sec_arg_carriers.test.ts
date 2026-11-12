import { expect, test } from "vitest";
import { auditEvents, toolInvocations } from "../../src/db/schema.js";
import { CallHarness } from "../integration/tools/harness.js";
test("POC2-H2f: PAN carriers that skip argument redaction (number, UUID-shaped string, array of groups)", async () => {
	const h = await CallHarness.open();
	try {
		await h.tool("evaluate_offer", { sku: "X", quantity: 1, offered_unit_price: 4111111111111111 });
		await h.tool("cancel_appointment", { appointment_id: "41111111-1111-1111-0000-000000000000" });
		await h.tool("evaluate_offer", { sku: "X", quantity: 1, offered_unit_price: "1", claimed_conditions: ["4111", "1111", "1111", "1111"] });
		const stored = (await h.deps.db.select().from(toolInvocations)).map((t) => JSON.stringify(t.args));
		console.log("H2f stored args:", stored.join(" || "));
		const audit = (await h.deps.db.select().from(auditEvents)).map((a) => `${a.action}:${JSON.stringify(a.data)}`).filter((s) => /\d{4}/.test(s));
		console.log("H2f audit rows with 4+ digit runs:", audit.join(" | ") || "none");
		expect(stored.join("").replace(/\D/g, "")).not.toContain("4111111111111111");
	} finally { await h.deps.close(); }
});
