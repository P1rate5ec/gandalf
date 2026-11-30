import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	announcements,
	campaignRunMembers,
	campaignRuns,
	contacts,
	messageTemplates,
} from "../../../src/db/schema.js";
import { RUN_LIFE_MS } from "../../../src/services/follow_ups/builders_campaigns.js";
import {
	campaignSha,
	listPreparedCampaigns,
} from "../../../src/services/follow_ups/campaign_shown.js";
import {
	addAnnouncement,
	approveCampaignRun,
	cancelCampaignRun,
	prepareCampaignRun,
} from "../../../src/services/follow_ups/owner_campaigns.js";
import { checksumDatabase } from "../http/support.js";
import { auditRows } from "../services/support.js";
import {
	approved,
	completedJob,
	contactWith,
	createWorld,
	must,
	on,
	outbox,
	type World,
} from "./support.js";

/*
 * F-04, Task 4: the owner's yes to a message to many people covers the words, the announcement and
 * the audience it was shown with; a run that says something else by then is not started.
 */

let w: World;
let people: { id: string; phone: string }[];
beforeEach(async () => {
	w = await createWorld();
	await approved(w, "announcement_run");
	people = [];
	for (const fullName of ["Pat One", "Sam Two"]) {
		const person = await contactWith(w, "marketing", { fullName });
		await completedJob(w, person.id);
		people.push(person);
	}
	await on(w, 25);
});
afterEach(async () => {
	await w.close();
});

async function prepared(subject = "cedar fencing"): Promise<string> {
	const { announcement_id } = await must(addAnnouncement(w.deps, { subject }));
	const run = await must(
		prepareCampaignRun(w.deps, {
			trigger_id: "announcement_run",
			announcement_id,
		}),
	);
	return run.run_id;
}
const shown = async () => {
	const [first] = await listPreparedCampaigns(w.deps);
	if (first === undefined) throw new Error("none is prepared");
	return first;
};
const runRow = async (id: string) =>
	(
		await w.deps.db.select().from(campaignRuns).where(eq(campaignRuns.id, id))
	)[0];
const ANSWERS = [
	["yes", approveCampaignRun],
	["no", cancelCampaignRun],
] as const;

describe("what is shown", () => {
	test("the subject, the count, the words, who comes first, when it lapses, and one hash of it all", async () => {
		const run_id = await prepared();
		const before = await checksumDatabase(w.deps);
		const now = w.now();
		expect(await listPreparedCampaigns(w.deps)).toEqual([
			{
				run_id,
				trigger_id: "announcement_run",
				subject: "cedar fencing",
				audience_count: 2,
				templates: [
					{ channel: "sms", body: expect.stringContaining("{{announcement}}") },
				],
				first_names: expect.arrayContaining(["Pat One", "Sam Two"]),
				created_at: now,
				lapses_at: new Date(now.getTime() + RUN_LIFE_MS),
				content_sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
			},
		]);
		expect((await shown()).first_names).toHaveLength(2);
		expect(await campaignSha(w.deps.db, run_id)).toBe(
			(await shown()).content_sha256,
		);
		expect(await campaignSha(w.deps.db, randomUUID())).toBeUndefined();
		expect(await checksumDatabase(w.deps)).toEqual(before);
	});

	test("three names at the most, each once; a nameless one reads 'No name'", async () => {
		for (const fullName of [null, null, null]) {
			const person = await contactWith(w, "marketing", { fullName });
			await completedJob(w, person.id);
		}
		await w.deps.db
			.update(contacts)
			.set({ fullName: "Pat One" })
			.where(eq(contacts.id, people[1]?.id ?? ""));
		await prepared();
		const { first_names, audience_count } = await shown();
		expect(audience_count).toBe(5);
		expect(first_names).toHaveLength(3);
		for (const name of first_names)
			expect(["Pat One", "No name"]).toContain(name);
		expect(first_names).toContain("No name");
	});

	test("the hash is the same twice and at another hour, and does not follow the order of the rows", async () => {
		const run_id = await prepared();
		const first = (await shown()).content_sha256;
		expect((await shown()).content_sha256).toBe(first);
		w.advance(3_600_000);
		expect((await shown()).content_sha256).toBe(first);
		const members = await w.deps.db
			.select()
			.from(campaignRunMembers)
			.where(eq(campaignRunMembers.runId, run_id));
		await w.deps.db.delete(campaignRunMembers);
		for (const row of members.reverse())
			await w.deps.db
				.insert(campaignRunMembers)
				.values({ ...row, id: randomUUID() });
		expect((await shown()).content_sha256).toBe(first);
	});

	test("two runs of the same words have each their own hash", async () => {
		await prepared("cedar fencing");
		await prepared("stone paths");
		const listed = await listPreparedCampaigns(w.deps);
		expect(listed.map((run) => run.subject)).toEqual([
			"cedar fencing",
			"stone paths",
		]);
		expect(new Set(listed.map((run) => run.content_sha256)).size).toBe(2);
	});

	test("an answered run, and one that lapsed, are not listed; oldest first", async () => {
		const yes = await prepared("one");
		const no = await prepared("two");
		w.advance(1000);
		const open = await prepared("three");
		await must(approveCampaignRun(w.deps, { run_id: yes }));
		await must(cancelCampaignRun(w.deps, { run_id: no }));
		expect((await listPreparedCampaigns(w.deps)).map((r) => r.run_id)).toEqual([
			open,
		]);
		w.advance(RUN_LIFE_MS - 1);
		expect(await listPreparedCampaigns(w.deps)).toHaveLength(1);
		w.advance(1);
		expect(await listPreparedCampaigns(w.deps)).toEqual([]);
	});
});

describe("the yes covers it", () => {
	const alter: Readonly<Record<string, (run_id: string) => Promise<unknown>>> =
		{
			"a member taken out": (run_id) =>
				w.deps.db
					.delete(campaignRunMembers)
					.where(eq(campaignRunMembers.contactId, people[0]?.id ?? run_id))
					.then(() => undefined),
			"a member added": async (run_id) => {
				const person = await contactWith(w, "marketing");
				await w.deps.db.insert(campaignRunMembers).values({
					id: randomUUID(),
					runId: run_id,
					contactId: person.id,
					sourceId: person.id,
					subjectId: person.id,
					occurrence: "added",
				});
			},
			// The count is the same; who is in it is not.
			"one person in place of another": async (run_id) => {
				const person = await contactWith(w, "marketing");
				await w.deps.db
					.update(campaignRunMembers)
					.set({ contactId: person.id })
					.where(eq(campaignRunMembers.contactId, people[0]?.id ?? run_id));
			},
			"another occurrence": (run_id) =>
				w.deps.db
					.update(campaignRunMembers)
					.set({ occurrence: "another" })
					.where(eq(campaignRunMembers.contactId, people[0]?.id ?? run_id))
					.then(() => undefined),
			"the count": (run_id) =>
				w.deps.db
					.update(campaignRuns)
					.set({ audienceCount: 200 })
					.where(eq(campaignRuns.id, run_id))
					.then(() => undefined),
			"the template replaced by a newer version": () =>
				approved(
					w,
					"announcement_run",
					"{{business_name}}: changed {{announcement}}. Reply STOP to opt out.",
				),
			"the words of the same version": () =>
				w.deps.db
					.update(messageTemplates)
					.set({ body: "{{business_name}}: other {{announcement}}." })
					.then(() => undefined),
			"the template retired": () =>
				w.deps.db
					.update(messageTemplates)
					.set({ status: "retired" })
					.then(() => undefined),
			"the template's version": () =>
				w.deps.db
					.update(messageTemplates)
					.set({ version: 9 })
					.then(() => undefined),
			"the run's own template": (run_id) =>
				w.deps.db
					.update(campaignRuns)
					.set({ templates: { sms: randomUUID() } })
					.where(eq(campaignRuns.id, run_id))
					.then(() => undefined),
			"a second channel": async (run_id) => {
				const [row] = await w.deps.db.select().from(messageTemplates);
				await w.deps.db
					.update(campaignRuns)
					.set({ templates: { sms: row?.id, email: row?.id } })
					.where(eq(campaignRuns.id, run_id));
			},
			"the announcement's words": () =>
				w.deps.db
					.update(announcements)
					.set({ subject: "half price roofs" })
					.then(() => undefined),
			"another announcement": async (run_id) => {
				const { announcement_id } = await must(
					addAnnouncement(w.deps, { subject: "cedar fencing" }),
				);
				await w.deps.db
					.update(campaignRuns)
					.set({ announcementId: announcement_id })
					.where(eq(campaignRuns.id, run_id));
			},
		};

	/*
	 * Catches: no comparison; the count hashed in place of the people; a template's id without its
	 * words, or its words without its state (the engine would refuse and the campaign would go to
	 * nobody after a yes); a hash taken when it was prepared; a refusal after the run has moved.
	 */
	test.each(Object.entries(alter))(
		"%s: the shown hash is refused, and nothing moves",
		async (_name, change) => {
			const run_id = await prepared();
			const { content_sha256 } = await shown();
			await change(run_id);
			const stands = await checksumDatabase(w.deps);
			for (const [, go] of ANSWERS)
				expect(await go(w.deps, { run_id, content_sha256 })).toEqual({
					ok: false,
					error: {
						code: "not_allowed",
						message: "The campaign has changed since you saw it.",
					},
				});
			expect(await checksumDatabase(w.deps)).toEqual(stands);
			expect(await runRow(run_id)).toMatchObject({ status: "prepared" });
			await w.run();
			expect(await outbox(w)).toEqual([]);
			// Shown again as it is now, it can be answered.
			await must(
				cancelCampaignRun(w.deps, {
					run_id,
					content_sha256: (await campaignSha(w.deps.db, run_id)) ?? "",
				}),
			);
		},
	);

	test.each(["", "0".repeat(64), "another run's"])(
		"a hash that is not this run's (%s) is refused",
		async (wrong) => {
			const run_id = await prepared("one");
			const other = await prepared("two");
			const content_sha256 =
				wrong === "another run's"
					? ((await campaignSha(w.deps.db, other)) ?? "")
					: wrong;
			const stands = await checksumDatabase(w.deps);
			for (const [, go] of ANSWERS)
				expect(await go(w.deps, { run_id, content_sha256 })).toMatchObject({
					ok: false,
					error: { code: "not_allowed" },
				});
			expect(await checksumDatabase(w.deps)).toEqual(stands);
		},
	);

	test("unchanged, it is approved once and goes to those who were shown", async () => {
		const run_id = await prepared();
		const { content_sha256 } = await shown();
		const form = { run_id, content_sha256 };
		expect(await approveCampaignRun(w.deps, form)).toEqual({
			ok: true,
			value: { run_id },
		});
		const stands = await checksumDatabase(w.deps);
		expect(await approveCampaignRun(w.deps, form)).toMatchObject({
			ok: false,
			error: { code: "invalid_transition" },
		});
		expect(await checksumDatabase(w.deps)).toEqual(stands);
		expect(await auditRows(w.deps.db, "campaign_run_approved")).toHaveLength(1);
		await w.run();
		expect((await outbox(w)).map((m) => m.toAddress).sort()).toEqual(
			people.map((p) => p.phone).sort(),
		);
	});

	test("an answered run says so, though it changed too: a yes after the no moves nothing", async () => {
		const run_id = await prepared();
		const { content_sha256 } = await shown();
		await must(cancelCampaignRun(w.deps, { run_id, content_sha256 }));
		await alter["the count"]?.(run_id);
		for (const [, go] of ANSWERS)
			expect(await go(w.deps, { run_id, content_sha256 })).toMatchObject({
				ok: false,
				error: { code: "invalid_transition" },
			});
		expect(await runRow(run_id)).toMatchObject({ status: "cancelled" });
	});

	test("a yes after it lapsed is refused, with the right hash too", async () => {
		const run_id = await prepared();
		const { content_sha256 } = await shown();
		w.advance(RUN_LIFE_MS);
		const stands = await checksumDatabase(w.deps);
		expect(
			await approveCampaignRun(w.deps, { run_id, content_sha256 }),
		).toMatchObject({ ok: false, error: { code: "not_allowed" } });
		expect(await checksumDatabase(w.deps)).toEqual(stands);
	});

	// The assistant's own start_campaign and cancel_campaign.
	test("without a hash the other callers are served as before", async () => {
		const yes = await prepared("one");
		const no = await prepared("two");
		await approved(
			w,
			"announcement_run",
			"{{business_name}}: changed {{announcement}}. Reply STOP to opt out.",
		);
		await must(approveCampaignRun(w.deps, { run_id: yes }));
		await must(cancelCampaignRun(w.deps, { run_id: no }));
		expect(await runRow(yes)).toMatchObject({ status: "approved" });
		expect(await runRow(no)).toMatchObject({ status: "cancelled" });
	});
});
