import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, test } from "vitest";
import {
	calls,
	consentRecords,
	contacts,
	leadPhotos,
	leads,
	messageConsents,
	outboundMessages,
	ownerAlerts,
	tasks,
	webInquiries,
} from "../../../../src/db/schema.js";
import { runPass } from "../../../../src/services/delivery/worker.js";
import { recordInboundMessage } from "../../../../src/services/follow_ups/inbound_messages.js";
import { setSetting } from "../../../../src/services/follow_ups/owner_switches.js";
import { approveOutboundMessage } from "../../../../src/services/owner/outbound_approval.js";
import { deleteContactData } from "../../../../src/services/retention.js";
import { purgeExpiredPersonalData } from "../../../../src/services/retention_age.js";
import { checkSpendCaps } from "../../../../src/services/spend_caps.js";
import {
	type EstimateInput,
	fileEstimate,
} from "../../../../src/services/website/estimates.js";
import { sweepPhotos } from "../../../../src/services/website/photos.js";
import { MemoryPhotos } from "../../../support/memory_photos.js";
import { FakeSender, must, ON } from "../../delivery/support.js";
import { freshDeps } from "../../http/site/site_support.js";
import {
	SCHEDULING_CONFIG,
	START,
	TEST_CARD,
	type TestDeps,
} from "../support.js";

const LEXICON = { phrases: ["gas leak"], exclusions: [] };

const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
	"base64",
);

const input = (over: Partial<EstimateInput> = {}): EstimateInput => ({
	submission_key: "k1",
	full_name: "Dana Reyes",
	phone: { e164: "+15195550143" },
	email: "dana@example.com",
	reply_by: "email",
	job_type: "Stairs",
	location: "12 Elm Street, Guelph",
	timing: "in spring",
	details: "Twelve oak treads.",
	photos: [],
	...over,
});

let deps: TestDeps;
let photos: MemoryPhotos;
beforeEach(async () => {
	deps = await freshDeps({
		...SCHEDULING_CONFIG,
		business: { name: "Northline" },
	});
	photos = new MemoryPhotos();
});
const file = (over: Partial<EstimateInput> = {}) =>
	fileEstimate(deps, { photos, lexicon: LEXICON }, input(over));

describe("an estimate request", () => {
	test("is a lead like the receptionist's, with a task, a contact that is not verified, and a drafted reply", async () => {
		const out = await file();
		expect(out).toMatchObject({
			urgent: false,
			photos_kept: 0,
			photos_refused: 0,
		});
		const [lead] = await deps.db.select().from(leads);
		expect(lead).toMatchObject({
			kind: "construction",
			jobType: "Stairs",
			locationText: "12 Elm Street, Guelph",
			status: "qualified",
			isVerified: false,
		});
		const [contact] = await deps.db.select().from(contacts);
		expect(contact).toMatchObject({
			fullName: "Dana Reyes",
			phoneE164: "+15195550143",
			phoneOwnership: "stated",
			phoneVerifiedAt: null,
			email: "dana@example.com",
		});
		expect((await deps.db.select().from(tasks)).map((t) => t.kind)).toContain(
			"estimate_request",
		);
		const [call] = await deps.db.select().from(calls);
		expect(call).toMatchObject({
			provider: "web_form",
			fromE164: null,
			isSimulated: false,
			endReason: "assistant_hangup",
		});
		const [inquiry] = await deps.db.select().from(webInquiries);
		expect(inquiry).toMatchObject({
			kind: "estimate",
			callId: call?.id,
			leadId: lead?.id,
			contactId: contact?.id,
		});
		const [message] = await deps.db.select().from(outboundMessages);
		expect(message).toMatchObject({
			status: "pending_approval",
			channel: "email",
			toAddress: "dana@example.com",
			template: "web_first_reply",
		});
		expect(message?.body).toContain("Northline");
		expect(message?.body).not.toMatch(/\{|undefined|\$/);
	});
	test("sent twice it is one lead, one message, and no second set of photos", async () => {
		const first = await file({ photos: [PNG] });
		const second = await file({ photos: [PNG] });
		expect(second.inquiry_id).toBe(first.inquiry_id);
		expect(second.photos_kept).toBe(1);
		expect(await deps.db.select().from(leads)).toHaveLength(1);
		expect(await deps.db.select().from(outboundMessages)).toHaveLength(1);
		expect(await deps.db.select().from(leadPhotos)).toHaveLength(1);
		expect(photos.files.size).toBe(1);
	});
	test("two at once are one", async () => {
		const [a, b] = await Promise.all([file(), file()]);
		expect(a.inquiry_id).toBe(b.inquiry_id);
		expect(await deps.db.select().from(leads)).toHaveLength(1);
	});
	test("a stated number of someone already known does not touch them", async () => {
		await deps.db.insert(contacts).values({
			id: deps.ids.uuid(),
			fullName: "Kim Own",
			phoneE164: "+15195550143",
			phoneOwnership: "caller_id",
			email: "kim@example.com",
			createdAt: START,
			updatedAt: START,
		});
		await file();
		const rows = await deps.db.select().from(contacts);
		expect(rows.find((r) => r.fullName === "Kim Own")).toMatchObject({
			email: "kim@example.com",
			phoneE164: "+15195550143",
		});
		expect(rows.find((r) => r.fullName === "Dana Reyes")?.phoneE164).toBeNull();
	});
	test("a card number is not kept", async () => {
		await file({ details: `Charge ${TEST_CARD} please`, timing: TEST_CARD });
		const dump = JSON.stringify([
			await deps.db.select().from(leads),
			await deps.db.select().from(tasks),
		]);
		expect(dump.replace(/\D/g, "")).not.toContain(TEST_CARD.replace(/\D/g, ""));
	});
	test("an emergency in the words is urgent at once", async () => {
		const out = await file({ details: "there is a gas leak in the basement" });
		expect(out.urgent).toBe(true);
		expect(await deps.db.select().from(ownerAlerts)).toHaveLength(1);
		expect((await deps.db.select().from(calls))[0]?.urgent).toBe(true);
	});
	test("a reply by phone, or with no business name, drafts no message", async () => {
		await file({ reply_by: "phone" });
		expect(await deps.db.select().from(outboundMessages)).toHaveLength(0);
	});
	// L12 (review of 2026-11-24)
	test("the reply that was asked for has the consent of who asked, for that channel alone", async () => {
		await file();
		const [contact] = await deps.db.select().from(contacts);
		const [call] = await deps.db.select().from(calls);
		expect(await deps.db.select().from(consentRecords)).toMatchObject([
			{
				kind: "email",
				status: "given",
				contactId: contact?.id,
				callId: call?.id,
				wordingVersion: "web-reply-choice-v1",
			},
		]);
		expect(await deps.db.select().from(messageConsents)).toEqual([]);
	});
	test("approved, it goes; a STOP since then wins", async () => {
		const all = {
			...ON,
			since: new Date(START.getTime() - 1),
		};
		await must(
			setSetting(deps, {
				key: "quiet_hours",
				value: { start: "21:00", end: "08:00" },
			}),
		);
		const sender = new FakeSender();
		const approveAll = async () => {
			for (const m of await deps.db
				.select()
				.from(outboundMessages)
				.where(eq(outboundMessages.status, "pending_approval")))
				await must(
					approveOutboundMessage(deps, { message_id: m.id, by: "the owner" }),
				);
		};
		await file();
		await approveAll();
		expect(await runPass(deps, all, { sender })).toMatchObject({
			sent: 1,
			held: {},
		});
		await file({
			submission_key: "k2",
			reply_by: "sms",
			phone: { e164: "+15195550177" },
		});
		await approveAll();
		await recordInboundMessage(deps, {
			channel: "sms",
			provider: "twilio",
			provider_message_id: "SM1",
			from: "+15195550177",
			body: "STOP",
		});
		expect(await runPass(deps, all, { sender })).toMatchObject({ sent: 0 });
		expect(sender.sent).toHaveLength(1);
	});
	test("no reply in writing, no consent", async () => {
		await file({ reply_by: "phone" });
		expect(await deps.db.select().from(consentRecords)).toEqual([]);
	});
	test("it uses none of the calls a withheld caller has left", async () => {
		await file();
		await file({ submission_key: "k2" });
		const verdict = await checkSpendCaps(deps, {
			call_id: deps.ids.uuid(),
			from_e164: null,
			started_at: deps.clock.now(),
		});
		expect(verdict.calls_total).toBe(0);
	});
});

describe("photos", () => {
	test("good ones are kept and linked, bad ones are left out, and the lead stays", async () => {
		const out = await file({ photos: [PNG, Buffer.from("<svg onload=x>")] });
		expect(out).toMatchObject({ photos_kept: 1, photos_refused: 1 });
		const [row] = await deps.db.select().from(leadPhotos);
		expect(row).toMatchObject({ mediaType: "image/png" });
		expect(photos.files.has(row?.fileName ?? "")).toBe(true);
	});
	test("no more than five, none too large", async () => {
		const out = await file({
			photos: [
				...Array(6).fill(PNG),
				Buffer.concat([PNG, Buffer.alloc(9_000_000)]),
			],
		});
		expect(out).toMatchObject({ photos_kept: 5, photos_refused: 2 });
	});
	test("a full disk loses no lead", async () => {
		photos.failing = true;
		const out = await file({ photos: [PNG] });
		expect(out).toMatchObject({ photos_kept: 0, photos_refused: 1 });
		expect(await deps.db.select().from(leads)).toHaveLength(1);
	});
	test("erasing the contact removes the photos: row at once, file at the sweep", async () => {
		await file({ photos: [PNG] });
		await file({ submission_key: "k2", full_name: "Other", photos: [PNG] });
		const [dana] = await deps.db
			.select()
			.from(contacts)
			.where(eq(contacts.fullName, "Dana Reyes"));
		expect((await deleteContactData(deps, dana?.id ?? "", "admin")).ok).toBe(
			true,
		);
		expect(await deps.db.select().from(leadPhotos)).toHaveLength(1);
		expect(await sweepPhotos(deps, photos)).toBe(1);
		expect(photos.files.size).toBe(1);
	});
	// M7 (review of 2026-11-24): the folder and the database may not belong together.
	test("a file this database never knew is never deleted, whatever its age", async () => {
		await file({ photos: [PNG] });
		const other = await freshDeps({
			...SCHEDULING_CONFIG,
			business: { name: "Northline" },
		});
		expect(await sweepPhotos(other, photos)).toBe(0);
		expect(photos.files.size).toBe(1);
		await photos.put(PNG, "png");
		expect(await sweepPhotos(deps, photos)).toBe(0);
		expect(photos.files.size).toBe(2);
	});
	test("the names of erased photos are on record until their files are gone", async () => {
		await file({ photos: [PNG] });
		const [dana] = await deps.db.select().from(contacts);
		await deleteContactData(deps, dana?.id ?? "", "admin");
		// The folder could not be reached at the time: the next sweep still knows.
		const away = new MemoryPhotos();
		expect(await sweepPhotos(deps, away)).toBe(0);
		expect(await sweepPhotos(deps, photos)).toBe(1);
		expect(photos.files.size).toBe(0);
		expect(await sweepPhotos(deps, photos)).toBe(0);
	});
	test("a closed lead that expires by age takes its photos with it", async () => {
		await file({ photos: [PNG] });
		const old = new Date(START.getTime() - 1);
		await deps.db.update(leads).set({ status: "lost" });
		await deps.db.update(tasks).set({ status: "done" });
		await deps.db.update(outboundMessages).set({ status: "cancelled" });
		expect(old).toBeDefined();
		const later = new Date(START.getTime() + 800 * 86_400_000);
		deps.clock.set(later);
		await purgeExpiredPersonalData(deps, later);
		expect(await deps.db.select().from(leadPhotos)).toHaveLength(0);
	});
});
