// The "style" section of docs/mobile/api-contract.md (D-155), through the phone API, against a
// seeded fictional business. Everything is simulated; nothing is sent.
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	auditEvents,
	messageTemplates,
	outboundMessages,
	writingStyleObservations,
} from "../../../src/db/schema.js";
import { messageToContact } from "../../../src/services/office/messages.js";
import { draftStyler } from "../../../src/services/owner/style.js";
import { TEST_CARD } from "../services/support.js";
import { CONTACT, type Harness, harness, seed } from "./support.js";

let h: Harness;
beforeEach(async () => {
	h = await harness();
	await seed(h.deps);
});
afterEach(async () => {
	await h.close();
});

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

/** The waiting message's approval as the phone sees it. */
async function shown(messageId: string) {
	const { approvals } = (await h.get("/approvals")).body;
	const one = approvals.find(
		(a: { id: string }) => a.id === `message:${messageId}`,
	);
	if (one === undefined) throw new Error("not listed");
	return one as { id: string; payload: string; payload_sha256: string };
}

async function draft(body: string, style?: boolean) {
	const made = await h.post(`/inbox/${CONTACT}/draft`, {
		channel: "sms",
		body,
		...(style === undefined ? {} : { style }),
	});
	expect(made.status).toBe(200);
	return made.body as { approval_id: string; body: string; styled: boolean };
}

const observations = () => h.deps.db.select().from(writingStyleObservations);

const SAMPLES = [
	"Hey Sam, we'll swing by Tuesday. No worries if not. Thanks!",
	"Hey Jo, all done today, no worries. Thanks!",
	"Hey Lee, we're on track for the deck. No worries. Thanks!",
];

describe("the style section", () => {
	test("off and empty until the owner turns it on; settings are checked", async () => {
		const first = await h.get("/style");
		expect(first.body).toEqual({
			enabled: false,
			ready: false,
			evidence: { approved: 0, edited: 0, samples: 0 },
			learned: {},
			overrides: {},
			effective: {
				greeting: null,
				sign_off: null,
				formality: "neutral",
				length: "medium",
				emoji: "never",
				phrases: [],
				avoid: [],
			},
			updated_at: null,
		});
		expect((await h.post("/style/switch", { on: true })).body.enabled).toBe(
			true,
		);
		const set = await h.post("/style", {
			overrides: {
				greeting: "Hi {name},",
				sign_off: "Thanks, Bobby",
				formality: "casual",
			},
		});
		expect(set.body.effective).toMatchObject({
			greeting: "Hi {name},",
			sign_off: "Thanks, Bobby",
			formality: "casual",
		});
		for (const bad of [
			{ overrides: { sign_off: "Call 416 555 0101" } },
			{ overrides: { greeting: "Hi {first}," } },
			{ overrides: { colour: "red" } },
		])
			expect((await h.post("/style", bad)).status).toBe(422);
		expect((await h.post("/style", { greeting: "Hi" })).status).toBe(400);
		expect((await h.post("/style/reset", {})).status).toBe(400);
		// Settings are audited by their names only, never the words.
		const audits = await h.deps.db
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.action, "writing_style_set"));
		expect(JSON.stringify(audits)).not.toContain("Bobby");
	});

	test("samples teach it; what is kept holds no customer data; reset forgets", async () => {
		for (const text of SAMPLES)
			expect((await h.post("/style/samples", { text })).status).toBe(200);
		const view = (await h.get("/style")).body;
		expect(view.ready).toBe(true);
		expect(view.evidence.samples).toBe(3);
		expect(view.learned).toMatchObject({
			greeting: "Hey {name},",
			sign_off: "Thanks!",
			formality: "casual",
			length: "short",
		});
		expect(view.learned.phrases).toContain("no worries");
		const kept = JSON.stringify(await observations());
		for (const leak of ["Sam", "Jo", "Lee", "Tuesday"])
			expect(kept).not.toContain(leak);
		expect(
			(await h.post("/style/samples", { text: `pay with ${TEST_CARD}` }))
				.status,
		).toBe(422);
		const reset = await h.post("/style/reset", { confirm: true });
		expect(reset.body).toMatchObject({
			ready: false,
			overrides: {},
			learned: {},
		});
		expect(await observations()).toHaveLength(0);
	});

	test("preview shows before and after and changes nothing", async () => {
		await h.post("/style", {
			overrides: { greeting: "Hey {name},", sign_off: "Thanks!" },
		});
		const p = await h.post("/style/preview", {
			text: "Your visit is on 14 Jan at 9:00. Reply STOP to opt out.",
		});
		expect(p.body).toEqual({
			enabled: false,
			before: "Your visit is on 14 Jan at 9:00. Reply STOP to opt out.",
			after:
				"Hey Sam, your visit is on 14 Jan at 9:00. Thanks! Reply STOP to opt out.",
			changes: [
				{ code: "greeting", words: "Added your greeting" },
				{ code: "sign_off", words: "Added your sign-off" },
			],
			avoided: [],
		});
		expect(await h.deps.db.select().from(outboundMessages)).toHaveLength(0);
	});

	test("his approved own words and his edits teach it, only while it is on, with names and numbers out", async () => {
		// Off: nothing is learned.
		const off = await draft("Hey Pat, see you at 9. Thanks!");
		const offId = off.approval_id.slice("message:".length);
		const offShown = await shown(offId);
		await h.post(`/approvals/${offShown.id}`, {
			answer: "approve",
			shown_sha256: offShown.payload_sha256,
		});
		expect(await observations()).toHaveLength(0);

		await h.post("/style/switch", { on: true });
		const mine = await draft(
			"Hey Pat, the deck at 18 Birch Lane is done. Thanks!",
			false,
		);
		const mineId = mine.approval_id.slice("message:".length);
		const mineShown = await shown(mineId);
		expect(
			(
				await h.post(`/approvals/${mineShown.id}`, {
					answer: "approve",
					shown_sha256: mineShown.payload_sha256,
				})
			).body,
		).toEqual({ outcome: "approved" });

		const other = await draft(
			"Dear Pat Example, kindly note the visit regarding 416-555-0101.",
			false,
		);
		const otherId = other.approval_id.slice("message:".length);
		const otherShown = await shown(otherId);
		const changed = await h.post(`/messages/${otherId}/change`, {
			shown_sha256: otherShown.payload_sha256,
			body: "Hey Pat, quick note on the visit. Thanks!",
		});
		expect(changed.body).toMatchObject({ outcome: "changed_words" });

		const rows = await observations();
		expect(rows.map((r) => r.source).sort()).toEqual(["approved", "edited"]);
		const edit = rows.find((r) => r.source === "edited");
		expect(edit?.removed).toEqual(
			expect.arrayContaining(["dear", "kindly", "regarding"]),
		);
		const kept = JSON.stringify(rows);
		for (const leak of ["Pat", "Example", "Birch", "416", "555", "0101", "18"])
			expect(kept).not.toContain(leak);
	});

	test("a styled draft still waits for a yes to its exact bytes", async () => {
		await h.post("/style/switch", { on: true });
		await h.post("/style", {
			overrides: {
				greeting: "Hey {name},",
				sign_off: "Thanks!",
				formality: "casual",
			},
		});
		const made = await draft("We will be there at 9.");
		expect(made).toMatchObject({
			styled: true,
			body: "Hey Pat, we'll be there at 9. Thanks!",
		});
		const id = made.approval_id.slice("message:".length);
		const one = await shown(id);
		expect(one.payload).toContain("Hey Pat, we'll be there at 9. Thanks!");
		expect(one.payload_sha256).toBe(sha(one.payload));
		// The unstyled words' hash is not what was shown: refused.
		const before = await draft("We will be there at 9.", false);
		expect(before.styled).toBe(false);
		expect(
			(
				await h.post(`/approvals/${one.id}`, {
					answer: "approve",
					shown_sha256: sha("We will be there at 9."),
				})
			).body,
		).toEqual({ outcome: "changed" });
		expect(
			(
				await h.post(`/approvals/${one.id}`, {
					answer: "approve",
					shown_sha256: one.payload_sha256,
				})
			).body,
		).toEqual({ outcome: "approved" });
	});

	test("restyling a waiting message is his change by the hash shown; the old hash is then worth nothing", async () => {
		const plain = await draft("Your visit is on 14 Jan.");
		const id = plain.approval_id.slice("message:".length);
		const first = await shown(id);
		expect(
			(
				await h.post(`/style/messages/${id}`, {
					shown_sha256: first.payload_sha256,
				})
			).body.error,
		).toBe("style_off");
		await h.post("/style/switch", { on: true });
		await h.post("/style", {
			overrides: { greeting: "Hey {name},", sign_off: "Thanks!" },
		});
		expect(
			(await h.post(`/style/messages/${id}`, { shown_sha256: "0".repeat(64) }))
				.body,
		).toEqual({ outcome: "changed" });
		const done = await h.post(`/style/messages/${id}`, {
			shown_sha256: first.payload_sha256,
		});
		expect(done.body).toMatchObject({
			outcome: "restyled",
			approval_id: `message:${id}`,
		});
		const [row] = await h.deps.db
			.select()
			.from(outboundMessages)
			.where(eq(outboundMessages.id, id));
		expect(row?.body).toBe("Hey Pat, your visit is on 14 Jan. Thanks!");
		expect(row?.status).toBe("pending_approval");
		// Not learned from: these are the style's words, not his.
		expect(await observations()).toHaveLength(0);
		expect(
			(
				await h.post(`/approvals/${first.id}`, {
					answer: "approve",
					shown_sha256: first.payload_sha256,
				})
			).body,
		).toEqual({ outcome: "changed" });
		const again = await h.post(`/style/messages/${id}`, {
			shown_sha256: (await shown(id)).payload_sha256,
		});
		expect(again.body).toEqual({ outcome: "unchanged" });
		expect(
			(
				await h.post(
					`/style/messages/${"0".repeat(8)}-0000-4000-8000-000000000000`,
					{ shown_sha256: "0".repeat(64) },
				)
			).status,
		).toBe(404);
	});

	test("a follow-up's wording: a styled draft version, never approved by this", async () => {
		expect(
			(
				await h.post("/style/templates", {
					trigger_id: "reminder_before_visit",
					channel: "sms",
				})
			).body.error,
		).toBe("style_off");
		await h.post("/style/switch", { on: true });
		await h.post("/style", {
			overrides: { greeting: "Hey {name},", sign_off: "Thanks!" },
		});
		const made = await h.post("/style/templates", {
			trigger_id: "reminder_before_visit",
			channel: "sms",
		});
		expect(made.body).toMatchObject({
			state: "draft",
			body: "{{business_name}}: Hey, a reminder of our visit on {{visit_time}}. Reply if that no longer works. Thanks! Reply STOP to opt out.",
		});
		const [row] = await h.deps.db
			.select()
			.from(messageTemplates)
			.where(eq(messageTemplates.id, made.body.template_id));
		expect(row?.status).toBe("draft");
		expect(
			(await h.post("/style/templates", { trigger_id: "nope", channel: "sms" }))
				.status,
		).toBe(404);
	});

	test("the office's code-written words take the style only where the owner's side gave a styler", async () => {
		await h.post("/style/switch", { on: true });
		await h.post("/style", {
			overrides: { greeting: "Hey {name},", sign_off: "Thanks!" },
		});
		const write = (
			deps:
				| typeof h.deps
				| (typeof h.deps & { style_drafts: typeof draftStyler }),
		) =>
			deps.db.transaction(async (tx) => {
				const made = await messageToContact(
					tx,
					{ ...deps, db: tx },
					{
						contact_id: CONTACT,
						channel: "sms",
						template: "estimate",
						body: "Your estimate 1042 for CAD 12,500.00 is ready.",
						key: `test:${deps === h.deps ? "plain" : "styled"}`,
					},
				);
				if (!made.ok || made.value === null) throw new Error("not written");
				const [row] = await tx
					.select()
					.from(outboundMessages)
					.where(eq(outboundMessages.id, made.value));
				return row?.body;
			});
		expect(await write(h.deps)).toBe(
			"Your estimate 1042 for CAD 12,500.00 is ready.",
		);
		expect(await write({ ...h.deps, style_drafts: draftStyler })).toBe(
			"Hey Pat, your estimate 1042 for CAD 12,500.00 is ready. Thanks!",
		);
	});

	test("a styler that cannot read gives the words back unchanged", async () => {
		const broken = {
			transaction: async () => {
				throw new Error("down");
			},
		} as unknown as typeof h.deps.db;
		expect(
			await draftStyler(broken, {
				body: "As written.",
				channel: "sms",
				contact_id: null,
			}),
		).toBe("As written.");
	});
});
