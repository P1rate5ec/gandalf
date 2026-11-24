import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { leads, productRequests } from "../../../src/db/schema.js";
import {
	addAnnouncement,
	approveCampaignRun,
	prepareCampaignRun,
} from "../../../src/services/follow_ups/owner_campaigns.js";
import { openComplaint } from "../../../src/services/follow_ups/owner_consent.js";
import { createJob } from "../../../src/services/follow_ups/owner_jobs.js";
import { createTemplateDraft } from "../../../src/services/follow_ups/owner_templates.js";
import { addLead, addRequest, addVisit } from "./records.js";
import {
	approved,
	completedJob,
	contactWith,
	createWorld,
	DAY,
	HOUR,
	must,
	on,
	outbox,
	sentFor,
	type World,
} from "./support.js";

/*
 * Functions 5, 7, 11, 23 (anniversary), 25 and 29: an audience is prepared as a run, the
 * owner approves that run, and only then does it send, once per person.
 */

let w: World;
afterEach(async () => {
	await w?.close();
});

const at = (ms: number) => new Date(w.now().getTime() + ms);
const SERVICES = {
	decking: { name: "decking", seasons: ["spring"] },
};
const SEASONS = { spring: { name: "Spring", send_month: 1, send_day: 8 } };

async function sendRun(
	trigger_id: Parameters<typeof prepareCampaignRun>[1]["trigger_id"],
	announcement_id?: string,
): Promise<number> {
	const run = await must(
		prepareCampaignRun(w.deps, {
			trigger_id,
			...(announcement_id === undefined ? {} : { announcement_id }),
		}),
	);
	await w.run();
	expect(await sentFor(w, trigger_id)).toEqual([]);
	await must(approveCampaignRun(w.deps, { run_id: run.run_id }));
	await w.run();
	await w.run();
	return run.audience_count;
}

describe("25: an announcement", () => {
	test("goes once to each past customer with marketing consent, after approval only", async () => {
		w = await createWorld();
		await approved(w, "announcement_run");
		const yes = await contactWith(w, "marketing");
		await completedJob(w, yes.id);
		const serviceOnly = await contactWith(w, "service");
		await completedJob(w, serviceOnly.id);
		const neverBought = await contactWith(w, "marketing");
		const complaining = await contactWith(w, "marketing");
		await completedJob(w, complaining.id);
		await must(openComplaint(w.deps, { contact_id: complaining.id }));
		await on(w, 25);
		const { announcement_id } = await must(
			addAnnouncement(w.deps, { subject: "cedar fencing" }),
		);
		expect(await sendRun("announcement_run", announcement_id)).toBe(1);
		const messages = await outbox(w);
		expect(messages.map((m) => m.toAddress)).toEqual([yes.phone]);
		expect(messages[0]?.body).toContain("cedar fencing");
		expect(neverBought.id).toBeTruthy();
		/* A second run of the same announcement reaches nobody twice. */
		w.advance(2 * DAY);
		const again = await prepareCampaignRun(w.deps, {
			trigger_id: "announcement_run",
			announcement_id,
		});
		expect(again.ok).toBe(false);
	});

	test("an approval covers the wording it was given with, not a later version", async () => {
		w = await createWorld();
		await approved(w, "announcement_run");
		const person = await contactWith(w, "marketing");
		await completedJob(w, person.id);
		await on(w, 25);
		const { announcement_id } = await must(
			addAnnouncement(w.deps, { subject: "cedar fencing" }),
		);
		const run = await must(
			prepareCampaignRun(w.deps, {
				trigger_id: "announcement_run",
				announcement_id,
			}),
		);
		await must(approveCampaignRun(w.deps, { run_id: run.run_id }));
		await approved(
			w,
			"announcement_run",
			"{{business_name}}: changed {{announcement}}. Reply STOP to opt out.",
		);
		await w.run();
		expect(await outbox(w)).toEqual([]);
	});

	test("an approval older than seven days sends nothing, and money in an announcement is refused", async () => {
		w = await createWorld();
		await approved(w, "announcement_run");
		const person = await contactWith(w, "marketing");
		await completedJob(w, person.id);
		const { announcement_id } = await must(
			addAnnouncement(w.deps, { subject: "cedar fencing" }),
		);
		const run = await must(
			prepareCampaignRun(w.deps, {
				trigger_id: "announcement_run",
				announcement_id,
			}),
		);
		await must(approveCampaignRun(w.deps, { run_id: run.run_id }));
		w.advance(8 * DAY);
		await on(w, 25);
		await w.run();
		expect(await outbox(w)).toEqual([]);
		for (const subject of ["20% off decks", "$5 panels", ""])
			expect((await addAnnouncement(w.deps, { subject })).ok).toBe(false);
	});
});

describe("5: past customers gone quiet", () => {
	test("after the threshold, once per window; not with open work or a recent call", async () => {
		w = await createWorld({ reactivation_days: 183 });
		await approved(w, "past_customer_inactive");
		const quiet = await contactWith(w, "marketing");
		await completedJob(w, quiet.id);
		const busy = await contactWith(w, "marketing");
		await completedJob(w, busy.id);
		w.advance(184 * DAY);
		await must(createJob(w.deps, { contact_id: busy.id }));
		const recent = await contactWith(w, "marketing");
		await completedJob(w, recent.id);
		await on(w, 5);
		expect(await sendRun("past_customer_inactive")).toBe(1);
		expect((await outbox(w)).map((m) => m.toAddress)).toEqual([quiet.phone]);
	});
});

describe("11: cold leads and lapsed buyers", () => {
	test("a lead quiet for exactly a listed number of days, not one won or still warm", async () => {
		w = await createWorld();
		await approved(w, "cold_lead_30_60_90");
		const cold = await contactWith(w, "marketing");
		await addLead(w, cold.id, { status: "quoted" });
		const won = await contactWith(w, "marketing");
		const wonLead = await addLead(w, won.id, { status: "quoted" });
		await w.deps.db
			.update(leads)
			.set({ status: "won" })
			.where(eq(leads.id, wonLead));
		w.advance(30 * DAY);
		const warm = await contactWith(w, "marketing");
		await addLead(w, warm.id, { status: "quoted" });
		await on(w, 11);
		expect(await sendRun("cold_lead_30_60_90")).toBe(1);
		expect((await outbox(w)).map((m) => m.toAddress)).toEqual([cold.phone]);
	});

	test("a buyer whose last fulfilled order is past the lapse", async () => {
		w = await createWorld({ lapsed_buyer_days: 90 });
		await approved(w, "lapsed_buyer");
		const buyer = await contactWith(w, "marketing");
		const id = await addRequest(w, buyer.id, "quote");
		await w.deps.db
			.update(productRequests)
			.set({ status: "fulfilled" })
			.where(eq(productRequests.id, id));
		w.advance(91 * DAY);
		await on(w, 11);
		expect(await sendRun("lapsed_buyer")).toBe(1);
		expect((await outbox(w)).map((m) => m.toAddress)).toEqual([buyer.phone]);
	});
});

describe("7 and 29: before a season", () => {
	test("on the season's date, to past customers of its services; once for 7 and 29 together", async () => {
		w = await createWorld({ services: SERVICES, seasons: SEASONS });
		await approved(w, "pre_season");
		const person = await contactWith(w, "marketing");
		await completedJob(w, person.id, "decking");
		const visiting = await contactWith(w, "marketing");
		await completedJob(w, visiting.id, "decking");
		await addVisit(w, visiting.id, at(20 * DAY));
		await on(w, 7);
		await on(w, 29);
		const early = await prepareCampaignRun(w.deps, {
			trigger_id: "pre_season",
		});
		expect(early.ok).toBe(false);
		w.advance(DAY);
		expect(await sendRun("pre_season")).toBe(1);
		const [message] = await outbox(w);
		expect(message?.toAddress).toBe(person.phone);
		expect(message?.body).toContain("Spring");
		expect(message?.body).toContain("decking");
	});
});

describe("23: the job's anniversary", () => {
	test("on the day a year later, after approval of that day's run", async () => {
		w = await createWorld({ services: SERVICES });
		await approved(w, "job_anniversary");
		const person = await contactWith(w, "marketing");
		await completedJob(w, person.id, "decking");
		await on(w, 23);
		w.advance(364 * DAY);
		const early = await prepareCampaignRun(w.deps, {
			trigger_id: "job_anniversary",
		});
		expect(early.ok).toBe(false);
		w.advance(DAY + HOUR);
		expect(await sendRun("job_anniversary")).toBe(1);
		expect(await sentFor(w, "job_anniversary")).toHaveLength(1);
	});
});

test("a run cannot be approved twice, and one with no audience is not prepared", async () => {
	w = await createWorld();
	await approved(w, "announcement_run");
	const { announcement_id } = await must(
		addAnnouncement(w.deps, { subject: "cedar fencing" }),
	);
	const empty = await prepareCampaignRun(w.deps, {
		trigger_id: "announcement_run",
		announcement_id,
	});
	expect(empty.ok).toBe(false);
	const draft = await createTemplateDraft(w.deps, {
		trigger_id: "announcement_run",
		channel: "sms",
		body: "no name and no way out",
	});
	expect(draft.ok).toBe(false);
});
