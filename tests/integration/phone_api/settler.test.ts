// Lane settler (D-183): the estimate answer is settled by the minute tick and pushed once (FL-272);
// the phone's estimate shows "Mark lead won" and one tap does it (FL-273).
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { ManualClock } from "../../../src/adapters/clock/manual.js";
import { FakePushSender } from "../../../src/adapters/push/fake.js";
import { estimateAnswers, estimates, leads } from "../../../src/db/schema.js";
import { MIN_GAP_MS, PushNotifier } from "../../../src/owner/push/notifier.js";
import {
	sendEstimate,
	stepEstimate,
} from "../../../src/services/office/estimates.js";
import { createQuote } from "../../../src/services/office/quote_builder.js";
import { ownerMinuteTick } from "../../../src/services/owner/minute_tick.js";
import { customerEstimate } from "../../../src/services/quotes/customer_view.js";
import { must } from "../follow_ups/support.js";
import { customer, stockPriceBook } from "../office/support.js";
import { type Harness, harness } from "./support.js";

const TOKEN = "ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]";
let h: Harness;
let who: { contact_id: string; lead_id: string };
let sender: FakePushSender;
let notifier: PushNotifier | undefined;

beforeEach(async () => {
	sender = new FakePushSender();
	h = await harness({
		push: (sources) => {
			notifier = new PushNotifier({ sources, sender });
			return notifier;
		},
	});
	who = await customer(h.deps);
	await stockPriceBook(h.deps);
});
afterEach(async () => h.close());

/** An estimate out with the customer, its lead quoted. */
async function sentQuote(): Promise<string> {
	const made = await must(
		createQuote(h.deps, {
			contact_id: who.contact_id,
			lead_id: who.lead_id,
			job_id: null,
			product_request_id: null,
			title: "Back deck",
			notes: "",
			terms: "",
			valid_until: "2030-03-31",
			lines: [
				{
					item_code: "DECK",
					description: "",
					quantity: "10",
					unit: "",
					unit_price_minor: null,
					markup_bps: 0,
					tax_class: "standard",
				},
			],
		}),
	);
	const seen = {
		estimate_id: made.estimate_id,
		version: made.version,
		total_minor: made.total_minor,
	};
	await must(stepEstimate(h.deps, { ...seen, to: "approved" }));
	await must(sendEstimate(h.deps, { ...seen, channel: "in_person" }));
	await h.deps.db
		.update(leads)
		.set({ status: "quoted" })
		.where(eq(leads.id, who.lead_id));
	return made.estimate_id;
}

/** The customer's acceptance as the site records it. */
async function accepted(estimate_id: string): Promise<void> {
	const view = await customerEstimate(
		h.deps.db,
		h.deps.config.business.name,
		estimate_id,
		1,
	);
	await h.deps.db.insert(estimateAnswers).values({
		estimateId: estimate_id,
		version: 1,
		versionHash: view?.version_hash ?? "",
		kind: "accepted",
		signerName: "Pat Example",
		addressHash: "a".repeat(64),
		answeredAt: h.deps.clock.now(),
	});
}

const stateInDb = async (id: string) =>
	(await h.deps.db.select().from(estimates).where(eq(estimates.id, id)))[0]
		?.state;
const leadStatus = async () =>
	(await h.deps.db.select().from(leads).where(eq(leads.id, who.lead_id)))[0]
		?.status;

describe("FL-272: settled within a minute, pushed once", () => {
	test("the tick applies the answer with no phone request, and the push goes out once", async () => {
		const id = await sentQuote();
		await h.post("/push/token", { token: TOKEN, platform: "ios" });
		await notifier?.tick();
		expect(sender.sent).toHaveLength(0);

		await accepted(id);
		await ownerMinuteTick(h.deps);
		expect(await stateInDb(id)).toBe("accepted");
		(h.deps.clock as ManualClock).advance(1_000);
		await notifier?.tick();
		expect(sender.sent).toHaveLength(1);
		expect(sender.sent[0]).toMatchObject({
			body: "A customer answered an estimate.",
			link: { tab: "quotes", id },
		});

		// More ticks, more beats, and the owner reading the estimate: still one push.
		for (let i = 0; i < 3; i++) {
			await ownerMinuteTick(h.deps);
			(h.deps.clock as ManualClock).advance(MIN_GAP_MS + 1_000);
			await notifier?.tick();
		}
		await h.get(`/estimates/${id}`);
		(h.deps.clock as ManualClock).advance(MIN_GAP_MS + 1_000);
		await notifier?.tick();
		expect(sender.sent).toHaveLength(1);
	});
});

describe("FL-273: the phone's estimate offers Mark lead won", () => {
	test("no offer while it is out; offered once accepted; one tap wins the lead; then no offer", async () => {
		const id = await sentQuote();
		expect((await h.get(`/estimates/${id}`)).body.suggestion).toBeNull();
		await accepted(id);
		await ownerMinuteTick(h.deps);
		const detail = await h.get(`/estimates/${id}`);
		expect(detail.body.state).toBe("accepted");
		expect(detail.body.suggestion).toEqual({
			kind: "mark_lead_won",
			lead_id: who.lead_id,
			title: "Mark lead won",
			detail: "The customer accepted this estimate. The lead is still open.",
		});
		// Nothing moved by itself.
		expect(await leadStatus()).toBe("quoted");

		const tap = await h.post(`/estimates/${id}/lead-won`);
		expect(tap.status).toBe(200);
		expect(tap.body).toEqual({ lead_id: who.lead_id, status: "won" });
		expect(await leadStatus()).toBe("won");
		expect((await h.get(`/estimates/${id}`)).body.suggestion).toBeNull();
		// The offer raises no approval card and no second push.
		expect((await h.get("/approvals")).body.approvals).toEqual([]);
	});

	test("refused for an estimate still out, and for one that does not exist; an unpaired phone gets nothing", async () => {
		const id = await sentQuote();
		const out = await h.post(`/estimates/${id}/lead-won`);
		expect(out.status).toBe(409);
		expect(await leadStatus()).toBe("quoted");
		expect(
			(await h.post("/estimates/00000000-0000-4000-8000-00000000dead/lead-won"))
				.status,
		).toBe(404);
		h.token = "x".repeat(32);
		expect((await h.post(`/estimates/${id}/lead-won`)).status).toBe(401);
	});
});

describe("GET /usage (More > Usage, the warning on Today)", () => {
	test("this month's counts and the caps' headroom; unknown spend stays null; an unpaired phone gets nothing", async () => {
		const got = await h.get("/usage");
		expect(got.status).toBe(200);
		expect(got.body).toMatchObject({
			timezone: "America/Toronto",
			calls: {
				handled: expect.any(Number),
				simulated: expect.any(Number),
				web_chats: 0,
			},
			messages_sent: expect.any(Number),
			model: {
				assistant: { turns: 0, input_tokens: 0, output_tokens: 0 },
				receptionist_tokens: null,
				spend: null,
			},
			warn_at_pct: 80,
			warning: null,
		});
		expect(got.body.month.key).toMatch(/^\d{4}-\d{2}$/);
		expect(got.body.caps.map((c: { key: string }) => c.key)).toEqual([
			"max_calls_per_day",
			"max_calls_per_number_per_day",
			"max_withheld_calls_per_day",
			"max_web_chats_per_day",
		]);
		expect(got.body.caps[0]).toMatchObject({ limit: 500, warn: false });
		h.token = "x".repeat(32);
		expect((await h.get("/usage")).status).toBe(401);
	});
});
