import { eq } from "drizzle-orm";
import { afterEach, expect, test } from "vitest";
import { ownerAlerts } from "../../../src/db/schema.js";
import { begin } from "../../../src/services/delivery/ledger.js";
import { recordDeliveryStatus } from "../../../src/services/delivery/status.js";
import { candidates, loader } from "../../../src/services/delivery/worker.js";
import { acknowledgeOwnerAlert } from "../../../src/services/owner/owner_alerts.js";
import { alert, createDelivery, OWNER, rows, SECOND } from "./support.js";

let d: Awaited<ReturnType<typeof createDelivery>>;
afterEach(async () => {
	await d?.close();
});
const MINUTE = 60_000;
const statusOf = async (id: string) =>
	(await d.deps.db.select().from(ownerAlerts).where(eq(ownerAlerts.id, id)))[0]
		?.status;

test("told at once, at night and past the customers' cap; chased; then the second person; then no more", async () => {
	d = await createDelivery({ daily_cap: 0 });
	d.w.advance(15 * 60 * MINUTE); // 01:00 in Toronto
	const id = await alert(d.w);
	await d.pass();
	expect(d.sender.sent).toMatchObject([{ to: OWNER, channel: "sms" }]);
	expect(d.sender.sent[0]?.body).not.toMatch(/\+\d/);
	expect(await statusOf(id)).toBe("sent");
	await d.pass();
	d.w.advance(4 * MINUTE);
	await d.pass();
	expect(d.sender.sent.length).toBe(1);
	for (let i = 0; i < 8; i++) {
		d.w.advance(5 * MINUTE);
		await d.pass();
	}
	expect(d.sender.sent.map((m) => m.to)).toEqual([
		OWNER,
		OWNER,
		SECOND,
		SECOND,
	]);
});
test("an acknowledgement stops the chase", async () => {
	d = await createDelivery();
	const id = await alert(d.w);
	await d.pass();
	await acknowledgeOwnerAlert(d.deps, { alert_id: id, by: "the owner" });
	d.w.advance(30 * MINUTE);
	await d.pass();
	expect(d.sender.sent.length).toBe(1);
});
test("refused or undelivered: the second person at once; unavailable: tried again and acknowledged means blocked", async () => {
	d = await createDelivery();
	await alert(d.w);
	d.sender.answers.push("rejected");
	await d.pass();
	await d.pass();
	expect(d.sender.sent.map((m) => m.to)).toEqual([OWNER, SECOND]);
	await d.close();

	d = await createDelivery();
	const id = await alert(d.w);
	await d.pass();
	const [row] = await rows(d.w);
	await recordDeliveryStatus(d.deps, {
		provider: "twilio",
		delivery_id: row?.id,
		provider_message_id: String(row?.providerMessageId),
		status: "undelivered",
		error_code: undefined,
	});
	d.sender.answers.push("unavailable");
	await d.pass();
	expect(d.sender.sent.map((m) => m.to)).toEqual([OWNER, SECOND]);
	await acknowledgeOwnerAlert(d.deps, { alert_id: id, by: "the owner" });
	d.w.advance(10 * MINUTE);
	await d.pass();
	expect(d.sender.sent.length).toBe(2);
});
test("off, not on the list, no number, a simulated call, too old: nobody is texted", async () => {
	d = await createDelivery();
	await alert(d.w);
	await d.pass({ owner_alerts: false });
	await d.pass({ allow_list: { kind: "only", addresses: [SECOND] } });
	await d.pass({ since: undefined });
	d.w.advance(1000);
	await d.pass({ max_age_ms: 500 });
	expect(await rows(d.w)).toEqual([]);
	await d.close();
	d = await createDelivery();
	await alert(d.w, true);
	expect((await d.pass()).blocked).toEqual({ simulated: 1 });
	expect(d.sender.sent).toEqual([]);
});
test("acknowledged after it was listed and before it is sent: not sent", async () => {
	d = await createDelivery();
	const id = await alert(d.w);
	const [candidate] = await candidates(d.deps, d.settings);
	if (candidate === undefined) throw new Error("no candidate");
	await acknowledgeOwnerAlert(d.deps, { alert_id: id, by: "the owner" });
	expect(await begin(d.deps, candidate, loader(d.settings))).toEqual({
		kind: "refused",
		verdict: { kind: "block", reason: "acknowledged" },
	});
});
test("two passes at once tell one person once", async () => {
	d = await createDelivery();
	await alert(d.w);
	await Promise.all([d.pass(), d.pass(), d.pass()]);
	expect(d.sender.sent.length).toBe(1);
});
