// F-01, Task 5: the note on the call page, through the real application. It stands in the place
// UI-02 kept for it, claims nothing about sending, and never takes the page with it.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
	calls,
	callTurns,
	contacts,
	pendingActions,
} from "../../../src/db/schema.js";
import { getCallView } from "../../../src/services/inspection.js";
import {
	deleteContactData,
	purgeExpiredTranscripts,
} from "../../../src/services/retention.js";
import { claimsAboutSending } from "./page_claims.js";
import {
	type AdminFixture,
	checksumAllTables,
	createAdminFixture,
	GOOD_AUTH,
	XSS_IMG,
	XSS_SCRIPT,
} from "./support.js";
import { watchWords } from "./words_watch.js";

const watch = watchWords(10);
let fx: AdminFixture;
beforeAll(async () => {
	fx = await createAdminFixture(
		{ locale: { timezone: "America/Toronto", currency: "CAD" } },
		watch,
	);
});
afterAll(() => fx?.close());

async function get(id: string) {
	return fx.app.inject({
		method: "GET",
		url: `/calls/${id}`,
		headers: { authorization: GOOD_AUTH },
	});
}
/** The note's own section of a call page, whole. */
async function section(id: string): Promise<string> {
	const page = await get(id);
	expect(page.statusCode).toBe(200);
	const m = /<section id="note"[^>]*>[\s\S]*?<\/section>/.exec(page.body);
	if (m === null) throw new Error("no note section");
	return m[0];
}
const paragraphs = (s: string) =>
	[...s.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)].map((m) => m[1]);

let made = 0;
async function call(
	over: Partial<typeof calls.$inferInsert> = {},
	words: string | null = "Hello",
): Promise<string> {
	const at = fx.deps.clock.now();
	const [row] = await fx.deps.db
		.insert(calls)
		.values({
			direction: "inbound",
			provider: "twilio",
			providerCallId: `note-${++made}`,
			fromE164: "+14165550199",
			startedAt: new Date(at.getTime() - 120_000),
			endedAt: at,
			endReason: "caller_hangup",
			...over,
		})
		.returning();
	const id = row?.id ?? "";
	if (words !== null)
		await fx.deps.db.insert(callTurns).values({
			callId: id,
			seq: 1,
			role: "caller",
			kind: "speech",
			text: words,
		});
	return id;
}
async function named(id: string, payload: unknown): Promise<void> {
	const at = fx.deps.clock.now();
	await fx.deps.db.insert(pendingActions).values({
		callId: id,
		toolName: "save_caller_details",
		payload,
		payloadHash: "h",
		readBack: "I have your name.",
		status: "confirmed",
		issuedAfterCallerSeq: 1,
		expiresAt: at,
		createdAt: at,
		resolvedAt: at,
		result: { status: "ok", code: null },
	});
}

test("the note is on the page, in place of the old words", async () => {
	const id = await call();
	const s = await section(id);
	expect(s).toMatch(
		/^<section id="note" class="panel call-note" aria-label="Note"><h2>Note<\/h2>/,
	);
	expect(paragraphs(s)).toEqual([
		"Left no request.",
		"They called from 416 555 0199 (not proof of who called).",
		"Nothing for you to do.",
	]);
	expect(s).not.toContain("There is no note for this call yet");
	expect((await get(id)).body.match(/id="note"/g)).toHaveLength(1);
});

test("what was confirmed on the call is said so", async () => {
	// RD-N23: a caller ID beside this number would form a Luhn window; covered by redaction_v2_note tests
	const id = await call({ fromE164: null });
	await named(id, { full_name: "Maria Lopez", phone_e164: "+14165550107" });
	expect(paragraphs(await section(id))).toEqual([
		"Maria Lopez (confirmed on this call).",
		"Left no request.",
		"Call back 416 555 0107 (confirmed on this call).",
		"Nothing for you to do.",
	]);
});

// Security review S-8, Bobby's ruling (via the CTO, 2026-11-29): PAGE ONLY. A proposal the caller
// never agreed to stays on the page, marked; only the text leaves it out (tests/unit/call_note/text).
test("S-8: a proposal never agreed to stays on the page, marked not confirmed", async () => {
	// RD-N23: a caller ID beside this number would form a Luhn window; covered by redaction_v2_note tests
	const id = await call({ fromE164: null });
	await named(id, { full_name: "Maria Lopez", phone_e164: "+14165550107" });
	await fx.deps.db
		.update(pendingActions)
		.set({ status: "expired", result: null })
		.where(sql`${pendingActions.callId} = ${id}`);
	const s = await section(id);
	expect(paragraphs(s)).toEqual([
		"Maria Lopez (not confirmed).",
		"Left no request.",
		"Number given 416 555 0107 (not confirmed).",
		"Nothing for you to do.",
	]);
	expect(s).not.toContain("They called from");
});

test("not ended", async () => {
	for (const id of [fx.simulatedCallId, await call({ endedAt: null })]) {
		const s = await section(id);
		expect(paragraphs(s)).toEqual(["This call has not ended."]);
	}
});

// Catches: the contact page's own name or number left in the note, or a label that says who.
test("no longer kept, after an erasure or by age", async () => {
	const [c] = await fx.deps.db
		.insert(contacts)
		.values({ fullName: "Maria Lopez", phoneE164: "+14165550107" })
		.returning();
	const id = await call({ contactId: c?.id ?? null });
	await named(id, { full_name: "Maria Lopez", phone_e164: "+14165550107" });
	expect(await section(id)).toContain("Maria Lopez");
	expect((await deleteContactData(fx.deps, c?.id ?? "", "owner")).ok).toBe(
		true,
	);
	const old = await call({
		startedAt: new Date("2028-01-01T00:00:00Z"),
		endedAt: new Date("2028-01-01T00:05:00Z"),
	});
	await purgeExpiredTranscripts(fx.deps, fx.deps.clock.now());
	for (const gone of [id, old]) {
		const s = await section(gone);
		expect(s).toContain("No longer kept");
		expect(s).not.toMatch(/Maria|\d{3}|Nothing for you|Left no/);
	}
});

test.each([
	[{ provider: "sim", isSimulated: true }, "Test call"],
	[{ isSeeded: true }, "Example"],
	[{ provider: "testphone" }, "Test phone"],
	[{ provider: "web_form" }, "Website form"],
	[{ provider: "text_web_chat" }, "Web chat"],
	[{ provider: "text_sms" }, "Text conversation"],
] as const)("%j is labelled %s", async (over, label) => {
	const s = await section(await call(over, null));
	expect(s).toContain(`>${label}<`);
	expect(s.match(/class="pill/g)).toHaveLength(1);
});

test("an ordinary call has no label, and a missed one says so", async () => {
	const s = await section(await call({}, null));
	expect(s).not.toContain('class="pill');
	expect(paragraphs(s)).toEqual([
		"Missed call from 416 555 0199.",
		"Nothing for you to do.",
	]);
});

// The save's own rule refuses such names today; the page may not rest on it.
test("a hostile name is text, not markup or a link", async () => {
	for (const full_name of [
		`Maria ${XSS_SCRIPT}`,
		`Maria ${XSS_IMG}`,
		XSS_IMG,
		"Maria https://evil.example/x",
		"Maria javascript:alert(1)//",
		"Maria‮ zepoL",
	]) {
		const id = await call();
		await named(id, { full_name, phone_raw: "https://evil.example/416" });
		const s = await section(id);
		expect(s).not.toMatch(/<script|<img|<a |onerror|http|evil|‮/);
		expect(paragraphs(s).at(-1)).toBe("Nothing for you to do.");
	}
});

describe("a note that cannot be built", () => {
	test("leaves the page, and says so rather than that all is well", async () => {
		const at = fx.deps.db;
		await at.execute(
			sql.raw("alter table appointments rename to appointments_gone"),
		);
		try {
			const page = await get(fx.callId);
			expect(page.statusCode).toBe(200);
			expect(page.body).toContain("This note could not be built.");
			expect(page.body).not.toContain("Nothing for you to do");
			// The rest of the page is there: only the note's part read that table.
			expect(page.body).toContain("How can I help?");
			expect(page.body).not.toMatch(
				/relation|appointments_gone|does not exist/,
			);
			const view = await getCallView(fx.deps, fx.callId);
			expect(view).toMatchObject({ ok: true, value: { note: null } });
		} finally {
			await at.execute(
				sql.raw("alter table appointments_gone rename to appointments"),
			);
		}
		const s = await section(fx.callId);
		expect(s).not.toContain("could not be built");
		expect(s).toContain("Construction inquiry");
	});
});

test("the fixture's call: its own facts, and none of its free text", async () => {
	const s = await section(fx.callId);
	expect(s).not.toMatch(/<script|&lt;|alert|onerror|Gas smell|Deck|Pat /);
	expect(s).toContain("Urgent.");
	expect(paragraphs(s).at(-1)).toBe(
		"For you: the urgent task, 1 message to approve, 1 product request.",
	);
});

test("the page claims nothing about sending", async () => {
	for (const id of [
		fx.callId,
		fx.simulatedCallId,
		await call(),
		await call({}, null),
	])
		expect(claimsAboutSending(await section(id))).toEqual([]);
});

test("opening it writes nothing", async () => {
	const id = await call();
	await named(id, { full_name: "Maria Lopez" });
	await section(id);
	const before = await checksumAllTables(fx.deps);
	await section(id);
	expect(await checksumAllTables(fx.deps)).toEqual(before);
});

// Catches: a note built for every row of the list (a page of 200 calls reading ten tables each).
test("the list builds no note", async () => {
	const at = fx.deps.db;
	const list = () =>
		fx.app.inject({
			method: "GET",
			url: "/calls",
			headers: { authorization: GOOD_AUTH },
		});
	await at.execute(
		sql.raw("alter table pending_actions rename to pending_actions_gone"),
	);
	try {
		const page = await list();
		expect(page.statusCode).toBe(200);
		expect(page.body).not.toMatch(/could not be built|\(confirmed on this/);
	} finally {
		await at.execute(
			sql.raw("alter table pending_actions_gone rename to pending_actions"),
		);
	}
});

// D-124 (C-6): the call page's "Called from" gets the note's own card check (D-116, "on the page
// and in the text"). The note already hides such a caller ID; the Who card beside it may not.
describe("the caller ID in the Who card", () => {
	/** The Who card of a call page, whole. */
	async function whoCard(id: string): Promise<string> {
		const page = await get(id);
		expect(page.statusCode).toBe(200);
		const m = /<section id="who"[^>]*>[\s\S]*?<\/section>/.exec(page.body);
		if (m === null) throw new Error("no who section");
		return m[0];
	}

	test("a caller ID that may be a card is not shown anywhere on the page", async () => {
		const id = await call({ fromE164: "+378282246310005" });
		const page = await get(id);
		expect(page.body).not.toContain("378282246310005");
		expect(await whoCard(id)).toContain(
			"a number not shown (it may be a card number)",
		);
	});

	test("an ordinary caller ID still shows", async () => {
		const s = await whoCard(await call());
		expect(s).toContain("+14165550199");
		expect(s).not.toContain("not shown");
	});
});
