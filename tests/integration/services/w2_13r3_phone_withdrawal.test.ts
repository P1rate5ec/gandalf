// OP-23: pins for the surviving mutations in the phone withdrawal (src/services/phone_withdrawal.ts,
// `withdrawCallPhone`), plus what is right where today's rule is wrong.
// - The guard that keeps a caller-ID phone from being withdrawn (pin).
// - The guard that keeps a confirmed phone from being withdrawn: e164 (pin) and raw (ER-2: a raw
//   number the caller confirmed is withdrawn today).
// - The suffix rule (`madeFrom`): a stored number is made from a masked digit run when its digits
//   ARE the run, or the run with a country code (one to three digits) in front. Right: the
//   national number with the country code in front is withdrawn (pin); a run that is only the
//   tail of a longer stored number is not (today any run of seven or more digits that ends the
//   number withdraws it); a short run is not (pin).
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";
import { contacts } from "../../../src/db/schema.js";
import { startCall } from "../../../src/services/calls.js";
import {
	saveConfirmedCallerDetails,
	saveUnverifiedCallerDetails,
} from "../../../src/services/contacts.js";
import { withdrawCallPhone } from "../../../src/services/phone_withdrawal.js";
import { createTestDeps, type TestDeps } from "./support.js";

const LINE = "+14165550101";
let deps: TestDeps | undefined;
afterEach(async () => {
	await deps?.close();
	deps = undefined;
});

type Saved =
	| { kind: "stated e164" }
	| { kind: "caller ID" }
	| { kind: "confirmed e164" }
	| { kind: "confirmed raw" }
	| { kind: "stated raw" };

/** A call whose contact holds a phone saved as `saved`; returns the call id. */
async function callWith(
	saved: Saved,
): Promise<{ d: TestDeps; call_id: string }> {
	const d = await createTestDeps({ locale: { default_country: "CA" } });
	deps = d;
	const { call } = await startCall(d, {
		provider: "testvoice",
		provider_call_id: "pc-withdraw",
		from_e164: saved.kind === "caller ID" ? LINE : null,
		to_e164: null,
		is_simulated: false,
	});
	const name = { full_name: "Ana Lima" };
	switch (saved.kind) {
		case "stated e164":
		case "caller ID":
			await saveUnverifiedCallerDetails(d, call.id, {
				...name,
				phone_e164: LINE,
			});
			break;
		case "confirmed e164":
			await saveConfirmedCallerDetails(d, call.id, {
				...name,
				phone_e164: LINE,
			});
			break;
		case "confirmed raw":
			await saveConfirmedCallerDetails(d, call.id, {
				...name,
				phone_raw: "416 555 0101",
			});
			break;
		case "stated raw":
			await saveUnverifiedCallerDetails(d, call.id, {
				...name,
				phone_raw: "416 555 0101",
			});
			break;
	}
	return { d, call_id: call.id };
}

async function phoneOf(d: TestDeps, call_id: string) {
	const { calls } = await import("../../../src/db/schema.js");
	const [call] = await d.db.select().from(calls).where(eq(calls.id, call_id));
	const [contact] = await d.db
		.select()
		.from(contacts)
		.where(eq(contacts.id, call?.contactId ?? ""));
	return { e164: contact?.phoneE164 ?? null, raw: contact?.phoneRaw ?? null };
}

async function expectKept(saved: Saved, runs: string[]): Promise<void> {
	const { d, call_id } = await callWith(saved);
	const before = await phoneOf(d, call_id);
	expect(
		before.e164 ?? before.raw,
		"a phone was saved (precondition)",
	).not.toBeNull();
	expect(await withdrawCallPhone(d, call_id, runs)).toBe(false);
	expect(await phoneOf(d, call_id)).toEqual(before);
}

async function expectWithdrawn(saved: Saved, runs: string[]): Promise<void> {
	const { d, call_id } = await callWith(saved);
	expect(await withdrawCallPhone(d, call_id, runs)).toBe(true);
	expect(await phoneOf(d, call_id)).toEqual({ e164: null, raw: null });
}

describe("OP-23: the phone withdrawal's guards and its suffix rule", () => {
	test("OP-23a regression pin: a caller-ID phone is never withdrawn, even when the run is its digits", async () => {
		await expectKept({ kind: "caller ID" }, ["14165550101", "4165550101"]);
	});

	test("OP-23b regression pin: a confirmed e164 phone is never withdrawn, even when the run is its digits", async () => {
		await expectKept({ kind: "confirmed e164" }, ["14165550101", "4165550101"]);
	});

	test("OP-23c (ER-2) a confirmed raw phone is never withdrawn, even when the run is its digits", async () => {
		await expectKept({ kind: "confirmed raw" }, ["4165550101"]);
	});

	test("OP-23d regression pin: a stated phone made from the run is withdrawn: the same digits (raw), or the run with a country code in front (e164)", async () => {
		await expectWithdrawn({ kind: "stated raw" }, ["4165550101"]);
		await deps?.close();
		deps = undefined;
		await expectWithdrawn({ kind: "stated e164" }, ["4165550101"]);
	});

	test("OP-23e the suffix rule: a run that is only the tail of a longer stated number (seven digits of eleven) never withdraws it", async () => {
		await expectKept({ kind: "stated e164" }, ["5550101"]);
	});

	test("OP-23f regression pin: a short run (four digits) that ends a stated number never withdraws it", async () => {
		await expectKept({ kind: "stated e164" }, ["0101"]);
	});
});
