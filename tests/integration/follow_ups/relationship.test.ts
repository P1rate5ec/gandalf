import { afterEach, describe, expect, test } from "vitest";
import { sendApprovals } from "../../../src/db/schema.js";
import { openComplaint } from "../../../src/services/follow_ups/owner_consent.js";
import {
	createJob,
	setNextPhaseDate,
} from "../../../src/services/follow_ups/owner_jobs.js";
import {
	activateOfferPolicy,
	approveSend,
	createOfferPolicy,
	declineSend,
} from "../../../src/services/follow_ups/owner_offers.js";
import {
	approved,
	completedJob,
	contactWith,
	createWorld,
	DAY,
	HOUR,
	MINUTE,
	must,
	on,
	outbox,
	queue,
	sentFor,
	type World,
} from "./support.js";

/*
 * Functions 15, 22 and 23 (the offer). Money is stated only from an owner-approved policy,
 * and each such message waits for his approval of that very payload.
 */

let w: World;
afterEach(async () => {
	await w?.close();
});

const SERVICES = {
	decking: {
		name: "decking",
		warranty_days: 100,
		warranty_notice_days: 10,
		maintenance_days: 50,
	},
};

describe("22: check-in, warranty, second phase, maintenance", () => {
	test("each on its own day and only that day, once", async () => {
		w = await createWorld({ services: SERVICES, check_in_days: 30 });
		for (const t of [
			"check_in_after_completion",
			"warranty_check",
			"yearly_maintenance",
		] as const)
			await approved(w, t);
		const person = await contactWith(w, "marketing");
		await completedJob(w, person.id, "decking");
		await on(w, 22);
		const seen: [number, string][] = [];
		for (const day of [29, 30, 31, 50, 51, 89, 90, 91]) {
			w.deps.clock.set(
				new Date(Date.parse("2030-01-07T16:00:00Z") + day * DAY),
			);
			const before = (await outbox(w)).length;
			await w.run();
			await w.run();
			for (const m of (await outbox(w)).slice(before))
				seen.push([day, m.triggerId]);
		}
		expect(seen).toEqual([
			[30, "check_in_after_completion"],
			[50, "yearly_maintenance"],
			[90, "warranty_check"],
		]);
	});

	test("not with an open job, an open complaint, or a service with nothing configured", async () => {
		w = await createWorld({
			services: { painting: { name: "painting" } },
			check_in_days: 30,
		});
		await approved(w, "check_in_after_completion");
		await approved(w, "warranty_check");
		await approved(w, "yearly_maintenance");
		const open = await contactWith(w, "marketing");
		await completedJob(w, open.id, "painting");
		await must(createJob(w.deps, { contact_id: open.id }));
		const cross = await contactWith(w, "marketing");
		await completedJob(w, cross.id, "painting");
		await must(openComplaint(w.deps, { contact_id: cross.id }));
		await on(w, 22);
		w.advance(30 * DAY);
		await w.run();
		expect(await outbox(w)).toEqual([]);
	});

	test("a second phase on the date the owner recorded, unless that work is already open", async () => {
		w = await createWorld({ services: SERVICES });
		await approved(w, "second_phase_mentioned");
		const person = await contactWith(w, "marketing");
		const job_id = await completedJob(w, person.id, "decking");
		await must(
			setNextPhaseDate(w.deps, {
				job_id,
				at: new Date(w.now().getTime() + 5 * DAY),
			}),
		);
		await on(w, 22);
		await w.run();
		expect(await outbox(w)).toEqual([]);
		w.advance(5 * DAY);
		await w.run();
		await w.run();
		expect(await sentFor(w, "second_phase_mentioned")).toHaveLength(1);
	});
});

async function referralWorld(): Promise<{ id: string; phone: string }> {
	w = await createWorld({ referral_wait_minutes: 60 });
	await approved(w, "referral_after_job");
	const person = await contactWith(w, "marketing");
	await completedJob(w, person.id);
	w.advance(2 * HOUR);
	await on(w, 15);
	return person;
}

describe("15: a referral request, from an approved policy, approved one by one", () => {
	test("nothing without an active policy", async () => {
		await referralWorld();
		await must(
			createOfferPolicy(w.deps, {
				kind: "referral_reward",
				amount_minor: 5000,
				currency: "CAD",
			}),
		);
		await w.run();
		expect(await outbox(w)).toEqual([]);
	});

	test("waits for the owner, then sends exactly the words of the policy he approved", async () => {
		await referralWorld();
		const policy = await must(
			createOfferPolicy(w.deps, {
				kind: "referral_reward",
				amount_minor: 5000,
				currency: "CAD",
			}),
		);
		await must(activateOfferPolicy(w.deps, { policy_id: policy.policy_id }));
		await w.run();
		const [waiting] = await queue(w);
		expect(waiting?.state).toBe("pending_approval");
		expect(await outbox(w)).toEqual([]);
		await must(approveSend(w.deps, { queue_id: waiting?.id ?? "" }));
		await w.run();
		await w.run();
		const messages = await outbox(w);
		expect(messages).toHaveLength(1);
		expect(messages[0]?.body).toContain("50.00 CAD");
	});

	test("an approval does not outlive a change of policy, and a declined one never sends", async () => {
		await referralWorld();
		const one = await must(
			createOfferPolicy(w.deps, {
				kind: "referral_reward",
				amount_minor: 5000,
				currency: "CAD",
			}),
		);
		await must(activateOfferPolicy(w.deps, { policy_id: one.policy_id }));
		await w.run();
		const [waiting] = await queue(w);
		await must(approveSend(w.deps, { queue_id: waiting?.id ?? "" }));
		const two = await must(
			createOfferPolicy(w.deps, {
				kind: "referral_reward",
				amount_minor: 9000,
				currency: "CAD",
			}),
		);
		await must(activateOfferPolicy(w.deps, { policy_id: two.policy_id }));
		await w.run();
		expect(await outbox(w)).toEqual([]);
		expect((await queue(w))[0]?.state).toBe("pending_approval");
		await must(declineSend(w.deps, { queue_id: waiting?.id ?? "" }));
		await w.run();
		expect(await outbox(w)).toEqual([]);
		expect((await queue(w))[0]?.state).toBe("skipped");
	});

	test("an approval lasts a day, and a tampered amount does not match it", async () => {
		await referralWorld();
		const one = await must(
			createOfferPolicy(w.deps, {
				kind: "referral_reward",
				amount_minor: 5000,
				currency: "CAD",
			}),
		);
		await must(activateOfferPolicy(w.deps, { policy_id: one.policy_id }));
		await w.run();
		const [waiting] = await queue(w);
		await must(approveSend(w.deps, { queue_id: waiting?.id ?? "" }));
		await w.deps.db.update(sendApprovals).set({ payloadHash: "0" });
		await w.run();
		expect(await outbox(w)).toEqual([]);
		await must(approveSend(w.deps, { queue_id: waiting?.id ?? "" }));
		w.advance(25 * HOUR);
		await w.run();
		expect(await outbox(w)).toEqual([]);
		expect((await queue(w))[0]?.state).toBe("pending_approval");
	});
});

describe("23: the repeat-customer offer", () => {
	test("to a customer with enough jobs, from the active policy, after approval, once a window", async () => {
		w = await createWorld({
			repeat_customer_min_jobs: 2,
			repeat_offer_window_days: 180,
		});
		await approved(w, "repeat_customer_offer");
		const regular = await contactWith(w, "marketing");
		await completedJob(w, regular.id);
		await completedJob(w, regular.id);
		const first = await contactWith(w, "marketing");
		await completedJob(w, first.id);
		await on(w, 23);
		w.advance(MINUTE);
		await w.run();
		expect(await queue(w)).toEqual([]);
		const policy = await must(
			createOfferPolicy(w.deps, {
				kind: "repeat_customer",
				amount_minor: 2500,
				currency: "CAD",
			}),
		);
		await must(activateOfferPolicy(w.deps, { policy_id: policy.policy_id }));
		await w.run();
		const rows = await queue(w);
		expect(rows.map((r) => [r.contactId, r.state])).toEqual([
			[regular.id, "pending_approval"],
		]);
		await must(approveSend(w.deps, { queue_id: rows[0]?.id ?? "" }));
		await w.run();
		expect((await outbox(w))[0]?.body).toContain("25.00 CAD");
		w.advance(30 * DAY);
		await w.run();
		expect(await queue(w)).toHaveLength(1);
	});

	test("an offer with no amount, or a fraction of a cent, is refused", async () => {
		w = await createWorld();
		for (const bad of [
			{ kind: "repeat_customer", amount_minor: null, currency: null },
			{ kind: "repeat_customer", amount_minor: 1.5, currency: "CAD" },
			{ kind: "birthday", amount_minor: 100, currency: "CAD" },
		])
			expect((await createOfferPolicy(w.deps, bad)).ok).toBe(false);
	});
});
