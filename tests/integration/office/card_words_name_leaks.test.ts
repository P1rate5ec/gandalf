import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	outboundMessages,
	ownerAgentApprovals,
} from "../../../src/db/schema.js";
import { speakRequest } from "../../../src/domain/owner_agent/spoken.js";
import { followUpsView } from "../../../src/services/follow_ups/console.js";
import { setExtraSwitch } from "../../../src/services/follow_ups/owner_switches.js";
import { draftInvoiceFromLines } from "../../../src/services/office/invoice_drafts.js";
import { issueInvoice } from "../../../src/services/office/invoices.js";
import { OWNER_PAGE } from "../../../src/services/office/owner_words.js";
import {
	approved,
	contactWith,
	must,
	queue,
	type World,
} from "../follow_ups/support.js";
import { type Bench, toolBench } from "../owner/tool_bench.js";
import { approvalsWorld } from "./approvals_world.js";
import { customer, ownerLine } from "./support.js";
import { plainDraft } from "./waiting_documents.js";

/*
 * m-1, a card number in a message's words or a person's name (invariant 6: it never reaches the
 * model): not in an approval the owner agent's tools make, not in their results, which the model
 * reads. Every name, number and address is made up; the card is a published test number.
 */

const CARD = "4111 1111 1111 1111";
const WORDS = "Deck 2024: 12 boards, we come at 9.";
const NAME = "Ada Owner";
/** A reminder's wording, as the owner may approve it. */
const wording = (extra: string) =>
	`{{business_name}}: on invoice {{invoice_number}}, {{amount_due}} is open; its due day is {{due_date}}. ${extra} Reply STOP to opt out.`;

let w: World;
beforeEach(async () => {
	w = await approvalsWorld();
});
afterEach(async () => {
	await w.close();
});

const IDS =
	/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\b[0-9a-f]{64}\b/g;

/** The 4-digit runs of a number that stand in a text; ids and hashes are left out. */
function runsIn(text: string, number: string): string[] {
	const digits = number.replace(/\D/g, "");
	const bare = text.replace(IDS, " ");
	const found = new Set<string>();
	for (let i = 0; i <= digits.length - 4; i++) {
		const run = digits.slice(i, i + 4);
		if (bare.includes(run)) found.add(run);
	}
	return [...found];
}

/** A message in the outbox. The words are set on the row, as a stored row could hold them. */
async function message(fullName = NAME, body = WORDS): Promise<string> {
	const who = await customer(w.deps, {
		fullName,
		phoneE164: "+14165550100",
		phoneOwnership: "caller_id",
	});
	const id = await plainDraft(w.deps, who.contact_id, WORDS, "sms");
	await w.deps.db
		.update(outboundMessages)
		.set({ body })
		.where(eq(outboundMessages.id, id));
	return id;
}

/** An invoice reminder that waits for a yes. */
async function reminder(
	over: { fullName?: string; extra?: string; phone?: string } = {},
): Promise<string> {
	const person = await contactWith(w, "service", {
		fullName: over.fullName ?? "Robin Payer",
		phoneE164: over.phone ?? "+14165550100",
	});
	const made = await must(
		draftInvoiceFromLines(
			w.deps,
			{
				contact_id: person.id,
				job_id: "",
				kind: "other",
				title: "Deck",
				lines: [ownerLine()],
			},
			OWNER_PAGE,
		),
	);
	await must(
		issueInvoice(w.deps, {
			invoice_id: made.invoice_id,
			total_minor: made.total_minor,
			due_on: w.now().toISOString().slice(0, 10),
			channel: "paper",
		}),
	);
	await approved(w, "invoice_due", wording(over.extra ?? "Any question?"));
	await must(
		setExtraSwitch(w.deps, { item_id: "invoice_reminders", enabled: true }),
	);
	await w.run();
	const row = (await queue(w)).find((r) => r.contactId === person.id);
	if (row?.state !== "pending_approval") throw new Error("no reminder waits");
	return row.id;
}

/** The waiting follow-up as the service holds it, its words unmasked. */
async function held(queue_id: string) {
	const view = await followUpsView(w.deps, { now: w.deps.clock.now() });
	const row = view.waiting.find((one) => one.id === queue_id);
	if (!row?.body || !row.payload_sha256) throw new Error("not listed");
	return { to: row.to, body: row.body, payload_sha256: row.payload_sha256 };
}

/** The words as list_waiting_messages hands them to the model. */
async function listedBody(bench: Bench, queue_id: string): Promise<string> {
	const result = await bench.bare("list_waiting_messages");
	const text = result.untrusted?.find((one) => one.id === queue_id)?.text;
	if (text === undefined) throw new Error("not listed to the model");
	return text.replace(/^message: /, "");
}

/** What one gated call leaves: its result, what was asked, what is stored and read out. */
async function leftBy(bench: Bench, tool: string, args: unknown) {
	const result = await bench.run(tool, args);
	const rows = await w.deps.db.select().from(ownerAgentApprovals);
	return {
		status: result.status,
		result: JSON.stringify(result),
		asked: `${JSON.stringify(bench.asked())} ${bench.said()}`,
		stored: rows.map((r) => `${r.summary} ${r.payloadText}`).join("\n"),
		spoken: rows
			.map((r) =>
				speakRequest("The assistant", {
					action: r.action,
					summary: r.summary,
					payload_text: r.payloadText,
				}),
			)
			.join("\n"),
	};
}
const runsOfEach = (
	left: Awaited<ReturnType<typeof leftBy>>,
	number = CARD,
) => ({
	result: runsIn(left.result, number),
	asked: runsIn(left.asked, number),
	stored: runsIn(left.stored, number),
	spoken: runsIn(left.spoken, number),
});
const NONE = { result: [], asked: [], stored: [], spoken: [] };

const OUTBOX = ["outgoing_release", "outgoing_drop"] as const;
const IN_WORDS: [string, string][] = [
	["spaced", `Your card ${CARD} is on file.`],
	["run together", "Your card 4111111111111111 is on file."],
];

describe.each(OUTBOX)("%s: no card number in its approval", (tool) => {
	test.each(IN_WORDS)("from the words, %s", async (_label, body) => {
		const message_id = await message(NAME, body);
		const bench = await toolBench(w.deps);
		expect(runsOfEach(await leftBy(bench, tool, { message_id }))).toEqual(NONE);
	});

	test("from the person's name", async () => {
		const message_id = await message(`Ada ${CARD}`);
		const bench = await toolBench(w.deps);
		expect(runsOfEach(await leftBy(bench, tool, { message_id }))).toEqual(NONE);
	});
});

describe("release_message: no card number in its approval", () => {
	/* A guard: the listed words are masked, and the release goes through with them. */
	test("from the words, as the model was handed them", async () => {
		const queue_id = await reminder({ extra: `Card ${CARD}.` });
		const bench = await toolBench(w.deps);
		const { to, payload_sha256 } = await held(queue_id);
		const left = await leftBy(bench, "release_message", {
			queue_id,
			payload_sha256,
			to,
			body: await listedBody(bench, queue_id),
		});
		expect(runsOfEach(left)).toEqual(NONE);
	});

	/*
	 * A guard: a model that has the number from elsewhere. Today the call's arguments have card
	 * numbers removed before the tool compares them, so the release is refused as changed.
	 */
	test("from the words, when the call gives them unmasked", async () => {
		const queue_id = await reminder({ extra: `Card ${CARD}.` });
		const bench = await toolBench(w.deps);
		const { to, body, payload_sha256 } = await held(queue_id);
		expect(body).toContain(CARD);
		const left = await leftBy(bench, "release_message", {
			queue_id,
			payload_sha256,
			to,
			body,
		});
		expect(runsOfEach(left)).toEqual(NONE);
	});
});

describe("drop_message: no card number in its approval", () => {
	test("from the person's name", async () => {
		const queue_id = await reminder({ fullName: `Robin ${CARD}` });
		const bench = await toolBench(w.deps);
		expect(
			runsOfEach(await leftBy(bench, "drop_message", { queue_id })),
		).toEqual(NONE);
	});

	/* Beyond words and name: its record also holds the follow-up's address whole. */
	test("from a card-shaped address", async () => {
		const phone = "+4915735797008";
		const queue_id = await reminder({ phone });
		const bench = await toolBench(w.deps);
		expect(
			runsOfEach(await leftBy(bench, "drop_message", { queue_id }), phone),
		).toEqual(NONE);
	});
});

describe("guards: what the list tools hand the model holds no card number", () => {
	test("outgoing_list, from words and name", async () => {
		await message(`Ada ${CARD}`, `Your card ${CARD} is on file.`);
		const bench = await toolBench(w.deps);
		const result = await bench.bare("outgoing_list");
		expect(result.status).toBe("ok");
		expect(runsIn(JSON.stringify(result), CARD)).toEqual([]);
	});

	test("list_waiting_messages, from words and name", async () => {
		await reminder({ fullName: `Robin ${CARD}`, extra: `Card ${CARD}.` });
		const bench = await toolBench(w.deps);
		const result = await bench.bare("list_waiting_messages");
		expect(result.status).toBe("ok");
		expect(runsIn(JSON.stringify(result), CARD)).toEqual([]);
	});
});

describe("guards: such an item can still be dropped", () => {
	test("outgoing_drop", async () => {
		const message_id = await message(`Ada ${CARD}`, `Card ${CARD}.`);
		const bench = await toolBench(w.deps);
		expect((await bench.run("outgoing_drop", { message_id })).status).toBe(
			"ok",
		);
	});

	test("drop_message", async () => {
		const queue_id = await reminder({ fullName: `Robin ${CARD}` });
		const bench = await toolBench(w.deps);
		// m-2 (D-133 / m-2 review): drop_message carries the shown hash
		const { payload_sha256 } = await held(queue_id);
		expect(
			(await bench.run("drop_message", { queue_id, payload_sha256 })).status,
		).toBe("ok");
	});
});

describe("guards: ordinary words and names are in the approval as today", () => {
	test.each(OUTBOX)("%s", async (tool) => {
		const message_id = await message();
		const bench = await toolBench(w.deps);
		const left = await leftBy(bench, tool, { message_id });
		expect(left.status).toBe("ok");
		expect(left.stored).toContain(WORDS);
		expect(left.stored).toContain(NAME);
	});

	test("release_message", async () => {
		const queue_id = await reminder();
		const bench = await toolBench(w.deps);
		const { to, payload_sha256 } = await held(queue_id);
		const left = await leftBy(bench, "release_message", {
			queue_id,
			payload_sha256,
			to,
			body: await listedBody(bench, queue_id),
		});
		expect(left.status).toBe("ok");
		expect(left.stored).toContain("Any question? Reply STOP to opt out.");
	});

	test("drop_message", async () => {
		const queue_id = await reminder();
		const bench = await toolBench(w.deps);
		// m-2 (D-133 / m-2 review): drop_message carries the shown hash
		const { payload_sha256 } = await held(queue_id);
		const left = await leftBy(bench, "drop_message", {
			queue_id,
			payload_sha256,
		});
		expect(left.status).toBe("ok");
		expect(left.stored).toContain("Robin Payer");
	});
});
