import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { deliverySender } from "../../../src/cli/carrier_settings.js";
import { type DeliverContext, runDeliver } from "../../../src/cli/deliver.js";
import { loadEnv } from "../../../src/config/env.js";
import {
	outboundMessages,
	ownerAgentApprovals,
} from "../../../src/db/schema.js";
import { speakRequest } from "../../../src/domain/owner_agent/spoken.js";
import type { World } from "../follow_ups/support.js";
import { toolBench } from "../owner/tool_bench.js";
import { approvalsWorld } from "./approvals_world.js";
import { customer } from "./support.js";
import { plainDraft } from "./waiting_documents.js";

/*
 * m-1, two more places a card number could leave by (invariant 6: it never reaches the model):
 * what the owner agent's outbox tools put in an approval, and what `pnpm deliver --waiting`
 * prints. Every name, number and address is made up.
 */

const WORDS = "About the deck boards.";
const CARD_IN_WORDS = "4111 1111 1111 1111";
const CARDS: [string, string][] = [
	["16 digits", "+4111111111111111"],
	["spaced", "+4111 1111 1111 1111"],
	["13 digits", "+4222222222222"],
	["19 digits", "+4111111111111111110"],
];
const ORDINARY = [
	["sms", "+14165550100"],
	["email", "ada@example.test"],
	["email", "bob2024@example.test"],
] as const;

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

async function draftTo(
	address: string,
	channel: "sms" | "email" = "sms",
): Promise<string> {
	const who = await customer(w.deps, {
		fullName: "Ada Owner",
		phoneE164: channel === "sms" ? address : null,
		phoneOwnership: channel === "sms" ? "caller_id" : null,
		email: channel === "email" ? address : "ada@example.test",
	});
	return plainDraft(w.deps, who.contact_id, WORDS, channel);
}

/**
 * Everything one gated call leaves: its result (the model reads it), what the owner was asked,
 * the stored approval, and the sentence the voice would read out for it.
 */
async function leftBy(tool: string, message_id: string) {
	const bench = await toolBench(w.deps);
	const result = await bench.run(tool, { message_id });
	const rows = await w.deps.db.select().from(ownerAgentApprovals);
	return {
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
		status: result.status,
	};
}

const runsOfEach = (
	left: Awaited<ReturnType<typeof leftBy>>,
	number: string,
) => ({
	result: runsIn(left.result, number),
	asked: runsIn(left.asked, number),
	stored: runsIn(left.stored, number),
	spoken: runsIn(left.spoken, number),
});
const NONE = { result: [], asked: [], stored: [], spoken: [] };

describe("the owner agent's outbox approvals hold no card-shaped address", () => {
	test.each(CARDS)("outgoing_release, %s", async (_label, address) => {
		const id = await draftTo(address);
		expect(runsOfEach(await leftBy("outgoing_release", id), address)).toEqual(
			NONE,
		);
	});

	/* The same record is read for a drop. */
	test.each(CARDS)("outgoing_drop, %s", async (_label, address) => {
		const id = await draftTo(address);
		expect(runsOfEach(await leftBy("outgoing_drop", id), address)).toEqual(
			NONE,
		);
	});

	test("guard: such a message can still be dropped", async () => {
		const id = await draftTo("+4111111111111111");
		expect((await leftBy("outgoing_drop", id)).status).toBe("ok");
		const [row] = await w.deps.db
			.select()
			.from(outboundMessages)
			.where(eq(outboundMessages.id, id));
		expect(row?.status).toBe("cancelled");
	});

	test("guard: outgoing_list gives the model none of the address", async () => {
		const address = "+4111111111111111";
		await draftTo(address);
		const bench = await toolBench(w.deps);
		const result = await bench.bare("outgoing_list");
		expect(result.status).toBe("ok");
		expect(runsIn(JSON.stringify(result), address)).toEqual([]);
	});

	test.each(ORDINARY)(
		"guard: the approval for %s %s names the whole address",
		async (channel, address) => {
			const id = await draftTo(address, channel);
			const left = await leftBy("outgoing_release", id);
			expect(left.status).toBe("ok");
			expect(left.asked).toContain(address);
			expect(left.stored).toContain(address);
		},
	);
});

async function waitingList(): Promise<string> {
	const env = loadEnv({});
	let out = "";
	const ctx: DeliverContext = {
		deps: w.deps,
		env,
		sender: deliverySender(env),
		stdout: (text) => {
			out += text;
		},
		stderr: (text) => {
			out += text;
		},
		wait: async () => false,
	};
	expect(await runDeliver(["--waiting"], ctx)).toBe(0);
	return out;
}

describe("deliver --waiting prints no card number", () => {
	test.each(CARDS)("as the address, %s", async (_label, address) => {
		const id = await draftTo(address);
		const out = await waitingList();
		/* Still listed: it waits for the owner, who may drop it. */
		expect({
			listed: out.includes(id),
			runs: runsIn(out, address),
		}).toEqual({ listed: true, runs: [] });
	});

	test.each([
		["spaced", `Your card ${CARD_IN_WORDS} is on file.`],
		["run together", "Your card 4111111111111111 is on file."],
		["over two lines", "Your card 4111 1111\n1111 1111 is on file."],
	])("in the words, %s", async (_label, body) => {
		const id = await draftTo("+14165550100");
		/* As a row already stored could hold it, whatever drafting refuses today. */
		await w.deps.db
			.update(outboundMessages)
			.set({ body })
			.where(eq(outboundMessages.id, id));
		const out = await waitingList();
		expect({
			listed: out.includes(id),
			runs: runsIn(out, CARD_IN_WORDS),
		}).toEqual({ listed: true, runs: [] });
	});

	test.each(ORDINARY)(
		"guard: %s %s and its words print as today",
		async (channel, address) => {
			const id = await draftTo(address, channel);
			const out = await waitingList();
			expect(out).toContain(`${id}  ${channel} to ${address}  `);
			expect(out).toContain(`\n    ${WORDS}`);
		},
	);
});
