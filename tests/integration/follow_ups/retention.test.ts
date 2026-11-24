import { sql } from "drizzle-orm";
import { afterEach, expect, test } from "vitest";
import { recordInboundMessage } from "../../../src/services/follow_ups/inbound_messages.js";
import { runFollowUps } from "../../../src/services/follow_ups/run.js";
import { deleteContactData } from "../../../src/services/retention.js";
import {
	approved,
	completedJob,
	contactWith,
	createWorld,
	DAY,
	HOUR,
	on,
	outbox,
	queue,
	type World,
} from "./support.js";

let w: World;
afterEach(async () => {
	await w?.close();
});

test("erasing a contact blanks every follow-up address and text, closes what is queued, and keeps the opt-out", async () => {
	w = await createWorld({
		review_wait_minutes: 60,
		review_link: "https://reviews.example/leave",
	});
	await approved(w, "review_after_completion");
	const contact = await contactWith(w);
	await completedJob(w, contact.id);
	w.advance(2 * HOUR);
	await on(w, 3);
	await w.run();
	await completedJob(w, contact.id);
	w.advance(2 * DAY);
	await runFollowUps(w.deps, { now: w.now(), max_claims: 0 });
	await recordInboundMessage(w.deps, {
		channel: "sms",
		provider: "simulated",
		provider_message_id: "m1",
		from: contact.phone,
		body: "my private words",
	});
	await w.deps.db.execute(
		sql`insert into message_opt_outs (address, kind, source, at) values (${contact.phone}, 'stop_keyword', 'inbound', now())`,
	);
	const erased = await deleteContactData(w.deps, contact.id, "owner");
	expect(erased).toBeTruthy();

	const everywhere = JSON.stringify([
		await queue(w),
		await outbox(w),
		(await w.deps.db.execute(sql`select * from inbound_messages`)).rows,
		(await w.deps.db.execute(sql`select * from message_consents`)).rows,
	]);
	expect(everywhere).not.toContain(contact.phone);
	expect(everywhere).not.toContain("my private words");
	expect((await queue(w)).map((r) => r.state).sort()).toEqual([
		"sent",
		"skipped",
	]);
	const kept = await w.deps.db.execute(
		sql`select address from message_opt_outs`,
	);
	expect(kept.rows).toEqual([{ address: contact.phone }]);
	w.advance(DAY);
	await w.run();
	expect(await outbox(w)).toHaveLength(1);
});
