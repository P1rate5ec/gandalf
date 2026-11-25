import { sql } from "drizzle-orm";
import { afterEach, expect, test } from "vitest";
import { deleteContactData } from "../../../src/services/retention.js";
import { purgeExpiredPersonalData } from "../../../src/services/retention_age.js";
import {
	approve,
	contactWith,
	createDelivery,
	queued,
	rows,
} from "./support.js";

let d: Awaited<ReturnType<typeof createDelivery>>;
afterEach(async () => {
	await d?.close();
});
const approvals = async () =>
	(await d.deps.db.execute(sql`select * from outbound_approvals`)).rows;

test("erasing a contact blanks every address it was sent to, closes what waits, and nothing goes after it", async () => {
	d = await createDelivery();
	const contact = await contactWith(d.w, null);
	await approve(d.w, await queued(d.w, contact));
	await approve(d.w, await queued(d.w, contact));
	await approve(d.w, await queued(d.w, contact));
	d.sender.answers.push("ok", "unavailable");
	await d.pass();
	const hashes = (await approvals()).map((r) => String(r.content_sha256));
	await deleteContactData(d.deps, contact.id, "owner");
	const all = await rows(d.w);
	expect(all.map((r) => r.state).sort()).toEqual(["blocked", "sent"]);
	const everything = JSON.stringify([all, await approvals()]);
	expect(everything).not.toContain(contact.phone);
	for (const hash of hashes) expect(everything).not.toContain(hash);
	const before = d.sender.sent.length;
	d.w.advance(3_600_000);
	await d.pass();
	expect(d.sender.sent.length).toBe(before);
});
test("age alone blanks the rest", async () => {
	d = await createDelivery();
	const contact = await contactWith(d.w, null);
	await approve(d.w, await queued(d.w, contact));
	await d.pass();
	d.w.advance(20 * 366 * 24 * 3_600_000);
	await purgeExpiredPersonalData(d.deps, d.w.now());
	expect(JSON.stringify(await rows(d.w))).not.toContain(contact.phone);
});
