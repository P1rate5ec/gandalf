import { expect, test } from "vitest";
import { appointments, contacts } from "../../src/db/schema.js";
import { SCHEDULING_CONFIG } from "../integration/services/support.js";
import { CallHarness } from "../integration/tools/harness.js";

const V = "+14165550101";
test("POC2-N3: a pre-migration customer (backfilled 'stated') who calls from their own line gets a NEW contact; their existing appointment is orphaned from self-service", async () => {
	const h0 = await CallHarness.open({ config: SCHEDULING_CONFIG, from: "+14165550199" });
	try {
		const id = "00000000-0000-4000-8000-0000000000aa";
		await h0.deps.db.insert(contacts).values({ id, fullName: "Ana Lima", phoneE164: V, phoneOwnership: "stated", phoneVerifiedAt: new Date("2029-01-01T00:00:00Z"), nameVerifiedAt: new Date("2029-01-01T00:00:00Z") });
		await h0.deps.db.insert(appointments).values({ contactId: id, resourceId: "default", startsAt: new Date("2030-01-08T15:00:00.000Z"), endsAt: new Date("2030-01-08T16:00:00.000Z"), purpose: "kitchen" });
		const real = await h0.otherCall("call-real", V);
		const before = await real.tool("get_my_appointments", {});
		await real.proposeAndConfirm("save_caller_details", { full_name: "Ana Lima", use_caller_id_as_phone: true });
		const after = await real.tool("get_my_appointments", {});
		const rows = (await real.deps.db.select().from(contacts)).map((c) => [c.fullName, c.phoneE164, c.phoneOwnership, c.phoneRaw]);
		console.log("N3 before confirm:", JSON.stringify(before.data), "| after confirm:", JSON.stringify(after.data), "| contacts:", JSON.stringify(rows));
		expect((after.data?.appointments as unknown[]).length).toBe(1);
	} finally { await h0.deps.close(); }
});
