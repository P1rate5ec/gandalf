// Implementer's pins (S-1, the coordinator's ruling of 2026-11-25): a phone read back, not yet
// confirmed, whose digits were redacted by a chance window is asked for again; a caller who hangs up
// then leaves a task that says so, and the caller ID stays as it was. Not an independent check.
import { afterEach, describe, expect, test } from "vitest";
import { calls, contacts, tasks } from "../../../src/db/schema.js";
import { CardScreen } from "../../../src/domain/safety/index.js";
import { NUMBER_NOT_KEPT } from "../../../src/services/number_not_kept.js";
import { applyRecord } from "../../../src/services/spool_import.js";
import {
	actionsOf,
	type CardCall,
	cardCall,
	key,
	PHONE,
	PHONE_SPOKEN,
	phones,
	revealed,
	saves,
	speak,
	textOf,
} from "./card_parts_support.js";

let c: CardCall | undefined;
afterEach(async () => {
	await c?.close();
	c = undefined;
});

const GIVEN = `my number is ${PHONE_SPOKEN}`;
/**
 * The phone said with no phone words (D-109 R5). With "my number is" a complete phone closes its
 * group (D10, unit 2) and no later key can burn it by chance; said bare it stays open to the
 * chance window, which is what these pins drive.
 */
const BARE = PHONE_SPOKEN;
const PHONE_WORDS = /\b(?:number|phone|cell|call|text|reach)\b/i;
const LINE = "+14165550147";

/** Four keys after which the phone's input is redacted by chance and no card is named. */
function chance(first: string, kind: "speech" | "keypad"): string {
	for (let n = 1000; n <= 9999; n++) {
		const screen = new CardScreen();
		screen.push(0, first, kind);
		const out = screen.push(1, `${n}#`, "keypad");
		if (out.burned.length > 0 && out.cards.length === 0) return `${n}#`;
	}
	throw new Error("none");
}

const notKept = async (call: CardCall) =>
	(await call.h.db.select().from(tasks)).filter(
		(t) => t.title === NUMBER_NOT_KEPT.title,
	);

async function withdrawn(from: string | null = null): Promise<CardCall> {
	const call = await cardCall({ country: "CA", from });
	c = call;
	call.next(saves({ full_name: "Sam Fictional", phone: PHONE_SPOKEN }));
	expect(BARE).not.toMatch(PHONE_WORDS);
	expect(revealed(await call.give(speak(BARE)), PHONE)).toBe(PHONE.length);
	await call.give(key(chance(BARE, "speech")));
	const [action] = await actionsOf(call.h.db);
	expect(action?.status).toBe("expired");
	return call;
}

describe("a number withdrawn by a chance window", () => {
	test("the caller hangs up: the name is kept, and a task says a number was not", async () => {
		const call = await withdrawn();
		await call.session.end("caller_hangup");
		const [task, ...more] = await notKept(call);
		expect(more).toEqual([]);
		expect(task).toMatchObject({ kind: "follow_up", status: "open" });
		expect(task?.body).toBe(NUMBER_NOT_KEPT.body);
		const [contact] = await call.h.db.select().from(contacts);
		expect(contact).toMatchObject({
			fullName: "Sam Fictional",
			phoneE164: null,
			phoneRaw: null,
		});
	});

	test("the model is told to ask for it again", async () => {
		const call = await withdrawn();
		await call.give(speak("what now then please"));
		expect(textOf(call.h.scripted.requests.at(-1)?.messages)).toContain(
			"Ask the caller for their phone number again",
		);
	});

	test("the caller ID stays where it was, never confirmed", async () => {
		const call = await withdrawn(LINE);
		await call.session.end("caller_hangup");
		const [row] = await call.h.db.select().from(calls);
		expect(row?.fromE164).toBe(LINE);
		expect((await phones(call.h.db)).some((p) => p.confirmed)).toBe(false);
		expect(await notKept(call)).toHaveLength(1);
	});

	test("given again and confirmed: no such task", async () => {
		const call = await withdrawn();
		call.next(saves({ phone: PHONE_SPOKEN }));
		await call.give(speak(GIVEN));
		await call.give(speak("yes"));
		await call.session.end("caller_hangup");
		expect((await phones(call.h.db))[0]?.e164).toBe(`+1${PHONE}`);
		expect(await notKept(call)).toEqual([]);
	});

	test("no model: the fallback asks again; hanging up leaves the task", async () => {
		const call = await cardCall({ mode: "fallback", country: "CA" });
		c = call;
		await call.give(key(`${PHONE}#`));
		await call.give(key(chance(`${PHONE}#`, "keypad")));
		await call.session.end("caller_hangup");
		expect((await phones(call.h.db))[0]?.e164 ?? null).toBeNull();
		expect(await notKept(call)).toHaveLength(1);
	});

	test("the database is gone: the record says so, and its import raises the task", async () => {
		const call = await cardCall({ mode: "fallback", country: "CA" });
		c = call;
		await call.give(key(`${PHONE}#`));
		call.h.outage.goDown();
		await call.give(key(chance(`${PHONE}#`, "keypad")));
		await call.session.end("caller_hangup");
		const record = call.h.spool.records.at(-1);
		expect(record?.number_not_kept).toBe(true);
		call.h.outage.goUp();
		if (record === undefined) throw new Error("no record");
		await applyRecord(call.h.services, record);
		expect(await notKept(call)).toHaveLength(1);
	});

	test("the database is gone with a read-back open: the import closes it and raises the task", async () => {
		const call = await cardCall({ country: "CA" });
		c = call;
		call.next(saves({ phone: PHONE_SPOKEN }));
		expect(BARE).not.toMatch(PHONE_WORDS);
		await call.give(speak(BARE));
		call.h.outage.goDown();
		await call.give(key(chance(BARE, "speech")));
		await call.session.end("caller_hangup");
		const record = call.h.spool.records.at(-1);
		if (record === undefined) throw new Error("no record");
		call.h.outage.goUp();
		await applyRecord(call.h.services, record);
		expect((await phones(call.h.db)).map((p) => p.e164)).not.toContain(
			`+1${PHONE}`,
		);
		expect(await notKept(call)).toHaveLength(1);
	});
});
