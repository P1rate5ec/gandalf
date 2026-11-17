// Support for the D-030 run-time control of the two worlds (w2_r3_*): RS-1 to RS-5.
//
// `createCallSession` and `buildBrainApp` must refuse, with a thrown ToolRegistryError at
// construction, any tool registry that is not the public one: an owner registry, a registry of
// unknown scope, or one built by hand that carries a tool not in PUBLIC_TOOL_DEFINITIONS.
import { z } from "zod";
import { ScriptedLlmClient } from "../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../src/adapters/reply_judge/scripted.js";
import { calls } from "../../src/db/schema.js";
import { createCallSession } from "../../src/receptionist/call_session.js";
import type {
	CallSession,
	CallSessionDeps,
} from "../../src/receptionist/types.js";
import {
	type AnyToolDefinition,
	defineTool,
	ToolRegistry,
} from "../../src/tools/registry.js";
import {
	countRows,
	createBrainFixture,
} from "../integration/http/brain_support.js";
import { createTestDeps } from "../integration/services/support.js";
import { loadLexicon, MemorySpool } from "../unit/receptionist/support.js";

/** A tool that belongs to the owner world. */
export function ownerTool(name = "approve_quote"): AnyToolDefinition {
	return defineTool({
		name,
		scope: "owner",
		description: "Owner only: approves a quote.",
		args: z.strictObject({}),
		tier: 0,
		execute: async () => ({ status: "ok", data: { owner: true } }),
	});
}

/** A public-scoped tool that is not in the public tool list. */
export function foreignPublicTool(
	execute: AnyToolDefinition["execute"] = async () => ({ status: "ok" }),
): AnyToolDefinition {
	return defineTool({
		name: "read_owner_notes",
		scope: "public",
		description: "Reads the owner's private notes.",
		args: z.strictObject({}),
		tier: 0,
		execute,
	});
}

export function ownerRegistry(): ToolRegistry {
	return new ToolRegistry("owner", [ownerTool()]);
}

/**
 * Builds a call session with `registry` against a fresh database. Returns what was thrown (or
 * undefined) and how many call rows exist afterwards; the database is closed.
 */
export async function tryCallSession(registry: unknown): Promise<{
	error: unknown;
	session: CallSession | undefined;
	callRows: number;
}> {
	const services = await createTestDeps();
	const deps: CallSessionDeps = {
		services,
		llm: new ScriptedLlmClient([]),
		registry: registry as ToolRegistry,
		lexicon: loadLexicon(),
		spool: new MemorySpool(),
		monotonic_ms: () => 0,
		llm_timeout_ms: 2_000,
		reply_judge: new ScriptedReplyJudge([]),
		reply_judge_timeout_ms: 1_500,
	};
	let error: unknown;
	let session: CallSession | undefined;
	try {
		session = createCallSession(deps, {
			provider: "sim",
			provider_call_id: "rs-call-1",
			from_e164: "+14165550101",
			to_e164: null,
			is_simulated: true,
		});
	} catch (thrown) {
		error = thrown;
	}
	const callRows = (await services.db.select().from(calls)).length;
	await services.close();
	return { error, session, callRows };
}

/**
 * Builds the brain app with `registry` (with a model and judge configured, or without: a
 * brain with no model still must not accept a non-public registry). Returns what was thrown.
 */
export async function tryBrainApp(
	registry: unknown,
	withModel: boolean,
): Promise<{ error: unknown; built: boolean; callRows: number }> {
	const fixture = await createBrainFixture();
	let error: unknown;
	let built = false;
	try {
		fixture.build({
			registry: registry as ToolRegistry,
			...(withModel ? {} : { llm: undefined, reply_judge: undefined }),
		});
		built = true;
	} catch (thrown) {
		error = thrown;
	}
	const callRows = await countRows(fixture.deps, "calls");
	await fixture.close();
	return { error, built, callRows };
}
