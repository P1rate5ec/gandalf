// Wave 3, task 2a, fix round 1 (review T2A-5, T2A-8): the real entry point of `pnpm chat`
// (runChatCli) with a business configuration file of the test's own.
//
// Two seams are replaced (vi.mock): the model resolver returns a scripted model (no real model is
// started, no credential is read), and DEFAULT_BUSINESS_CONFIG_PATH names a file in a temporary
// directory. Everything else is the real code: the loader, the configuration check, the local
// database in a temporary directory, the chat itself.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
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
const { SCHEDULING_NOT_READY_LINE } = await import(
	"../../../src/services/config_audit.js"
);

const SENTINEL = "SENTINEL-4165550199";
const SCHEDULING_ON = `locale:
  timezone: America/Toronto
scheduling:
  enabled: true
  weekly:
    - { day: 1, open: '09:00', close: '17:00' }
`;

/** Four keys that are somebody's text (review T2A-11), joined at run time: none is a credential. */
const HOSTILE_KEYS = [
	"4165550199",
	["AKIA", "IOSFODNN7", "EXAMPLE"].join(""),
	`jane-doe-${SENTINEL}`,
	["sk", "live", `${SENTINEL}4eC39Hq`].join("_"),
];
const HOSTILE_KEYS_YAML = `${HOSTILE_KEYS.map((key) => `"${key}": 1`).join("\n")}\nscheduling:\n  "${HOSTILE_KEYS[1]}": 1\n`;

let root: string | undefined;
afterEach(() => {
	if (root !== undefined) rmSync(root, { recursive: true, force: true });
	root = undefined;
});

/** Runs the chat entry on `yaml`; the caller hangs up at once (the input is empty). */
async function runChat(yaml: string) {
	root = mkdtempSync(join(tmpdir(), "nick-w3-2a-chat-"));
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

describe("W3 2a: pnpm chat and the business configuration", () => {
	test("with scheduling enabled the chat warns once on stderr, with its prefix and a line break, and starts", async () => {
		const run = await runChat(SCHEDULING_ON);
		expect(run.err).toEqual([`chat: warning: ${SCHEDULING_NOT_READY_LINE}\n`]);
		expect(run.code).toBe(0);
		expect(run.out).toMatch(/call summary/i);
	});

	test("with scheduling disabled the chat starts and prints nothing on stderr", async () => {
		const run = await runChat("business:\n  name: Test Builders\n");
		expect(run.err).toEqual([]);
		expect(run.code).toBe(0);
		expect(run.out).toMatch(/call summary/i);
	});

	test("a configuration that is not valid: one line naming the file and the paths, exit 1, no database opened (T2A-8)", async () => {
		const run = await runChat(
			`scheduling:\n  enabled: ${SENTINEL}\nbogus_key: ${SENTINEL}\n`,
		);
		expect(run.err).toEqual([
			"chat: the business configuration file business.yaml is not valid, so the command did not start. Correct these settings in it: bogus_key, scheduling.enabled.\n",
		]);
		expect(run.code).toBe(1);
		expect(run.out).toBe("");
		expect(existsSync(run.data)).toBe(false);
	});

	test("unknown keys that are somebody's text are never printed as typed (T2A-11)", async () => {
		const run = await runChat(HOSTILE_KEYS_YAML);
		expect(run.err).toEqual([
			"chat: the business configuration file business.yaml is not valid, so the command did not start. Correct these settings in it: (key), scheduling.(key).\n",
		]);
		expect(run.code).toBe(1);
		expect(run.out).toBe("");
		expect(existsSync(run.data)).toBe(false);
	});

	test("a configuration file that is not YAML: one line, exit 1, the file's words never printed", async () => {
		const run = await runChat(`business:\n  name: [${SENTINEL}\n`);
		expect(run.err).toHaveLength(1);
		expect(run.err[0]).toMatch(
			/^chat: the business configuration file business\.yaml is not valid YAML \(line \d+\), so the command did not start\. Correct its syntax\.\n$/,
		);
		expect(run.code).toBe(1);
		expect(existsSync(run.data)).toBe(false);
	});
});
