// Shared helpers for the card tests of the 2026-11-25 re-check (N-1, N-3, N-5, N-16). Test support
// only. Every card number is a published test number; every phone number is fictional.
import { getTableColumns, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import type { LlmEvent, LlmRequest } from "../../../src/adapters/llm/port.js";
import { type ScriptedStep, say } from "../../../src/adapters/llm/scripted.js";
import type { Database } from "../../../src/db/client.js";
import * as schema from "../../../src/db/schema.js";
import type {
	CallerInput,
	CallSession,
	OutputEvent,
} from "../../../src/receptionist/types.js";
import {
	collect,
	type Harness,
	openSession,
	said,
	turnIdOf,
} from "./support.js";

/** A published Mastercard test number: no part of it, with the extra keys used here, is a card. */
export const CARD = "5425233430109903";
/** A published Visa test number whose first ten digits are a valid Canadian-plan number. */
export const CARD_LIKE_A_PHONE = "4012888888881881";
/** A published 19-digit test number: its first 16 digits are no card. */
export const LONG_CARD = "6304939304310009610";
export const PHONE = "4165550123";
export const PHONE_SPOKEN = "416 555 0123";

/** A run this long in any place came from the card (four digits are too common to say so). */
export const LEAK = 5;

export const key = (digits: string): CallerInput => ({ kind: "dtmf", digits });
export const speak = (text: string): CallerInput => ({ kind: "speech", text });

/** Most consecutive digits of `pan` in `text`, whatever stands between them. */
export function revealed(text: string, pan: string): number {
	const digits = text.replace(/\D/g, "");
	let best = 0;
	for (let from = 0; from < pan.length; from++)
		while (
			from + best < pan.length &&
			digits.includes(pan.slice(from, from + best + 1))
		)
			best++;
	return best;
}

const IDS =
	/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b[0-9a-f]{64}\b|\d{4}-\d\d-\d\dT[\d:.]+Z/gi;

/** A value as text, without ids, hashes and times (their digits are code's own). */
export const textOf = (value: unknown): string =>
	JSON.stringify(value ?? null).replace(IDS, "");

/** Every table of the database that holds a row, as text. */
export async function tablesOf(db: Database): Promise<Map<string, string>> {
	const out = new Map<string, string>();
	for (const [name, table] of Object.entries(schema)) {
		if (!is(table, PgTable) || Object.keys(getTableColumns(table)).length === 0)
			continue;
		const rows: unknown[] = await db.select().from(table);
		if (rows.length > 0) out.set(name, textOf(rows));
	}
	return out;
}

/** The tables holding LEAK or more consecutive digits of `pan`, with how many. */
export async function tableLeaks(
	db: Database,
	pan: string,
): Promise<Record<string, number>> {
	const out: Record<string, number> = {};
	for (const [name, text] of await tablesOf(db)) {
		const digits = revealed(text, pan);
		if (digits >= LEAK) out[name] = digits;
	}
	return out;
}

/** A call with a model the test scripts one answer at a time; unscripted, it says "Okay." */
export interface CardCall {
	h: Harness;
	session: CallSession;
	logged: unknown[];
	/** The model's answer to the next request. */
	next(...events: LlmEvent[]): void;
	/** One caller input, its turn reported as heard in full; returns the words said. */
	give(input: CallerInput): Promise<string>;
	/** One caller input whose turn is never reported (the caller may not have heard it). */
	giveUnheard(input: CallerInput): Promise<OutputEvent[]>;
	/** How many requests were made so far, of the model and of the reply judge (also a model). */
	mark(): Mark;
	/** The most card digits in one request made since `mark` (tool calls and results included). */
	requestLeak(mark: Mark, pan: string): number;
	/** Places outside the model's requests where digits of `pan` are (tables, spool, log). */
	leaks(pan: string): Promise<Record<string, number>>;
	/** Closes the database, once. */
	close(): Promise<void>;
}

export interface Mark {
	model: number;
	judge: number;
}

function messagesOf(request: LlmRequest): string {
	return textOf(
		request.messages.filter(
			(m) => !(m.role === "user" && m.text.startsWith("[context")),
		),
	);
}

export async function cardCall(
	options: {
		country?: string;
		from?: string | null;
		/** Default "model"; "fallback": the model never answers and code takes the details. */
		mode?: "model" | "fallback";
		simulated?: boolean;
	} = {},
): Promise<CardCall> {
	const queue: LlmEvent[][] = [];
	const steps: ScriptedStep[] = Array.from({ length: 200 }, () => ({
		respond: () => queue.shift() ?? say("Okay."),
	}));
	const logged: unknown[] = [];
	const h = await openSession({
		from: options.from ?? null,
		steps: options.mode === "fallback" ? [] : steps,
		...(options.country === undefined
			? {}
			: { config: { locale: { default_country: options.country } } }),
		...(options.simulated === undefined
			? {}
			: { is_simulated: options.simulated }),
		judge: Array.from({ length: 200 }, () => "unclear" as const),
		logger: { warn: (fields, message) => logged.push({ fields, message }) },
	});
	const { session } = h;
	let closed = false;
	const call: CardCall = {
		h,
		session,
		logged,
		next: (...events) => {
			queue.push(events);
		},
		async give(input) {
			const events = await collect(session.handleInput(input));
			const words = said(events).join(" ");
			if (words !== "")
				await session.noteSpoken(turnIdOf(events), {
					text: words,
					was_interrupted: false,
				});
			return words;
		},
		giveUnheard: (input) => collect(session.handleInput(input)),
		mark: () => ({
			model: h.scripted.requests.length,
			judge: h.judge.requests.length,
		}),
		async close() {
			if (closed) return;
			closed = true;
			h.outage.goUp();
			await h.close();
		},
		requestLeak: (mark, pan) =>
			Math.max(
				0,
				...h.scripted.requests
					.slice(mark.model)
					.map((request) => revealed(messagesOf(request), pan)),
				...h.judge.requests
					.slice(mark.judge)
					.map((request) => revealed(textOf(request), pan)),
			),
		async leaks(pan) {
			const out = await tableLeaks(h.db, pan);
			// A card keyed digit by digit: the caller's rows read one after the other.
			const rows = (await h.db.select().from(schema.callTurns))
				.filter((t) => t.role === "caller")
				.sort((a, b) => a.seq - b.seq);
			const joined = revealed(rows.map((t) => t.text).join(" "), pan);
			if (joined >= LEAK) out.caller_turns_joined = joined;
			const spool = revealed(textOf(h.spool.records), pan);
			if (spool >= LEAK) out.spool = spool;
			const log = revealed(textOf(logged), pan);
			if (log >= LEAK) out.log = log;
			return out;
		},
	};
	await collect(session.greet());
	if (options.mode === "fallback") {
		await call.give(speak("I need a deck"));
		await call.give(speak("Sam Fictional"));
	}
	return call;
}

let toolCalls = 0;
/** A number as letters: an id's own digits must not read as a card's in a request. */
const letters = (n: number) =>
	String(n).replace(/\d/g, (d) => "abcdefghij"[Number(d)] ?? "");
/** The model saves caller details. */
export function saves(args: Record<string, unknown>): LlmEvent {
	toolCalls++;
	return {
		type: "tool_call",
		id: `save-${letters(toolCalls)}`,
		name: "save_caller_details",
		arguments: args,
	};
}

/** The phone columns of every contact, and whether each number is confirmed. */
export async function phones(db: Database) {
	return (await db.select().from(schema.contacts)).map((c) => ({
		raw: c.phoneRaw,
		raw_confirmed: c.phoneRawVerifiedAt !== null,
		e164: c.phoneE164,
		confirmed: c.phoneVerifiedAt !== null,
	}));
}

export const actionsOf = (db: Database) =>
	db.select().from(schema.pendingActions);
