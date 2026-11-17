// Fix round 1 of the lane HR-1 to HR-5 (security review H1R-1 to H1R-6): shared helpers for the
// files named w2_hr1r1_*. Test support only. Every caller value is synthetic; card digits are
// assembled at run time (w2_13r_support.ts), so no source line holds a card-shaped literal.
import { asc } from "drizzle-orm";
import { expect } from "vitest";
import type { SpoolRecord } from "../../../src/adapters/spool/port.js";
import { auditEvents, contacts, leads, tasks } from "../../../src/db/schema.js";
import { replaySpool } from "../../../src/services/spool_replay.js";
import {
	collect,
	type Harness,
	openSession,
	said,
} from "../../unit/receptionist/support.js";
import { callByProviderId, ListingSpool } from "./w2_13r_support.js";
import { MODEL_DOWN, replayUp, rowsOf, speakIn } from "./w2_13r4_support.js";

export type Mode = "spool" | "database up";
export const MODES: readonly Mode[] = ["spool", "database up"];

/** The contact's columns a run is compared on (confirmations as booleans). */
export interface ContactView {
	name: string | null;
	e164: string | null;
	raw: string | null;
	e164_confirmed: boolean;
	raw_confirmed: boolean;
}

export interface TaskView {
	kind: string;
	status: string;
	title: string;
	body: string;
}

/** What a real fallback call left behind, for comparison with a control run. */
export interface FallbackRun {
	/** Every line the assistant said, in order, as the caller heard it. */
	spoken: string[];
	/** The call's stored assistant turns, in order. */
	assistant_turns: string[];
	/** The spool records' captured fields (spool mode), in append order. */
	captured: unknown[];
	contacts: ContactView[];
	tasks: TaskView[];
	/** Audit payloads of the call (action and data), in id order. */
	audits: { action: string; data: unknown }[];
	leads: unknown[];
}

/** Sessions opened by `fallbackRun`; the file's afterEach closes them. */
export const openHarnesses: Harness[] = [];

export async function closeHarnesses(): Promise<void> {
	for (const x of openHarnesses.splice(0)) {
		x.outage.goUp();
		await x.close();
	}
}

/**
 * A real call that runs the code-driven fallback: spool mode from the start (the database down;
 * the records are then replayed with it up), or the database up with the model down (the caller
 * first states a need). Each answer is one caller turn; then the caller hangs up.
 */
export async function fallbackRun(
	mode: Mode,
	answers: readonly string[],
	config: unknown,
): Promise<FallbackRun> {
	const x = await openSession({
		is_simulated: false,
		config,
		...(mode === "database up" ? { steps: MODEL_DOWN } : {}),
	});
	openHarnesses.push(x);
	if (mode === "spool") x.outage.goDown();
	const spoken: string[] = [];
	spoken.push(...said(await collect(x.session.greet())));
	if (mode === "database up")
		spoken.push(...said(await speakIn(x.session, "I need a roofer")));
	for (const answer of answers)
		spoken.push(...said(await speakIn(x.session, answer)));
	await x.session.end("caller_hangup");
	const captured = x.spool.records.map((r) => structuredClone(r.captured));
	if (mode === "spool") await replayUp(x);
	return snapshot(x, spoken, captured);
}

async function snapshot(
	x: Harness,
	spoken: string[],
	captured: unknown[],
): Promise<FallbackRun> {
	const call = await callByProviderId(x.db, "call-1");
	const contactRows = await x.db
		.select()
		.from(contacts)
		.orderBy(asc(contacts.id));
	const taskRows = await x.db
		.select()
		.from(tasks)
		.orderBy(asc(tasks.createdAt), asc(tasks.id));
	const auditRows = await x.db
		.select()
		.from(auditEvents)
		.orderBy(asc(auditEvents.id));
	return {
		spoken,
		assistant_turns: (await rowsOf(x.db, call.id))
			.filter((r) => r.role === "assistant")
			.map((r) => r.text),
		captured,
		contacts: contactRows.map((c) => ({
			name: c.fullName,
			e164: c.phoneE164,
			raw: c.phoneRaw,
			e164_confirmed: c.phoneVerifiedAt !== null,
			raw_confirmed: c.phoneRawVerifiedAt !== null,
		})),
		tasks: taskRows.map((t) => ({
			kind: t.kind,
			status: t.status,
			title: t.title,
			body: t.body ?? "",
		})),
		audits: auditRows.map((a) => ({ action: a.action, data: a.data })),
		leads: await x.db.select().from(leads),
	};
}

/** The run with every occurrence of `word` (any case) replaced by a fixed placeholder. */
export function withWord(run: FallbackRun, word: string): unknown {
	const text = JSON.stringify(run);
	const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return JSON.parse(text.replace(new RegExp(escaped, "gi"), "<WORD>"));
}

/** Where a run holds the text of an inherited function ("function", "native code"). */
export function functionTextIn(run: FallbackRun): string[] {
	const found: string[] = [];
	const scan = (where: string, value: unknown) => {
		const text = JSON.stringify(value ?? null);
		if (/function|native code/i.test(text))
			found.push(`${where}: ${text.slice(0, 200)}`);
	};
	const all: [string, readonly unknown[]][] = [
		["spoken", run.spoken],
		["assistant turn", run.assistant_turns],
		["spool record captured", run.captured],
		["contact", run.contacts],
		["task", run.tasks],
		["audit", run.audits],
		["lead", run.leads],
	];
	for (const [where, values] of all)
		for (const [i, value] of values.entries()) scan(`${where} ${i}`, value);
	return found;
}

/** Assistant lines that read back nothing ("I have ." with nothing after "have"). */
export function emptyReadBacks(run: FallbackRun): string[] {
	return [...run.spoken, ...run.assistant_turns].filter((s) =>
		/\bI have\s*[.?,]/.test(s),
	);
}

/** Task lines that say a number was confirmed ("... the number is confirmed by the caller"). */
export function confirmedClaims(run: FallbackRun): string[] {
	return run.tasks
		.flatMap((t) => `${t.title}\n${t.body}`.split("\n"))
		.filter(
			(line) =>
				/number|phone/i.test(line) &&
				/\b(?:is|was) confirmed\b|\bconfirmed by the caller\b/i.test(line) &&
				!/\bnot confirmed\b/i.test(line),
		);
}

/** True when some contact holds a phone number of any kind. */
export const holdsAPhone = (run: FallbackRun): boolean =>
	run.contacts.some((c) => c.e164 !== null || c.raw !== null);

/** Replays `records` from a listing; nothing may fail. */
export async function replayRecords(
	x: Harness,
	records: SpoolRecord[],
): Promise<void> {
	const report = await replaySpool(new ListingSpool(records), x.services);
	expect(report.failed, "nothing failed").toEqual([]);
}
