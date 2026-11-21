// Wave 3 task 3a, carried from the task 2a review (T2A-5, mutation R8): the chat prepares its
// services AFTER `migrate`. Until task 3a no file could coerce a value, so a chat that audited
// before migrating touched no table and passed. With the first real coercion (the old
// self-service value) the start-up audit writes a row: on a NEW database that row has a table to
// go to only after the migration.
//
// The real entry point of `pnpm chat` (runChatCli) with a business file of the test's own and a
// new local database in a temporary directory. Two seams are replaced, as in
// w3_chat_start.test.ts: the model resolver and DEFAULT_BUSINESS_CONFIG_PATH.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test, vi } from "vitest";
import { capture } from "./support.js";

const state = vi.hoisted(() => ({ configPath: "" }));

vi.mock("../../../src/cli/live_model.js", async (original) => {
	const real =
		await original<typeof import("../../../src/cli/live_model.js")>();
	const { ScriptedLlmClient } = await import(
		"../../../src/adapters/llm/scripted.js"
	);
	const { ScriptedReplyJudge } = await import(
		"../../../src/adapters/reply_judge/scripted.js"
	);
	return {
		...real,
		resolveLiveModel: () => ({
			ok: true as const,
			client: new ScriptedLlmClient([]),
			provider: "scripted-for-this-test",
			timeout_ms: 2_000,
			reply_judge: new ScriptedReplyJudge([]),
			reply_judge_timeout_ms: 1_500,
		}),
	};
});

vi.mock("../../../src/config/business.js", async (original) => {
	const real =
		await original<typeof import("../../../src/config/business.js")>();
	return {
		...real,
		get DEFAULT_BUSINESS_CONFIG_PATH() {
			return state.configPath;
		},
	};
});

const { runChatCli } = await import("../../../src/cli/chat.js");
const { createDatabase } = await import("../../../src/db/client.js");
const { auditEvents } = await import("../../../src/db/schema.js");

const ACTION = "config_value_coerced";
const PATH = "scheduling.self_service_changes";
const OLD_VALUE = "scheduling:\n  self_service_changes: caller_id_match\n";
const NOTE = { path: PATH, from: "caller_id_match", to: "owner_task_only" };

let root: string | undefined;
afterEach(() => {
	if (root !== undefined) rmSync(root, { recursive: true, force: true });
	root = undefined;
});

/** Runs the chat entry on `yaml` and the database directory of this test; the caller hangs up at once. */
async function runChat(yaml: string) {
	root ??= mkdtempSync(join(tmpdir(), "nick-w3-3a-chat-"));
	state.configPath = join(root, "business.yaml");
	writeFileSync(state.configPath, yaml);
	const data = join(root, "pglite");
	const c = capture();
	const code = await runChatCli({
		env: { PGLITE_DATA_DIR: data },
		input: Readable.from([]),
		...c.io,
	});
	return { code, out: c.out.join(""), err: c.err, data };
}

/** The coercion rows the chat left in its database, read after the chat closed it. */
async function coercionRows(dataDir: string) {
	const handle = await createDatabase({ dataDir });
	try {
		const rows = await handle.db
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.action, ACTION));
		return rows.map((row) => row.data);
	} finally {
		await handle.close();
	}
}

describe("W3 3a (T2A-5, R8): pnpm chat with a coerced value", () => {
	// Kills: `prepareServices` called before `migrate` (the audit row has no table on a new
	// database and the chat does not start); a chat that skips the audit.
	test("on a NEW database the chat migrates first, records the coercion, warns once and starts", async () => {
		const run = await runChat(OLD_VALUE);
		expect(run.code).toBe(0);
		expect(run.out).toMatch(/call summary/i);
		expect(run.err).toHaveLength(1);
		expect(run.err[0]).toMatch(/^chat: warning: .*\n$/);
		expect(run.err[0]).toContain(PATH);
		expect(run.err[0]).toContain(ACTION);
		expect(run.err[0]).not.toContain("caller_id_match");
		expect(existsSync(run.data)).toBe(true);
		expect(await coercionRows(run.data)).toEqual([NOTE]);
	});

	// Kills: a row at every start of the chat on the same database (T2A-7), and a warning that
	// stops with the row.
	test("a second chat on the same database writes no second row and warns again", async () => {
		await runChat(OLD_VALUE);
		const again = await runChat(OLD_VALUE);
		expect(again.code).toBe(0);
		expect(again.err).toHaveLength(1);
		expect(again.err[0]).toContain(PATH);
		expect(await coercionRows(again.data)).toEqual([NOTE]);
	});

	// Kills: a note or a warning for the value that needs no replacing.
	test("with owner_task_only in the file the chat starts with no warning and no row", async () => {
		const run = await runChat(
			"scheduling:\n  self_service_changes: owner_task_only\n",
		);
		expect(run.code).toBe(0);
		expect(run.err).toEqual([]);
		expect(await coercionRows(run.data)).toEqual([]);
	});

	// Kills: an unreadable value coerced quietly at start-up instead of refused.
	test("another value stops the chat with the one line naming the setting, and no database is opened", async () => {
		const run = await runChat("scheduling:\n  self_service_changes: anyone\n");
		expect(run.code).toBe(1);
		expect(run.err).toEqual([
			`chat: the business configuration file business.yaml is not valid, so the command did not start. Correct these settings in it: ${PATH}.\n`,
		]);
		expect(existsSync(run.data)).toBe(false);
	});
});
