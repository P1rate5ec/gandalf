import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { speakRequest } from "../../../src/domain/owner_agent/spoken.js";
import { campaignSha } from "../../../src/services/follow_ups/campaign_shown.js";
import { listWaitingFollowUps } from "../../../src/services/follow_ups/waiting.js";
import { listPriceBook } from "../../../src/services/office/price_book.js";
import { createOwnerRegistry } from "../../../src/tools/owner/index.js";
import { renderResult } from "../../../src/tools/owner/registry.js";
import type { OwnerToolResult } from "../../../src/tools/owner/types.js";
import type { World } from "../follow_ups/support.js";
import {
	approvalsWorld,
	waitingCampaign,
	waitingReminder,
} from "../office/approvals_world.js";
import { type Bench, toolBench } from "./tool_bench.js";

/*
 * M2-Q3, the lead's design: the scrub stays on for all free text. Only a schema-declared SHA-256
 * field whose raw value is exactly 64 lower-case hex characters skips it, and only to be compared
 * with the server's hash. A hash that does not match is never stored, logged, or echoed raw.
 * Every name and number is made up; the card is a published test number.
 */

const CARD = "4111111111111111";
const pad = (head: string, length: number) => head.padEnd(length, "c");
/** Well formed, holds a card window, and matches nothing. */
const SHA_CARD = pad(`ab${CARD}`, 64);
/** The owner's price file whose own, real SHA-256 holds a card window (found by trying codes). */
const HEAD = "code,description,unit,cost,price,currency,tax_class\n";
const CARDLIKE_CSV = `${HEAD}A152,One,each,,2,CAD,standard\n`;
const CARDLIKE_SHA = createHash("sha256").update(CARDLIKE_CSV).digest("hex");
const SAID = "One is $2 each";

let w: World;
/** The owner's price file as it stands. */
let file = CARDLIKE_CSV;
let bench: Bench;
let logged: string[] = [];
beforeEach(async () => {
	w = await approvalsWorld();
	file = CARDLIKE_CSV;
	bench = await toolBench(
		w.deps,
		{ workspace: { read: async () => file } as never },
		SAID,
	);
	logged = [];
	const keep = (...parts: unknown[]) => {
		logged.push(parts.map(String).join(" "));
	};
	for (const level of ["log", "info", "warn", "error", "debug"] as const)
		vi.spyOn(console, level).mockImplementation(keep);
	for (const stream of [process.stdout, process.stderr]) {
		const write = stream.write.bind(stream);
		vi.spyOn(stream, "write").mockImplementation(((
			chunk: unknown,
			...rest: unknown[]
		) => {
			logged.push(String(chunk));
			return (write as (...args: unknown[]) => boolean)(chunk, ...rest);
		}) as never);
	}
});
afterEach(async () => {
	vi.restoreAllMocks();
	await w.close();
});

/** Every row of every table, as text. */
async function everythingStored(): Promise<string> {
	const tables = await w.deps.db.execute(
		sql`select tablename from pg_tables where schemaname = 'public' order by tablename`,
	);
	let all = "";
	for (const { tablename } of tables.rows as { tablename: string }[]) {
		const rows = await w.deps.db.execute(
			sql.raw(`select t::text as r from "${tablename}" t`),
		);
		all += (rows.rows as { r: string }[]).map((row) => row.r).join("\n");
	}
	return all;
}

const IDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
/** The card's 4-digit runs that can be read in a text; ids are left out. */
const runs = (text: string): string[] =>
	["4111", "1111"].filter((run) =>
		text.replace(IDS, " ").toLowerCase().includes(run),
	);

/**
 * Where the card could be after one call. The database and the logs hold many numbers of their
 * own, so there it is eight digits of the card that are looked for.
 */
async function left(result: OwnerToolResult) {
	const stored = await everythingStored();
	const approvals = await w.deps.db.execute(
		sql`select action, summary, payload_text from owner_agent_approvals`,
	);
	const spoken = (
		approvals.rows as {
			action: string;
			summary: string;
			payload_text: string;
		}[]
	)
		.map((row) => speakRequest("The assistant", row))
		.join("\n");
	const eight = (text: string) =>
		["41111111", "11111111"].filter((run) => text.includes(run));
	return {
		result: runs(JSON.stringify(result)),
		rendered: runs(renderResult(result)),
		asked: runs(`${JSON.stringify(bench.asked())} ${bench.said()}`),
		spoken: runs(spoken),
		stored: eight(stored),
		logged: eight(logged.join("\n")),
	};
}
const NOTHING = {
	result: [],
	rendered: [],
	asked: [],
	spoken: [],
	stored: [],
	logged: [],
};

interface Target {
	/** A call that is good in everything but the hash, which is `hash`. */
	readonly args: (hash: string) => Promise<Record<string, unknown>>;
	/** Nothing happened to what the call is about. */
	readonly untouched: () => Promise<void>;
}

async function reminderArgs(extra: Record<string, unknown>) {
	const { queue_id } = await waitingReminder(w);
	return { queue_id, ...extra };
}
const reminderWaits = async () =>
	expect(await listWaitingFollowUps(w.deps)).toHaveLength(1);

async function campaign() {
	const campaign_id = await waitingCampaign(w);
	expect(await campaignSha(w.deps.db, campaign_id)).not.toBe(SHA_CARD);
	return campaign_id;
}
const runIs = (status: string) => async () => {
	const rows = await w.deps.db.execute(sql`select status from campaign_runs`);
	expect(rows.rows).toEqual([{ status }]);
};
const noPrices = async () => expect(await listPriceBook(w.deps)).toEqual([]);

const TARGETS: Readonly<Record<string, Target>> = {
	drop_message: {
		args: (payload_sha256) => reminderArgs({ payload_sha256 }),
		untouched: reminderWaits,
	},
	release_message: {
		args: (payload_sha256) =>
			reminderArgs({
				payload_sha256,
				to: "[number ending 00]",
				body: "Hello.",
			}),
		untouched: reminderWaits,
	},
	cancel_campaign: {
		args: async (content_sha256) => ({
			campaign_id: await campaign(),
			content_sha256,
		}),
		untouched: runIs("prepared"),
	},
	start_campaign: {
		args: async (content_sha256) => ({
			campaign_id: await campaign(),
			trigger_id: "announcement_run",
			audience_count: 2,
			content_sha256,
		}),
		untouched: runIs("prepared"),
	},
	price_book_import_file: {
		args: async (sha256) => ({
			path: "p.csv",
			sha256,
			added: 1,
			changed: 0,
		}),
		untouched: noPrices,
	},
};
const NAMES = Object.keys(TARGETS);
const target = (name: string): Target => {
	const found = TARGETS[name];
	if (found === undefined) throw new Error(name);
	return found;
};

describe("(1) a well-formed hash with a card window that matches nothing", () => {
	test.each(NAMES)(
		"%s: refused, nothing moves, and it is nowhere afterwards",
		async (name) => {
			expect(SHA_CARD).toMatch(/^[0-9a-f]{64}$/);
			const args = await target(name).args(SHA_CARD);
			const result = await bench.run(name, args);
			expect(result.status).not.toBe("ok");
			await target(name).untouched();
			expect(await left(result)).toEqual(NOTHING);
		},
	);
});

/*
 * admit_skill's content_sha256 is a declared hash too. Its summary quotes the first eight
 * characters, so what prepare makes, before anything has confirmed the value, is checked.
 */
describe("(1) admit_skill, the fifth tool with a hash argument", () => {
	test("what prepare makes of an unconfirmed hash holds none of it", () => {
		const registry = createOwnerRegistry();
		const prepared = registry.prepare(registry.names(), "admit_skill", {
			content_sha256: SHA_CARD,
		});
		const made = prepared.ok
			? `${prepared.call.summary} ${prepared.call.payload_text}`
			: JSON.stringify(prepared.result);
		expect(runs(made)).toEqual([]);
	});

	test("refused when asked, and it is nowhere afterwards", async () => {
		const result = await bench.run("admit_skill", {
			content_sha256: SHA_CARD,
		});
		expect(result.status).not.toBe("ok");
		expect(await left(result)).toEqual(NOTHING);
	});
});

describe("(2) a value that is not exactly a SHA-256 is scrubbed and refused", () => {
	const BAD = [
		["65 characters", pad(`ab${CARD}`, 65)],
		["upper case", SHA_CARD.toUpperCase()],
		["64 characters, not hex", pad(`zz${CARD}`, 64)],
	] as const;
	test.each(
		NAMES.flatMap((name) =>
			BAD.map(([label, value]) => [name, label, value] as const),
		),
	)("%s: %s", async (name, _label, value) => {
		const result = await bench.run(name, await target(name).args(value));
		expect(result).toMatchObject({
			status: "refused",
			code: "invalid_arguments",
		});
		await target(name).untouched();
		expect(await left(result)).toEqual(NOTHING);
	});
});

describe("(3) free text is still scrubbed", () => {
	const wording = (extra: string) => ({
		trigger_id: "invoice_due",
		channel: "sms",
		body: `{{business_name}}: ${extra} Reply STOP to opt out.`,
	});
	test.each([
		["a card number", `card ${CARD}.`],
		["a card inside a hash-shaped word", `ref ${SHA_CARD}.`],
	])("draft_wording with %s", async (_label, extra) => {
		const result = await bench.run("draft_wording", wording(extra));
		expect(await left(result)).toEqual(NOTHING);
	});

	test("add_announcement with a card in its subject", async () => {
		const result = await bench.run("add_announcement", {
			subject: `card ${CARD}`,
		});
		expect(await left(result)).toEqual(NOTHING);
	});

	/* A field beside the hash, in the same call, is free text all the same. */
	test("release_message with a hash-shaped card word as its words", async () => {
		const args = await reminderArgs({
			payload_sha256: "d".repeat(64),
			to: "[number ending 00]",
			body: SHA_CARD,
		});
		const result = await bench.run("release_message", args);
		expect(result.status).not.toBe("ok");
		expect(await left(result)).toEqual(NOTHING);
	});
});

/*
 * (4) price_book_import_file compares its sha256 with the workspace file's own hash
 * (office_tools.ts, record and execute), so it is a server-compared hash like the others.
 */
describe("(4) a real file hash with a card window in it", () => {
	const IMPORT = { path: "p.csv", added: 1, changed: 0 };

	test("the fixture: the file's own hash holds a run of digits", () => {
		expect(CARDLIKE_SHA).toMatch(/\d{13,}/);
	});

	test("the model reads the hash whole in what price_book_check_file answers", async () => {
		const checked = await bench.run("price_book_check_file", {
			path: "p.csv",
		});
		expect(checked).toMatchObject({ status: "ok" });
		expect(renderResult(checked)).toContain(CARDLIKE_SHA);
	});

	test("and the file is imported with it", async () => {
		const result = await bench.run("price_book_import_file", {
			...IMPORT,
			sha256: CARDLIKE_SHA,
		});
		expect(result).toMatchObject({ status: "ok" });
		expect(await listPriceBook(w.deps)).toHaveLength(1);
	});

	test("a file that changed since is refused as changed", async () => {
		file = `${HEAD}A152,One,each,,3,CAD,standard\n`;
		const result = await bench.run("price_book_import_file", {
			...IMPORT,
			sha256: CARDLIKE_SHA,
		});
		expect(result).toMatchObject({ status: "refused", code: "file_changed" });
		await noPrices();
	});
});

/*
 * The other direction. A tool's result is scrubbed too before the model reads it (renderResult),
 * so a hash the server gives out must come through whole, or it can never be given back.
 */
describe("a server's hash reaches the model whole", () => {
	test.each(["content_sha256", "payload_sha256", "sha256"])(
		"%s in a result's data",
		(field) => {
			const text = renderResult({ status: "ok", data: { [field]: SHA_CARD } });
			expect(text).toContain(SHA_CARD);
		},
	);

	test("guard: free text in a result's data is still scrubbed", () => {
		const text = renderResult({
			status: "ok",
			data: { message: `card ${CARD}`, note: SHA_CARD },
		});
		expect(runs(text)).toEqual([]);
	});
});
