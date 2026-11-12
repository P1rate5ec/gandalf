import type { ScriptedLlmClient } from "../adapters/llm/scripted.js";
import type { LeadSpool } from "../adapters/spool/port.js";
import type { Database } from "../db/client.js";
import {
	appointments,
	auditEvents,
	contacts,
	leads,
	negotiationEvents,
	outboundMessages,
	productRequests,
	tasks,
} from "../db/schema.js";
import type { CallSummary } from "../receptionist/types.js";
import type { Fixture, RecordTable } from "./fixture_schema.js";

/** Matcher values usable in record expectations. */
export const NOT_NULL = "$not_null";
export const NULL = "$null";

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

async function rowsOf(db: Database, table: RecordTable): Promise<Row[]> {
	const sources = {
		contacts,
		leads,
		appointments,
		tasks,
		product_requests: productRequests,
		negotiation_events: negotiationEvents,
		outbound_messages: outboundMessages,
	} as const;
	const rows = (await db.select().from(sources[table])) as Record<
		string,
		unknown
	>[];
	return rows.map(toSnakeRow);
}

function valueMatches(expected: unknown, actual: unknown): boolean {
	if (expected === NOT_NULL) return actual !== null && actual !== undefined;
	if (expected === NULL) return actual === null || actual === undefined;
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
	spoken: string;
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
	const llmCalls = input.model.requests.length;
	if (expect.llm_calls !== undefined && llmCalls !== expect.llm_calls)
		failures.push(`llm_calls: expected ${expect.llm_calls}, got ${llmCalls}`);
	const requests = JSON.stringify(input.model.requests);
	for (const text of expect.llm_requests_exclude)
		if (requests.includes(text))
			failures.push(`llm_requests_exclude: "${text}" reached the model`);
	for (const [table, expectation] of Object.entries(expect.records) as [
		RecordTable,
		Fixture["expect"]["records"][RecordTable],
	][]) {
		if (expectation === undefined) continue;
		const rows = await rowsOf(db, table);
		const { count, match } = Array.isArray(expectation)
			? { count: undefined, match: expectation }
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
