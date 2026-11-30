// FL-98 (D-109, D10 option A, first unit): an inbound text, WhatsApp message or email is stored
// with any card number replaced by CARD_REDACTION_MARK before it is written. The stored row never
// holds the card's digits in any shape the call screen (redactCardNumbers) already catches:
// spaced, dashed, dotted, run together, split by separator words, said in digit words,
// full-width. Reading for STOP is not changed by the screen, and the engine, which reads the
// stored body again (services/follow_ups/facts.ts), reaches the same hold. No log or audit holds
// the body or the digits. Ordinary numbers (a phone, a date, an address number, an amount) are
// stored as they came; a duplicate stays a duplicate.
//
// Made-up names and numbers only: published test cards, 555 phone numbers.
//
// Guards (green today, kept so the fix does not break them) are named "guard:" in the test name.
import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, test, vi } from "vitest";
import { databasePorts } from "../../../src/cli/carrier_server.js";
import { loadEnv } from "../../../src/config/env.js";
import { inboundMessages, messageOptOuts } from "../../../src/db/schema.js";
import { MAX_INBOUND_TEXT_CHARS } from "../../../src/domain/automations/engine/claim_contract.js";
import {
	CARD_REDACTION_MARK as MARK,
	passesLuhn,
	SECURITY_CODE_REDACTION_MARK,
} from "../../../src/domain/safety/index.js";
import {
	type InboundMessageInput,
	recordInboundMessage,
} from "../../../src/services/follow_ups/inbound_messages.js";
import { clearUncertainStop } from "../../../src/services/follow_ups/owner_consent.js";
import {
	CALLER,
	LINE,
	startCarrier,
	WHATSAPP_LINE,
} from "../http/carrier/fake_carrier.js";
import {
	approved,
	completedJob,
	contactWith,
	createWorld,
	HOUR,
	on,
	outbox,
	ownerTasks,
	type World,
} from "./support.js";

let w: World | undefined;
afterEach(async () => {
	vi.restoreAllMocks();
	await w?.close();
	w = undefined;
});

const VISA = "4111111111111111";
const VISA_B = "4242424242424242";
const AMEX = "378282246310005";
const SENDER = "+14165550188";

let next = 0;
async function text(
	world: World,
	body: string,
	over: Partial<InboundMessageInput> = {},
) {
	next++;
	const input: InboundMessageInput = {
		channel: "sms",
		provider: "simulated",
		provider_message_id: `m-card-${next}`,
		from: SENDER,
		body,
		...over,
	};
	const result = await recordInboundMessage(world.deps, input);
	return { result, id: input.provider_message_id };
}

async function storedRows(world: World, providerMessageId: string) {
	return world.deps.db
		.select({
			body: inboundMessages.body,
			classification: inboundMessages.classification,
		})
		.from(inboundMessages)
		.where(eq(inboundMessages.providerMessageId, providerMessageId));
}

async function storedBody(world: World, providerMessageId: string) {
	const rows = await storedRows(world, providerMessageId);
	expect(rows).toHaveLength(1);
	return rows[0]?.body ?? "";
}

/** Every eight-digit run of the card: a part of the card that long is a leak. */
function runsOf(card: string): string[] {
	const runs = new Set<string>();
	for (let at = 0; at + 8 <= card.length; at++)
		runs.add(card.slice(at, at + 8));
	return [...runs];
}

function strings(value: unknown): string[] {
	if (typeof value === "string") return [value];
	if (Array.isArray(value)) return value.flatMap(strings);
	if (value !== null && typeof value === "object")
		return Object.values(value).flatMap(strings);
	return [];
}

/** "table: value" for each string of any row of any table whose digits hold a run of the card. */
async function cardDigitsAnywhere(world: World, card: string) {
	const runs = runsOf(card);
	const tables = (await world.deps.db.execute(
		sql`SELECT table_name FROM information_schema.tables WHERE table_schema='public'`,
	)) as unknown as { rows: { table_name: string }[] };
	const found: string[] = [];
	for (const { table_name } of tables.rows) {
		const res = (await world.deps.db.execute(
			sql.raw(`SELECT row_to_json(t)::text AS j FROM "${table_name}" t`),
		)) as unknown as { rows: { j: string }[] };
		for (const { j } of res.rows)
			for (const value of strings(JSON.parse(j))) {
				const digits = value.replace(/\D/g, "");
				if (runs.some((run) => digits.includes(run)))
					found.push(`${table_name}: ${value.slice(0, 80)}`);
			}
	}
	return found;
}

test("the test cards are Luhn-valid (the tests below prove nothing otherwise)", () => {
	for (const card of [VISA, VISA_B, AMEX]) expect(passesLuhn(card)).toBe(true);
});

describe("FL-98: a card number in an inbound text is replaced before it is stored", () => {
	test.each([
		["spaced", "my card is 4111 1111 1111 1111, thanks", VISA],
		["dashed", "my card is 4111-1111-1111-1111, thanks", VISA],
		["run together", "my card is 4111111111111111, thanks", VISA],
		["dotted", "my card is 4242.4242.4242.4242, thanks", VISA_B],
		[
			"split by separator words",
			"my card is 4242 dash 4242 dash 4242 dash 4242, thanks",
			VISA_B,
		],
		[
			"joined by and",
			"my card is 4242 and 4242 and 4242 and 4242, thanks",
			VISA_B,
		],
		["an Amex in 4-6-5", "my card is 3782 822463 10005, thanks", AMEX],
		[
			"full-width digits",
			"my card is ４１１１ １１１１ １１１１ １１１１, thanks",
			VISA,
		],
	])(
		"%s: the stored body holds the mark, and no row anywhere holds the digits",
		async (_shape, body, card) => {
			w = await createWorld();
			const { result, id } = await text(w, body);
			expect(result.duplicate).toBe(false);
			expect(await storedBody(w, id)).toBe(`my card is ${MARK}, thanks`);
			expect(await cardDigitsAnywhere(w, card)).toEqual([]);
		},
	);

	test("said in digit words: the stored body holds the mark and none of the words", async () => {
		w = await createWorld();
		const words =
			"four two four two four two four two four two four two four two four two";
		const { id } = await text(w, `my card is ${words}, thanks`);
		const body = await storedBody(w, id);
		expect(body).toBe(`my card is ${MARK}, thanks`);
		expect(body).not.toContain("four two four two");
	});

	test("a labelled security code after the card goes too, as in a call", async () => {
		w = await createWorld();
		const { id } = await text(w, "card 4242424242424242 cvv 123");
		expect(await storedBody(w, id)).toBe(
			`card ${MARK} cvv ${SECURITY_CODE_REDACTION_MARK}`,
		);
	});

	test("two cards in one text are both replaced", async () => {
		w = await createWorld();
		const { id } = await text(
			w,
			"use 4111 1111 1111 1111 or else 4242 4242 4242 4242",
		);
		expect(await storedBody(w, id)).toBe(`use ${MARK} or else ${MARK}`);
		expect(await cardDigitsAnywhere(w, VISA)).toEqual([]);
		expect(await cardDigitsAnywhere(w, VISA_B)).toEqual([]);
	});

	test.each([
		["a text", { channel: "sms", provider: "simulated" }],
		["a WhatsApp message", { channel: "sms", provider: "twilio_whatsapp" }],
		[
			"an email",
			{ channel: "email", provider: "simulated", from: "pat@example.com" },
		],
	] as const)(
		"%s from someone on record: the stored body holds the mark",
		async (_what, over) => {
			w = await createWorld();
			const contact = await contactWith(w);
			const { id } = await text(w, "my card is 4111 1111 1111 1111, thanks", {
				from: contact.phone,
				...over,
			});
			expect(await storedBody(w, id)).toBe(`my card is ${MARK}, thanks`);
			expect(await cardDigitsAnywhere(w, VISA)).toEqual([]);
		},
	);

	test("a card across the stored bound is screened before the body is cut: no part of it is kept", async () => {
		w = await createWorld();
		// The card begins 10 characters before the cut at MAX_INBOUND_TEXT_CHARS + 1: cutting first
		// and screening after would keep "4111 1111 1" (nine digits) where no check finds a card.
		const lead = "a ".repeat((MAX_INBOUND_TEXT_CHARS - 10) / 2);
		const body = `${lead}4111 1111 1111 1111`;
		expect(body.length).toBeGreaterThan(MAX_INBOUND_TEXT_CHARS);
		const { result, id } = await text(w, body);
		const stored = await storedBody(w, id);
		expect(stored.replace(/\D/g, "")).not.toContain("41111111");
		expect(await cardDigitsAnywhere(w, VISA)).toEqual([]);
		expect(result.classification).toBe("stop_uncertain");
	});

	test("guard: the audit of the message holds neither the body nor the digits; nothing is logged", async () => {
		w = await createWorld();
		const said: string[] = [];
		const keep = (...args: unknown[]) => {
			said.push(args.map(String).join(" "));
		};
		for (const name of ["log", "info", "warn", "error", "debug"] as const)
			vi.spyOn(console, name).mockImplementation(keep);
		vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
			said.push(String(chunk));
			return true;
		});
		vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
			said.push(String(chunk));
			return true;
		});
		await text(w, "my card is 4111 1111 1111 1111, thanks");
		vi.restoreAllMocks();
		expect(said.filter((line) => /\d{4}/.test(line))).toEqual([]);
		const audits = (await w.deps.db.execute(
			sql`select data::text as data from audit_events where action = 'inbound_message_recorded'`,
		)) as unknown as { rows: { data: string }[] };
		expect(audits.rows).toHaveLength(1);
		for (const { data } of audits.rows) {
			expect(data.replace(/\D/g, "")).not.toContain("1111");
			expect(data).not.toContain("my card is");
		}
	});
});

describe("FL-98 through the carrier: what the phone company posts is screened before it is kept", () => {
	const ENV = {
		BRAIN_API_TOKEN: "b".repeat(20),
		TWILIO_ACCOUNT_SID: `AC${"0".repeat(32)}`,
		TWILIO_AUTH_TOKEN: "t".repeat(32),
		TWILIO_PHONE_NUMBER: LINE,
		CARRIER_PUBLIC_URL: "https://phone.example.test",
		DELIVERY_SINCE: "2030-01-01T00:00:00Z",
		CARRIER_TEXT_REPLIES: "off",
	};

	test.each([
		["SMS", "SMfl98a", CALLER, LINE],
		["WhatsApp", "SMfl98b", `whatsapp:${CALLER}`, `whatsapp:${WHATSAPP_LINE}`],
	])(
		"%s: the inbound row holds the mark and the carrier's log holds no digits",
		async (_what, sid, from, to) => {
			const world = await createWorld();
			w = world;
			const c = await startCarrier({
				deps: databasePorts(
					loadEnv(ENV, { required: ["BRAIN_API_TOKEN"] }),
					async () => world.deps,
				),
			});
			try {
				await c.post("/twilio/sms", {
					MessageSid: sid,
					From: from,
					To: to,
					Body: "my card is 4111 1111 1111 1111, thanks",
					NumMedia: "0",
				});
				await c.app.carrier.texts.idle();
				expect(JSON.stringify(c.logged)).not.toContain("1111");
			} finally {
				await c.close();
			}
			expect(await storedBody(world, sid)).toBe(`my card is ${MARK}, thanks`);
			expect(await cardDigitsAnywhere(world, VISA)).toEqual([]);
		},
	);
});

describe("FL-98: reading for STOP is not changed by the screen", () => {
	test("guard: a bare STOP is still a STOP, stored as it came, and the opt-out is written", async () => {
		w = await createWorld();
		const { result, id } = await text(w, "STOP");
		expect(result.classification).toBe("stop");
		expect(await storedBody(w, id)).toBe("STOP");
		expect(await w.deps.db.select().from(messageOptOuts)).toHaveLength(1);
	});

	test("a STOP next to a card is read as before (uncertain), and the card is not kept", async () => {
		w = await createWorld();
		const { result, id } = await text(w, "STOP 4111 1111 1111 1111");
		expect(result.classification).toBe("stop_uncertain");
		const rows = await storedRows(w, id);
		expect(rows).toEqual([
			{ body: `STOP ${MARK}`, classification: "stop_uncertain" },
		]);
	});

	test("an uncertain STOP of six words stays uncertain though the mark makes it eight", async () => {
		w = await createWorld();
		const { result, id } = await text(
			w,
			"please just stop it now 4111111111111111",
		);
		expect(result.classification).toBe("stop_uncertain");
		expect(await storedRows(w, id)).toEqual([
			{
				body: `please just stop it now ${MARK}`,
				classification: "stop_uncertain",
			},
		]);
	});

	test("a long message that only mentions stop: stored as the stricter reading (D-3), the engine's of the stored body", async () => {
		w = await createWorld();
		// Seventeen words as it came: ordinary. Stored as "stop [card number removed]", four words,
		// which the engine reads as an uncertain STOP: fix round 1 (D-3) stores that stricter reading,
		// so that what the database says is what the engine holds (was: stored "other", R3).
		const { result, id } = await text(
			w,
			"stop 4 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1",
		);
		expect(await storedRows(w, id)).toEqual([
			{ body: `stop ${MARK}`, classification: "stop_uncertain" },
		]);
		expect(result.classification).toBe("stop_uncertain");
	});

	test("D-3: a body that the mark makes longer than the bound is stored as uncertain, as the engine reads it", async () => {
		w = await createWorld();
		const body = `${"x ".repeat(1990)} 4111111111111111`;
		expect(body.length).toBe(3997);
		const { result, id } = await text(w, body);
		const rows = await storedRows(w, id);
		expect(rows[0]?.body.length).toBeGreaterThan(MAX_INBOUND_TEXT_CHARS);
		expect(rows.map((row) => row.classification)).toEqual(["stop_uncertain"]);
		expect(result.classification).toBe("stop_uncertain");
	});

	test("an over-long body is still held as uncertain though the screen makes it shorter than the bound", async () => {
		w = await createWorld();
		const card = "4 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1"; // 31 characters; the mark is 21
		const filler = "word "
			.repeat(1000)
			.slice(0, MAX_INBOUND_TEXT_CHARS + 5 - card.length - 1);
		const body = `${card} ${filler}`;
		expect(body.length).toBe(MAX_INBOUND_TEXT_CHARS + 5);
		const { result, id } = await text(w, body);
		expect(result.classification).toBe("stop_uncertain");
		const rows = await storedRows(w, id);
		expect(rows.map((r) => r.classification)).toEqual(["stop_uncertain"]);
		expect(rows[0]?.body.startsWith(MARK)).toBe(true);
		expect(rows[0]?.body.replace(/\D/g, "")).toBe("");
	});
});

describe("FL-98: the engine, reading the stored body again, still holds (services/follow_ups/facts.ts)", () => {
	// The engine reads `inbound_messages.body` again and decides from it: its words
	// (classifyInbound) and its length (over MAX_INBOUND_TEXT_CHARS is an uncertain hold). Measured
	// while writing these tests: a row stored as "please just stop it now [card number removed]"
	// (eight words), or a shortened over-long body, raises only "A written message arrived" and no
	// hold. So these pass today and fail for a screen that only rewrites the stored body.
	const REVIEW = "review_after_completion";
	const HELD =
		"Follow-up held: a message may be a STOP. Clear it or opt them out";
	const SPACED_CARD = "4 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1"; // 31 characters; the mark is 21
	const OVER_LONG = `${SPACED_CARD} ${"word ".repeat(1000).slice(0, MAX_INBOUND_TEXT_CHARS + 5 - SPACED_CARD.length - 1)}`;

	async function dueReview(): Promise<{ world: World; phone: string }> {
		const world = await createWorld({
			review_wait_minutes: 60,
			review_link: "https://reviews.example/leave",
		});
		await approved(world, REVIEW);
		const contact = await contactWith(world);
		await completedJob(world, contact.id);
		world.advance(2 * HOUR);
		return { world, phone: contact.phone };
	}

	test.each([
		["guard: six words, no card", "please just stop it now"],
		[
			"guard: six words and a card (the mark makes the stored body eight)",
			"please just stop it now 4111111111111111",
		],
		[
			"guard: an over-long text with a card (the screen makes it shorter than the bound)",
			OVER_LONG,
		],
	])("the review is held for an uncertain STOP: %s", async (_what, body) => {
		const due = await dueReview();
		w = due.world;
		await text(w, body, { from: due.phone });
		await on(w, 3);
		await w.run();
		expect(await outbox(w)).toEqual([]);
		expect((await ownerTasks(w)).map((task) => task.title)).toContain(HELD);
	});

	test("the stricter reading (fail closed): a long message that only mentions stop is stored and held as an uncertain STOP", async () => {
		// Seventeen words as they came (ordinary); stored as "stop [card number removed]", which the
		// engine reads as an uncertain STOP and holds; D-3: the stored classification says so too.
		const due = await dueReview();
		w = due.world;
		const { id } = await text(w, "stop 4 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1", {
			from: due.phone,
		});
		expect(await storedRows(w, id)).toEqual([
			{ body: `stop ${MARK}`, classification: "stop_uncertain" },
		]);
		await on(w, 3);
		await w.run();
		expect(await outbox(w)).toEqual([]);
		expect((await ownerTasks(w)).map((task) => task.title)).toContain(HELD);
	});

	test.each([
		[
			"the mark makes the body longer than the bound",
			`${"x ".repeat(1990)} 4111111111111111`,
		],
		[
			"the mark makes a long message that mentions stop short",
			"stop 4 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1",
		],
	])(
		"D-3: %s: the engine holds, and the owner can clear it by name",
		async (_what, body) => {
			const due = await dueReview();
			w = due.world;
			const { result } = await text(w, body, { from: due.phone });
			await on(w, 3);
			await w.run();
			expect(await outbox(w)).toEqual([]);
			expect((await ownerTasks(w)).map((task) => task.title)).toContain(HELD);
			const cleared = await clearUncertainStop(w.deps, {
				message_id: result.message_id,
			});
			expect(cleared.ok).toBe(true);
		},
	);

	test("M3c: an uncertain STOP from an address that cannot be read holds every review by its recorded reading", async () => {
		// Stored "please just stop it now [card number removed]": eight words, which the engine's
		// words read as ordinary. Only the reading recorded with it (uncertain) keeps it among the
		// unattributed events that hold a send (claim_attribution.ts): ignore it and the review goes.
		const due = await dueReview();
		w = due.world;
		const { id } = await text(w, "please just stop it now 4111111111111111", {
			from: "not a number",
		});
		expect(await storedRows(w, id)).toEqual([
			{
				body: `please just stop it now ${MARK}`,
				classification: "stop_uncertain",
			},
		]);
		await on(w, 3);
		await w.run();
		expect(await outbox(w)).toEqual([]);
	});
});

describe("D-2: the inbound screen takes time with the length of the body", () => {
	test("a 100,000-character body of digits and letters is recorded within a second of one with no digits", async () => {
		// Measured while writing: main's screen on 100,000 such characters takes 12 to 14 ms; the
		// lane at 39adbad took 2.1 s. Each body is timed through recordInboundMessage, database
		// included; the bound is on the difference.
		w = await createWorld();
		await text(w, "warm up 1x1x1x");
		let started = performance.now();
		await text(w, "ax".repeat(50_000));
		const plain = performance.now() - started;
		started = performance.now();
		await text(w, "1x".repeat(50_000));
		const digits = performance.now() - started;
		expect(digits - plain).toBeLessThan(1_000);
	});
});

describe("FL-98: ordinary numbers are stored as they came", () => {
	test.each([
		["a phone number", "call me at 416 555 0199 tomorrow"],
		["a phone number with dashes", "my cell is 416-555-0142"],
		["a phone number in E.164", "text me at +14165550142"],
		["a date and a time", "Can you come on 2026-12-03 at 10:30?"],
		["an address number", "The address is 1600 Main Street, unit 12"],
		["an amount", "Budget is $12,500.00 for the deck"],
		["an order number", "Order 100234 is ready?"],
		["a Luhn-invalid sixteen digits", "ref 4242 4242 4242 4241"],
	])("guard: %s", async (_what, body) => {
		w = await createWorld();
		const { id } = await text(w, body);
		expect(await storedBody(w, id)).toBe(body);
	});

	test("a phone with phone words, then an address number whose window from the phone's first digit is card-shaped: redacted as main redacts it (fix round 1, D-1)", async () => {
		w = await createWorld();
		// 416 555 0101 and 742 join into thirteen digits that pass Luhn and have a Visa's shape:
		// the phone is atomic, and a card-shaped window from its first digit is redacted.
		expect(passesLuhn("4165550101742")).toBe(true);
		const { id } = await text(
			w,
			"call me at 416 555 0101, 742 Evergreen Terrace",
		);
		expect(await storedBody(w, id)).toBe(
			`call me at ${MARK} Evergreen Terrace`,
		);
	});

	test("a phone with phone words, then a ZIP whose joined digits pass Luhn but have no card's shape, is redacted (D-119)", async () => {
		w = await createWorld();
		// 416555010390210 passes Luhn (15) and is not card-shaped. D-119: redacted on Luhn alone.
		expect(passesLuhn("416555010390210")).toBe(true);
		const { id } = await text(w, "my number is 416 555 0103, 90210");
		expect(await storedBody(w, id)).toBe(`my number is ${MARK}`);
	});
});

describe("FL-98: a duplicate stays a duplicate", () => {
	test("the same provider message id twice: one row, screened, the second a duplicate", async () => {
		w = await createWorld();
		const body = "my card is 4111 1111 1111 1111, thanks";
		const first = await text(w, body, { provider_message_id: "m-dup" });
		const again = await text(w, body, { provider_message_id: "m-dup" });
		expect(first.result.duplicate).toBe(false);
		expect(again.result.duplicate).toBe(true);
		expect(await storedRows(w, "m-dup")).toEqual([
			{ body: `my card is ${MARK}, thanks`, classification: "other" },
		]);
		expect(await cardDigitsAnywhere(w, VISA)).toEqual([]);
	});

	test("guard: a duplicate with a card does not replace the body first kept", async () => {
		w = await createWorld();
		await text(w, "do you build decks?", { provider_message_id: "m-dup2" });
		const again = await text(w, "my card is 4111 1111 1111 1111", {
			provider_message_id: "m-dup2",
		});
		expect(again.result.duplicate).toBe(true);
		expect(await storedRows(w, "m-dup2")).toEqual([
			{ body: "do you build decks?", classification: "other" },
		]);
		expect(await cardDigitsAnywhere(w, VISA)).toEqual([]);
	});
});
