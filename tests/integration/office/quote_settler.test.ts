// Lane settler (D-183): the background settler for estimate answers (FL-272) and the owner's
// one-tap "Mark lead won" after an acceptance (FL-273).
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	auditEvents,
	estimateAnswerOutcomes,
	estimateAnswers,
	leads,
} from "../../../src/db/schema.js";
import { OwnerDay } from "../../../src/owner/day.js";
import { getEstimate } from "../../../src/services/office/estimate_views.js";
import {
	sendEstimate,
	stepEstimate,
} from "../../../src/services/office/estimates.js";
import {
	leadWonSuggestion,
	markLeadWon,
} from "../../../src/services/office/lead_won.js";
import { settleAnswersTick } from "../../../src/services/office/quote_answers.js";
import { createQuote } from "../../../src/services/office/quote_builder.js";
import { ownerMinuteTick } from "../../../src/services/owner/minute_tick.js";
import { customerEstimate } from "../../../src/services/quotes/customer_view.js";
import { must } from "../follow_ups/support.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { CONFIG, customer, stockPriceBook } from "./support.js";

let deps: TestDeps;
let who: { contact_id: string; lead_id: string };
beforeEach(async () => {
	deps = await createTestDeps(CONFIG);
	who = await customer(deps);
	await stockPriceBook(deps);
});
afterEach(async () => {
	await deps.close();
});

/** Made, approved and handed over: out with the customer. */
async function sentQuote() {
	const made = await must(
		createQuote(deps, {
			contact_id: who.contact_id,
			lead_id: who.lead_id,
			job_id: null,
			product_request_id: null,
			title: "Cedar deck",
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
	await must(stepEstimate(deps, { ...seen, to: "approved" }));
	await must(sendEstimate(deps, { ...seen, channel: "in_person" }));
	return made;
}

/** The customer's acceptance as the site records it: a row only, the estimate untouched. */
async function accepted(estimate_id: string) {
	const view = await customerEstimate(
		deps.db,
		deps.config.business.name,
		estimate_id,
		1,
	);
	await deps.db.insert(estimateAnswers).values({
		estimateId: estimate_id,
		version: 1,
		versionHash: view?.version_hash ?? "",
		kind: "accepted",
		signerName: "Pat Example",
		addressHash: "a".repeat(64),
		answeredAt: deps.clock.now(),
	});
}

const stateOf = async (id: string) => (await getEstimate(deps, id))?.state;
const leadStatus = async () =>
	(await deps.db.select().from(leads).where(eq(leads.id, who.lead_id)))[0]
		?.status;
const actions = async () =>
	(await deps.db.select().from(auditEvents)).map((a) => a.action);

describe("FL-272: answers settle in the background, with nobody reading estimates", () => {
	test("the owner server's day tick applies an acceptance", async () => {
		const made = await sentQuote();
		await accepted(made.estimate_id);
		expect(await stateOf(made.estimate_id)).toBe("sent");
		await new OwnerDay({ deps, pages_open: () => 0 }).tick();
		expect(await stateOf(made.estimate_id)).toBe("accepted");
	});

	test("the phone API's minute tick applies it, once, however often it runs", async () => {
		const made = await sentQuote();
		await accepted(made.estimate_id);
		await ownerMinuteTick(deps);
		await ownerMinuteTick(deps);
		await Promise.all([ownerMinuteTick(deps), ownerMinuteTick(deps)]);
		expect(await stateOf(made.estimate_id)).toBe("accepted");
		expect(await deps.db.select().from(estimateAnswerOutcomes)).toHaveLength(1);
		expect(
			(await actions()).filter((a) => a === "estimate_accepted"),
		).toHaveLength(1);
	});

	test("a tick reports what it settled, and a failing database never throws out of it", async () => {
		const made = await sentQuote();
		await accepted(made.estimate_id);
		expect(await settleAnswersTick(deps)).toEqual({
			applied: 1,
			stale: 0,
			questions: 0,
		});
		expect(await settleAnswersTick(deps)).toEqual({
			applied: 0,
			stale: 0,
			questions: 0,
		});
		const broken = {
			...deps,
			db: new Proxy(deps.db, {
				get() {
					throw new Error("down");
				},
			}),
		};
		expect(await settleAnswersTick(broken)).toBeNull();
		await expect(ownerMinuteTick(broken)).resolves.toBeUndefined();
	});
});

describe("FL-273: the owner is offered to mark the lead won, and nothing does it for him", () => {
	const quoted = () =>
		deps.db
			.update(leads)
			.set({ status: "quoted" })
			.where(eq(leads.id, who.lead_id));

	test("no offer while the estimate is out; one after the acceptance settles; the lead stays quoted", async () => {
		const made = await sentQuote();
		await quoted();
		expect(await leadWonSuggestion(deps, made.estimate_id)).toBeNull();
		await accepted(made.estimate_id);
		await settleAnswersTick(deps);
		expect(await leadStatus()).toBe("quoted");
		expect(await leadWonSuggestion(deps, made.estimate_id)).toEqual({
			estimate_id: made.estimate_id,
			lead_id: who.lead_id,
			lead_status: "quoted",
		});
	});

	test("one tap wins the lead as the owner; the offer is gone; a second tap changes nothing", async () => {
		const made = await sentQuote();
		await quoted();
		await accepted(made.estimate_id);
		await settleAnswersTick(deps);
		expect(await must(markLeadWon(deps, made.estimate_id))).toEqual({
			lead_id: who.lead_id,
			status: "won",
		});
		expect(await leadStatus()).toBe("won");
		expect(await leadWonSuggestion(deps, made.estimate_id)).toBeNull();
		const wins = async () =>
			(await deps.db.select().from(auditEvents)).filter(
				(a) =>
					a.action === "lead_status_changed" &&
					a.actorType === "owner" &&
					(a.data as { to?: string } | null)?.to === "won",
			);
		expect(await wins()).toHaveLength(1);
		expect(await must(markLeadWon(deps, made.estimate_id))).toEqual({
			lead_id: who.lead_id,
			status: "won",
		});
		expect(await wins()).toHaveLength(1);
	});

	test("refused for an estimate that is not accepted or does not exist", async () => {
		const out = await sentQuote();
		await quoted();
		const refused = await markLeadWon(deps, out.estimate_id);
		expect(refused).toMatchObject({
			ok: false,
			error: { code: "not_allowed" },
		});
		expect(await leadStatus()).toBe("quoted");

		expect(
			await markLeadWon(deps, "00000000-0000-4000-8000-00000000dead"),
		).toMatchObject({ ok: false, error: { code: "not_found" } });
		expect(await markLeadWon(deps, "nonsense")).toMatchObject({
			ok: false,
			error: { code: "not_found" },
		});
	});

	test("a lead already lost gets no offer", async () => {
		const made = await sentQuote();
		await quoted();
		await accepted(made.estimate_id);
		await settleAnswersTick(deps);
		await deps.db
			.update(leads)
			.set({ status: "lost" })
			.where(eq(leads.id, who.lead_id));
		expect(await leadWonSuggestion(deps, made.estimate_id)).toBeNull();
		expect(await markLeadWon(deps, made.estimate_id)).toMatchObject({
			ok: false,
			error: { code: "not_allowed" },
		});
	});
});
