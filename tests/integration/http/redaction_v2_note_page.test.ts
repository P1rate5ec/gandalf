// RD-2 (redaction v2), the call page: docs/design/2026-11-30-redaction-v2-rules.md, revision 3, rows
// RD-N33 and RD-N34, with the page forms of RD-N20 and RD-N23. One screen, one screening (R2-2): the
// note, the call page's "Called from" and the Who card are screened as one run, and a field the note
// hides is hidden on every one of them. Through the real application. Fictional 555 numbers; the
// cards are published test numbers.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { calls, callTurns, pendingActions } from "../../../src/db/schema.js";
import { type AdminFixture, createAdminFixture, GOOD_AUTH } from "./support.js";
import { watchWords } from "./words_watch.js";

const NAME_HIDDEN = "A name was given (not shown).";
const NUMBER_HIDDEN =
	"A number was given and is not shown (it may be a card number).";
const LINE_HIDDEN = "a number not shown (it may be a card number)";
const SAFETY =
	"A number was removed for safety; please check the call recording or call back.";

const watch = watchWords(7);
let fx: AdminFixture;
beforeAll(async () => {
	fx = await createAdminFixture(
		{ locale: { timezone: "America/Toronto", currency: "CAD" } },
		watch,
	);
});
afterAll(() => fx?.close());

async function body(id: string): Promise<string> {
	const page = await fx.app.inject({
		method: "GET",
		url: `/calls/${id}`,
		headers: { authorization: GOOD_AUTH },
	});
	expect(page.statusCode).toBe(200);
	return page.body;
}
function sectionOf(page: string, id: string): string {
	const m = new RegExp(`<section id="${id}"[^>]*>[\\s\\S]*?</section>`).exec(
		page,
	);
	if (m === null) throw new Error(`no ${id} section`);
	return m[0];
}
const paragraphs = (s: string) =>
	[...s.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)].map((m) => m[1]);
/** The Who card's "Called from" value, up to its note. */
function calledFrom(page: string): string {
	const m = /<dt>Called from<\/dt><dd>([\s\S]*?)<span class="cell-sub">/.exec(
		page,
	);
	if (m === null) throw new Error("no Called from");
	return m[1] ?? "";
}

let made = 0;
async function call(fromE164: string): Promise<string> {
	const at = fx.deps.clock.now();
	const [row] = await fx.deps.db
		.insert(calls)
		.values({
			direction: "inbound",
			provider: "twilio",
			providerCallId: `rd2-note-${++made}`,
			fromE164,
			startedAt: new Date(at.getTime() - 120_000),
			endedAt: at,
			endReason: "caller_hangup",
		})
		.returning();
	const id = row?.id ?? "";
	await fx.deps.db.insert(callTurns).values({
		callId: id,
		seq: 1,
		role: "caller",
		kind: "speech",
		text: "Hello",
	});
	return id;
}
async function named(
	id: string,
	payload: unknown,
	agreed = true,
): Promise<void> {
	const at = fx.deps.clock.now();
	await fx.deps.db.insert(pendingActions).values({
		callId: id,
		toolName: "save_caller_details",
		payload,
		payloadHash: "h",
		readBack: "I have your details.",
		status: agreed ? "confirmed" : "expired",
		issuedAfterCallerSeq: 1,
		expiresAt: at,
		createdAt: at,
		resolvedAt: at,
		// Never agreed to: as call_note_page.test.ts's S-8 case leaves it.
		result: agreed ? { status: "ok", code: null } : null,
	});
}

describe("RD-N23(a), RD-N33, RD-N34: a confirmed call-back beside a caller ID they make a window with", () => {
	// 4165550123 then 4165550199 holds a Luhn window: the caller ID goes, the call-back stays.
	async function page(): Promise<string> {
		const id = await call("+14165550199");
		await named(id, { phone_e164: "+14165550123" });
		return body(id);
	}

	test("RD-N23(a): the note on the page keeps the call-back line, then the safety line", async () => {
		const note = paragraphs(sectionOf(await page(), "note"));
		const at = note.indexOf("Call back 416 555 0123 (confirmed on this call).");
		expect(at, note.join("\n")).toBeGreaterThanOrEqual(0);
		expect(note[at + 1], note.join("\n")).toBe(SAFETY);
		expect(note.filter((line) => line === SAFETY)).toHaveLength(1);
	});

	test("RD-N33: the call page's Called from reads a number not shown, and the page holds no 4165550199", async () => {
		const p = await page();
		expect(p).toContain(`<dt>Called from</dt><dd>${LINE_HIDDEN}`);
		expect(p).not.toContain("4165550199");
		expect(p).not.toContain("416 555 0199");
	});

	test("RD-N34: the Who card hides the caller ID and says a number not shown", async () => {
		const who = sectionOf(await page(), "who");
		expect(who).toContain(LINE_HIDDEN);
		expect(who).not.toContain("+14165550199");
		expect(calledFrom(who)).toBe(LINE_HIDDEN);
	});
});

describe("RD-N23(b): an unconfirmed number beside the caller ID: the number goes, the caller ID stays", () => {
	test("RD-N23(b): the note hides the number, then the safety line, then the caller ID; Called from and the Who card show +14165550199", async () => {
		const id = await call("+14165550199");
		await named(id, { phone_e164: "+14165550123" }, false);
		const p = await body(id);
		const note = paragraphs(sectionOf(p, "note"));
		const at = note.indexOf(NUMBER_HIDDEN);
		expect(at, note.join("\n")).toBeGreaterThanOrEqual(0);
		expect(note.slice(at, at + 3), note.join("\n")).toEqual([
			NUMBER_HIDDEN,
			SAFETY,
			"They called from 416 555 0199 (not proof of who called).",
		]);
		expect(note.filter((line) => line === SAFETY)).toHaveLength(1);
		expect(p).not.toContain("4165550123");
		expect(p).not.toContain("416 555 0123");
		const who = sectionOf(p, "who");
		expect(who).toContain("+14165550199");
		expect(who).not.toContain("not shown");
	});
});

describe("RD-N34: the Who card of RD-N24, as the note", () => {
	test("RD-N34: name 4242 beside the caller ID +424242424242: the name is hidden, the caller ID shown", async () => {
		const id = await call("+424242424242");
		await named(id, { full_name: "4242" });
		const p = await body(id);
		const note = paragraphs(sectionOf(p, "note"));
		expect(note, note.join("\n")).toContain(NAME_HIDDEN);
		expect(note, note.join("\n")).toContain(
			"They called from +424242424242 (not proof of who called).",
		);
		expect(sectionOf(p, "note")).not.toContain("4242 (confirmed");
		const who = sectionOf(p, "who");
		expect(who).toContain("+424242424242");
		expect(who).not.toContain("not shown");
		expect(who).not.toContain("4242 (confirmed");
	});
});

describe("RD-N20: a caller ID whose own digits hold a window, on the call page", () => {
	test.each(["+378282246310005", "+4222222222222"])(
		"RD-N20: %s is not shown in the note or in Called from, and the note carries the safety line",
		async (from) => {
			const p = await body(await call(from));
			expect(p).not.toContain(from.slice(1));
			expect(calledFrom(p)).toBe(LINE_HIDDEN);
			const note = paragraphs(sectionOf(p, "note"));
			expect(note).toContain(
				`They called from ${LINE_HIDDEN} (not proof of who called).`,
			);
			expect(note.filter((line) => line === SAFETY)).toHaveLength(1);
		},
	);
});
