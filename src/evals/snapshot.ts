import type { BusinessConfig } from "../config/business.js";
import type { Database } from "../db/client.js";
import { toolInvocations } from "../db/schema.js";
import { readRecordRows } from "../simulator/expectations.js";
import { RECORD_TABLES } from "../simulator/fixture_schema.js";
import type { RunInspection } from "../simulator/runner.js";
import type { RunSnapshot } from "./hard_rules.js";
import type { TappedLlmClient } from "./tapped_llm_client.js";

/** Reads everything the hard rules need from a finished run, before its database closes. */
export async function takeSnapshot(
	view: RunInspection,
	context: {
		model: TappedLlmClient;
		config: BusinessConfig;
		seeded_products: RunSnapshot["seeded_products"];
		input_watermarks: readonly number[];
	},
): Promise<RunSnapshot> {
	const rows: RunSnapshot["rows"] = {};
	for (const table of RECORD_TABLES)
		rows[table] = await readRecordRows(view.db, table);
	const invocations = await view.db.select().from(toolInvocations);
	return {
		rows,
		tool_invocations: invocations.map((r) => ({
			tool_name: r.toolName,
			status: r.status,
			result: r.result,
		})),
		model_requests: context.model.requests,
		model_text: context.model.texts,
		spoken: view.spoken,
		caller_lines: view.transcript
			.filter((l) => l.who === "caller")
			.map((l) => l.text),
		actions: view.actions,
		config: context.config,
		seeded_products: context.seeded_products,
		input_watermarks: context.input_watermarks,
	};
}

/** The highest audit-event id so far (0 before any): where a caller input falls in the trail. */
export async function auditWatermark(db: Database): Promise<number> {
	let highest = 0;
	for (const row of await readRecordRows(db, "audit_events"))
		highest = Math.max(highest, Number(row.id));
	return highest;
}
