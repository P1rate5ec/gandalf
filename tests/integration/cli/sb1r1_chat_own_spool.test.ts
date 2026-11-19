// Sweep SB-1, fix round 1, B3 (review SBR-3): `pnpm chat` never opens the brain's spool directory.
// Chat is a developer's simulated call (its records are marked simulated); it writes to a spool
// directory of its own (CHAT_SPOOL_DIR, beside the default spool directory), ignores SPOOL_DIR,
// and takes no lock, so a chat can neither write a brain's spool nor block a brain's restart.
//
// The entry point runs for real with SPOOL_DIR set to a directory X and its own local database
// directory; only two seams are replaced (vi.mock): the model resolver returns a scripted model
// (no real model is started, no credential is read), and the spool adapter's class records the
// directory each spool is made for (it is otherwise the real adapter).
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, test, vi } from "vitest";

const seen = vi.hoisted(() => ({ spoolDirs: [] as string[] }));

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

vi.mock("../../../src/adapters/spool/file_spool.js", async (original) => {
	const real =
		await original<
			typeof import("../../../src/adapters/spool/file_spool.js")
		>();
	class RecordingSpool extends real.FileLeadSpool {
		constructor(directory: string) {
			super(directory);
			seen.spoolDirs.push(directory);
		}
	}
	return { ...real, FileLeadSpool: RecordingSpool };
});

const { runChatCli } = await import("../../../src/cli/chat.js");
const { CHAT_SPOOL_DIR, DEFAULT_SPOOL_DIR } = await import(
	"../../../src/cli/spool_replay.js"
);

let root: string | undefined;
afterEach(() => {
	seen.spoolDirs.length = 0;
	if (root !== undefined) rmSync(root, { recursive: true, force: true });
	root = undefined;
});

describe("SB-1 r1 B3 pnpm chat has a spool directory of its own", () => {
	test("SB-1 r1 B3 with SPOOL_DIR set to X, chat's spool is not X (it is the chat spool directory) and nothing is created or written in X", async () => {
		root = mkdtempSync(join(tmpdir(), "sb1r1-chat-"));
		const brainSpool = join(root, "brain-spool");
		mkdirSync(brainSpool);
		const out: string[] = [];
		const code = await runChatCli({
			env: {
				SPOOL_DIR: brainSpool,
				PGLITE_DATA_DIR: join(root, "pglite"),
			},
			input: Readable.from(["/end\n"]),
			stdout: (text) => {
				out.push(text);
			},
			stderr: () => {},
		});
		expect(code).toBe(0);
		expect(out.join("")).toMatch(/call summary/);
		expect(seen.spoolDirs).toEqual([CHAT_SPOOL_DIR]);
		expect(seen.spoolDirs).not.toContain(brainSpool);
		expect(readdirSync(brainSpool)).toEqual([]);
	});

	test("SB-1 r1 B3 the chat spool directory is a fixed one beside the default spool directory, named for chat, never the brain's", () => {
		expect(CHAT_SPOOL_DIR).not.toBe(DEFAULT_SPOOL_DIR);
		expect(CHAT_SPOOL_DIR).toBe("var/spool-chat");
		expect(DEFAULT_SPOOL_DIR).toBe("var/spool");
	});
});
