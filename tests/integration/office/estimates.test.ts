import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	contacts,
	estimates,
	estimateVersions,
	followUpOwnerEvents,
	jobs,
	leads,
	officeLines,
	outboundMessages,
	quoteSentEvents,
} from "../../../src/db/schema.js";
import {
	getEstimate,
	listEstimates,
} from "../../../src/services/office/estimate_views.js";
import {
	draftEstimate,
	openJobFromEstimate,
	reviseEstimate,
	sendEstimate,
	stepEstimate,
} from "../../../src/services/office/estimates.js";
import type { LineInput } from "../../../src/services/office/lines.js";
import { OWNER_PAGE } from "../../../src/services/office/owner_words.js";
import { setPriceBookItemActive } from "../../../src/services/office/price_book.js";
import { must } from "../follow_ups/support.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import {
	bookLine,
	CONFIG,
	customer,
	ownerLine,
	releaseAll,
	stockPriceBook,
	TAXED,
	taskSaying,
} from "./support.js";

let deps: TestDeps;
let who: { contact_id: string; lead_id: string };
const start = async (config: unknown) => {
	deps = await createTestDeps(config);
	who = await customer(deps);
	await stockPriceBook(deps);
};
beforeEach(() => start(CONFIG));
afterEach(async () => {
	await deps.close();
});

const input = (lines: LineInput[], over = {}) => ({
	contact_id: who.contact_id,
	lead_id: who.lead_id,
	product_request_id: "",
	title: "Cedar deck",
	notes: "",
	valid_until: "2030-01-31",
	lines,
	...over,
});
const draft = (lines = [bookLine(), ownerLine()], over = {}) =>
	must(draftEstimate(deps, input(lines, over), OWNER_PAGE));
const seen = (e: {
	estimate_id: string;
	version: number;
	total_minor: number;
}) => ({
	estimate_id: e.estimate_id,
	version: e.version,
	total_minor: e.total_minor,
});

describe("prices", () => {
	test("price book and owner lines; unknown tax is said, not guessed", async () => {
		const made = await draft([
			bookLine({ quantity: "2.5" }),
			ownerLine({ markup_percent: "10" }),
		]);
		// 2.5 x 12.50 = 31.25; 10 x 85 x 1.1 = 935.00
		expect(made).toMatchObject({
			version: 1,
			total_minor: 3125 + 93_500,
			currency: "CAD",
			tax_status: "unknown",
		});
		const view = await getEstimate(deps, made.estimate_id);
		expect(view).toMatchObject({ state: "draft", tax_minor: null });
		expect(view?.lines).toMatchObject([
			{
				description: "Cedar decking",
				quantity: "2.5",
				price_source: "price_book",
			},
			{ description: "Labour", price_source: "owner", markup_bps: 1000 },
		]);
	});

	test("a configured tax is added on the standard lines only", async () => {
		await deps.close();
		await start(TAXED);
		const made = await draft([
			ownerLine({ quantity: "1", amount: "100" }),
			ownerLine({ quantity: "1", amount: "50", tax_class: "exempt" }),
		]);
		expect(made).toMatchObject({ total_minor: 16_300, tax_status: "added" });
	});

	test("the model never sets a price", async () => {
		const task = await taskSaying(
			deps,
			"Write Pat an estimate: labour is 85 an hour for ten hours, mark up the decking 15 percent.",
		);
		const origin = { kind: "agent" as const, task_id: task };
		const attempt = (line: LineInput) =>
			draftEstimate(deps, input([line]), origin);
		for (const line of [
			ownerLine({ owner_words: "" }),
			ownerLine({ owner_words: "labour is 90 an hour", amount: "90" }),
			ownerLine({ owner_words: "labour is 85 an hour", amount: "90" }),
			ownerLine({ amount: "", owner_words: "labour is 85 an hour" }),
			bookLine({ amount: "1.00" }),
			bookLine({ item_code: "NOPE" }),
			bookLine({
				markup_percent: "20",
				owner_words: "mark up the decking 15 percent",
			}),
			bookLine({ markup_percent: "15" }),
		])
			expect(await attempt(line), JSON.stringify(line)).toMatchObject({
				ok: false,
				error: { message: expect.stringMatching(/^Line 1: /) },
			});
		expect(await deps.db.select().from(estimates)).toEqual([]);
		expect(
			await attempt(ownerLine({ owner_words: "labour is 85 an hour" })),
		).toMatchObject({ ok: true });
		expect(
			await attempt(
				bookLine({
					markup_percent: "15",
					owner_words: "mark up the decking 15 percent",
				}),
			),
		).toMatchObject({ ok: true });
		const [line] = await deps.db
			.select()
			.from(officeLines)
			.where(eq(officeLines.priceSource, "owner"));
		expect(line?.ownerWords).toBe("labour is 85 an hour");
	});

	/* Review M4. */
	test("the model never sets a tax class", async () => {
		const task = await taskSaying(
			deps,
			"Labour is 85 an hour for ten hours. Delivery is 40, no tax on delivery.",
		);
		const attempt = (line: LineInput) =>
			draftEstimate(deps, input([line]), { kind: "agent", task_id: task });
		const labour = { owner_words: "Labour is 85 an hour" };
		expect(
			await attempt(ownerLine({ ...labour, tax_class: "exempt" })),
		).toMatchObject({ ok: false, error: { code: "not_allowed" } });
		const delivery = {
			quantity: "1",
			amount: "40",
			owner_words: "Delivery is 40, no tax on delivery",
		};
		expect(
			await attempt(ownerLine({ ...delivery, tax_class: "standard" })),
		).toMatchObject({ ok: false, error: { code: "not_allowed" } });
		expect(
			await attempt(ownerLine({ ...delivery, tax_class: "exempt" })),
		).toMatchObject({ ok: true });
		expect(await attempt(ownerLine(labour))).toMatchObject({ ok: true });
	});

	test("an item out of use, a bad quantity, no lines, no such contact: refused", async () => {
		await must(setPriceBookItemActive(deps, { code: "DECK", active: false }));
		for (const bad of [
			input([bookLine()]),
			input([ownerLine({ quantity: "0" })]),
			input([]),
			input([ownerLine()], { contact_id: who.lead_id, lead_id: "" }),
			input([ownerLine()], { title: "" }),
			input([ownerLine()], { valid_until: "2029-12-31" }),
			input([ownerLine()], { lead_id: who.contact_id }),
		])
			expect((await draftEstimate(deps, bad, OWNER_PAGE)).ok).toBe(false);
	});
});

describe("the owner's acts", () => {
	test("approved, sent, accepted: an outbox row, quote_sent, the lead won, one job", async () => {
		const made = await draft();
		expect(
			await sendEstimate(deps, { ...seen(made), channel: "sms" }),
		).toMatchObject({ ok: false, error: { code: "invalid_transition" } });
		await must(stepEstimate(deps, { ...seen(made), to: "approved" }));
		const sent = await must(
			sendEstimate(deps, { ...seen(made), channel: "email" }),
		);
		const [message] = await deps.db.select().from(outboundMessages);
		expect(message).toMatchObject({
			id: sent.message_id,
			status: "pending_approval",
			channel: "email",
			toAddress: "pat@example.test",
			template: "estimate",
			sentAt: null,
		});
		expect(message?.body).toContain("tax not included");
		expect(message?.body).toContain("Cedar decking: 2.5 sqft, $31.25");
		expect(message?.body).toContain("January 31, 2030");
		expect(message?.body).not.toContain("4.10");
		expect(await deps.db.select().from(quoteSentEvents)).toEqual([]);
		await releaseAll(deps);
		expect(await deps.db.select().from(quoteSentEvents)).toMatchObject([
			{ leadId: who.lead_id, amountMinor: made.total_minor, currency: "CAD" },
		]);
		expect(
			await openJobFromEstimate(deps, { estimate_id: made.estimate_id }),
		).toMatchObject({ ok: false });
		await must(stepEstimate(deps, { ...seen(made), to: "accepted" }));
		const [lead] = await deps.db.select().from(leads);
		expect(lead?.status).toBe("won");
		const first = await must(
			openJobFromEstimate(deps, { estimate_id: made.estimate_id }),
		);
		const again = await must(
			openJobFromEstimate(deps, { estimate_id: made.estimate_id }),
		);
		expect(again).toEqual(first);
		expect(await deps.db.select().from(jobs)).toHaveLength(1);
		expect(
			(await listEstimates(deps, ["accepted"])).map((e) => e.job_id),
		).toEqual([first.job_id]);
	});

	test("declined is recorded for the follow-ups; paper makes no message", async () => {
		const made = await draft();
		await must(stepEstimate(deps, { ...seen(made), to: "approved" }));
		await must(sendEstimate(deps, { ...seen(made), channel: "paper" }));
		expect(await deps.db.select().from(outboundMessages)).toEqual([]);
		await must(stepEstimate(deps, { ...seen(made), to: "declined" }));
		expect(await deps.db.select().from(followUpOwnerEvents)).toMatchObject([
			{ kind: "declined", contactId: who.contact_id },
		]);
	});

	test("a new version is a draft again and keeps the old one; a stale yes is refused", async () => {
		const made = await draft();
		await must(stepEstimate(deps, { ...seen(made), to: "approved" }));
		expect(
			await reviseEstimate(
				deps,
				{
					estimate_id: made.estimate_id,
					title: "x",
					notes: "",
					valid_until: "",
					lines: [bookLine()],
					reopen: false,
				},
				OWNER_PAGE,
			),
		).toMatchObject({ ok: false, error: { code: "invalid_transition" } });
		const next = await must(
			reviseEstimate(
				deps,
				{
					estimate_id: made.estimate_id,
					title: "Cedar deck, larger",
					notes: "",
					valid_until: "",
					lines: [bookLine({ quantity: "100" })],
					reopen: true,
				},
				OWNER_PAGE,
			),
		);
		expect(next).toMatchObject({ version: 2, total_minor: 125_000 });
		expect(
			await sendEstimate(deps, { ...seen(made), channel: "sms" }),
		).toMatchObject({ ok: false, error: { code: "not_allowed" } });
		expect(
			await stepEstimate(deps, {
				...seen(next),
				total_minor: 1,
				to: "approved",
			}),
		).toMatchObject({ ok: false, error: { code: "not_allowed" } });
		expect(await getEstimate(deps, made.estimate_id)).toMatchObject({
			state: "draft",
			version: 2,
		});
		expect(
			(await deps.db.select().from(estimateVersions)).map((v) => [
				v.version,
				v.totalMinor,
			]),
		).toEqual([
			[1, made.total_minor],
			[2, 125_000],
		]);
	});

	test("sending that cannot be recorded or addressed changes nothing at all", async () => {
		const loose = await draft(undefined, { lead_id: "" });
		await must(stepEstimate(deps, { ...seen(loose), to: "approved" }));
		expect(
			await sendEstimate(deps, { ...seen(loose), channel: "sms" }),
		).toMatchObject({ ok: false, error: { code: "not_allowed" } });
		await deps.db.update(contacts).set({ email: null });
		const made = await draft();
		await must(stepEstimate(deps, { ...seen(made), to: "approved" }));
		expect(
			await sendEstimate(deps, { ...seen(made), channel: "email" }),
		).toMatchObject({ ok: false, error: { code: "not_allowed" } });
		expect(await deps.db.select().from(quoteSentEvents)).toEqual([]);
		expect(await deps.db.select().from(outboundMessages)).toEqual([]);
		expect((await deps.db.select().from(leads))[0]?.status).toBe("new");
		expect(await getEstimate(deps, made.estimate_id)).toMatchObject({
			state: "approved",
		});
	});

	test("past its last day it is neither sent nor accepted, and the list says so", async () => {
		const made = await draft();
		await must(stepEstimate(deps, { ...seen(made), to: "approved" }));
		await must(sendEstimate(deps, { ...seen(made), channel: "sms" }));
		await releaseAll(deps);
		deps.clock.advance(40 * 86_400_000);
		expect(
			await stepEstimate(deps, { ...seen(made), to: "accepted" }),
		).toMatchObject({ ok: false, error: { code: "not_allowed" } });
		expect(await listEstimates(deps)).toMatchObject([{ past_date: true }]);
		await must(stepEstimate(deps, { ...seen(made), to: "expired" }));
		expect(await listEstimates(deps)).toMatchObject([
			{ state: "expired", past_date: false },
		]);
	});
});
