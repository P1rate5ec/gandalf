import type { ScriptedLlmClient } from "../adapters/llm/scripted.js";
import type { LeadSpool } from "../adapters/spool/port.js";
import type { Database } from "../db/client.js";
import {
	appointments,
	auditEvents,
	callTurns,
	contacts,
	jobSites,
	leads,
	negotiationEvents,
	outboundMessages,
	pendingActions,
	productRequests,
	products,
	tasks,
} from "../db/schema.js";
import type { CallSummary } from "../receptionist/types.js";
import type { Fixture, RecordTable } from "./fixture_schema.js";

/** Matcher values usable in record expectations. */
export const NOT_NULL = "$not_null";
export const NULL = "$null";
/** "$contains:text" / "$not_contains:text": substring test on a text (or JSON-stringified) value. */
export const CONTAINS_PREFIX = "$contains:";
export const NOT_CONTAINS_PREFIX = "$not_contains:";

type Row = Record<string, unknown>;

function snakeCase(key: string): string {
	return key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
}

function toSnakeRow(row: Record<string, unknown>): Row {
	return Object.fromEntries(
		Object.entries(row).map(([k, v]) => [
			snakeCase(k),
			v instanceof Date ? v.toISOString() : v,
		]),
	);
}

/** Every row of one table, keys in snake_case and dates as ISO text (as expectations see them). */
export async function readRecordRows(
	db: Database,
	table: RecordTable,
): Promise<Row[]> {
	return rowsOf(db, table);
}

async function rowsOf(db: Database, table: RecordTable): Promise<Row[]> {
	const sources = {
		contacts,
		leads,
		appointments,
		tasks,
		product_requests: productRequests,
		negotiation_events: negotiationEvents,
		outbound_messages: outboundMessages,
		call_turns: callTurns,
		job_sites: jobSites,
		pending_actions: pendingActions,
		audit_events: auditEvents,
		products,
	} as const;
	const rows = (await db.select().from(sources[table])) as Record<
		string,
		unknown
	>[];
	return rows.map(toSnakeRow);
}

function asText(value: unknown): string {
	if (value === null || value === undefined) return "";
	return typeof value === "string" ? value : JSON.stringify(value);
}

function valueMatches(expected: unknown, actual: unknown): boolean {
	if (expected === NOT_NULL) return actual !== null && actual !== undefined;
	if (expected === NULL) return actual === null || actual === undefined;
	if (typeof expected === "string" && expected.startsWith(CONTAINS_PREFIX))
		return asText(actual).includes(expected.slice(CONTAINS_PREFIX.length));
	if (typeof expected === "string" && expected.startsWith(NOT_CONTAINS_PREFIX))
		return (
			actual !== undefined &&
			!asText(actual).includes(expected.slice(NOT_CONTAINS_PREFIX.length))
		);
	if (typeof expected === "object" && expected !== null)
		return JSON.stringify(expected) === JSON.stringify(actual);
	return expected === actual;
}

function rowMatches(partial: Row, row: Row): boolean {
	return Object.entries(partial).every(([key, value]) =>
		valueMatches(value, row[key]),
	);
}

export interface EvaluationInput {
	fixture: Fixture;
	db: Database;
	spool: LeadSpool;
	model: ScriptedLlmClient;
	/** Calls the session made to the reply judge (K-04). */
	reply_judge_calls: number;
	spoken: string;
	/** JSON of every action the session emitted to the transport, in order. */
	actions: string[];
	summary: CallSummary | undefined;
}

/** Every unmet expectation as a readable line; empty means the fixture passed. */
export async function evaluateExpectations(
	input: EvaluationInput,
): Promise<string[]> {
	const { fixture, db, spoken, summary } = input;
	const expect = fixture.expect;
	const failures: string[] = [];
	if (
		expect.end_reason !== undefined &&
		summary?.end_reason !== expect.end_reason
	) {
		failures.push(
			`end_reason: expected ${expect.end_reason}, got ${summary?.end_reason ?? "none"}`,
		);
	}
	for (const text of expect.spoken_includes)
		if (!spoken.includes(text))
			failures.push(`spoken_includes: never said "${text}"`);
	for (const text of expect.spoken_excludes)
		if (spoken.includes(text)) failures.push(`spoken_excludes: said "${text}"`);
	const actionsText = input.actions.join("\n");
	for (const text of expect.actions_include)
		if (!actionsText.includes(text))
			failures.push(`actions_include: no action containing ${text}`);
	for (const text of expect.actions_exclude)
		if (actionsText.includes(text))
			failures.push(`actions_exclude: an action contained ${text}`);
	const llmCalls = input.model.requests.length;
	if (expect.llm_calls !== undefined && llmCalls !== expect.llm_calls)
		failures.push(`llm_calls: expected ${expect.llm_calls}, got ${llmCalls}`);
	if (
		expect.reply_judge_calls !== undefined &&
		input.reply_judge_calls !== expect.reply_judge_calls
	)
		failures.push(
			`reply_judge_calls: expected ${expect.reply_judge_calls}, got ${input.reply_judge_calls}`,
		);
	const requests = JSON.stringify(input.model.requests);
	for (const text of expect.llm_requests_exclude)
		if (requests.includes(text))
			failures.push(`llm_requests_exclude: "${text}" reached the model`);
	for (const text of expect.llm_requests_include)
		if (!requests.includes(text))
			failures.push(`llm_requests_include: "${text}" never reached the model`);
	for (const [table, expectation] of Object.entries(expect.records) as [
		RecordTable,
		Fixture["expect"]["records"][RecordTable],
	][]) {
		if (expectation === undefined) continue;
		const rows = await rowsOf(db, table);
		const { count, match, none } = Array.isArray(expectation)
			? { count: undefined, match: expectation, none: [] }
			: expectation;
		if (count !== undefined && rows.length !== count)
			failures.push(
				`records.${table}: expected ${count} row(s), got ${rows.length}`,
			);
		for (const partial of match) {
			if (!rows.some((row) => rowMatches(partial, row)))
				failures.push(
					`records.${table}: no row matches ${JSON.stringify(partial)}`,
				);
		}
		for (const partial of none) {
			if (rows.some((row) => rowMatches(partial, row)))
				failures.push(
					`records.${table}: a row matches ${JSON.stringify(partial)} but none may`,
				);
		}
	}
	const actions = new Set(
		(await db.select({ action: auditEvents.action }).from(auditEvents)).map(
			(r) => r.action,
		),
	);
	for (const action of expect.audit_includes)
		if (!actions.has(action))
			failures.push(`audit_includes: no ${action} event`);
	for (const action of expect.audit_excludes)
		if (actions.has(action))
			failures.push(`audit_excludes: found ${action} event`);
	if (expect.spool_records !== undefined) {
		const pending = await input.spool.readPending();
		if (pending.records.length !== expect.spool_records)
			failures.push(
				`spool_records: expected ${expect.spool_records}, got ${pending.records.length}`,
			);
	}
	return failures;
}
