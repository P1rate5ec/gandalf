// `pnpm voice:loop` in process against a REAL brain app (buildBrainApp, scripted model, embedded
// database, loopback port 0) for the tests of a whole run: the brain's limits are whatever the
// business configuration given says (none given: the defaults), and time is a stepping clock.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import {
	runVoiceLoopCli,
	TOKEN_VARIABLE,
	type VoiceLoopContext,
} from "../../../src/cli/voice_loop.js";
import { calls } from "../../../src/db/schema.js";
import { capture } from "../cli/support.js";
import {
	BRAIN_TOKEN,
	type BrainFixture,
	createBrainFixture,
} from "../http/brain_support.js";
import {
	auditActions,
	createTestDeps,
	type TestDeps,
} from "../services/support.js";
import { JUDGE_STEPS, modelSource } from "./scripted_brain.js";
import { CA, listenOn } from "./support.js";

export interface RunBrain {
	base: string;
	deps: TestDeps;
	/** provider_call_id and stored caller id of every call the brain holds, in start order. */
	stored(): Promise<{ id: string; from: string | null }[]>;
	audits(): Promise<string[]>;
	close(): Promise<void>;
}

/**
 * A brain for whole runs. `limits` goes into the business configuration as given: omitted, the
 * brain runs at its DEFAULT limits. The reply judge answers `passes` passes over the scripts.
 */
export async function runBrain(
	options: { limits?: Record<string, number>; passes?: number } = {},
): Promise<RunBrain> {
	const deps = await createTestDeps(
		options.limits === undefined ? CA : { ...CA, limits: options.limits },
	);
	const fx: BrainFixture = await createBrainFixture({
		llm: modelSource().source,
		services: deps,
	});
	const app = fx.build({
		reply_judge: new ScriptedReplyJudge(
			Array.from({ length: options.passes ?? 1 }, () => JUDGE_STEPS).flat(),
		),
	});
	return {
		base: await listenOn(app),
		deps,
		async stored() {
			const rows = await deps.db
				.select({ id: calls.providerCallId, from: calls.fromE164 })
				.from(calls)
				.orderBy(calls.startedAt, calls.providerCallId);
			return rows;
		},
		audits: () => auditActions(deps.db),
		async close() {
			await fx.close();
			await deps.close();
		},
	};
}

/** Runs the command with the brain's token, a fixed date and a clock that steps 10 ms a read. */
export async function runCli(argv: string[], run_id = "t1") {
	const cap = capture();
	let now = 0;
	const ctx: VoiceLoopContext = {
		argv,
		env: { [TOKEN_VARIABLE]: BRAIN_TOKEN },
		...cap.io,
		now: () => new Date("2026-11-21T10:00:00.000Z"),
		monotonic_ms: () => (now += 10),
		run_id,
	};
	const code = await runVoiceLoopCli(ctx);
	return { code, out: cap.out.join(""), err: cap.err.join("") };
}

/** The checks of a printed table that did not hold: `[result, name]` for all but PASS and NOT_JUDGED. */
export function notHolding(out: string): [string, string][] {
	return [...out.matchAll(/^(FAIL|NO_DATA) +([a-z0-9_]+):/gm)].map((m) => [
		m[1] as string,
		m[2] as string,
	]);
}

/** The arguments of the first `pnpm voice:loop` command in the runbook's "Run it" section. */
export async function runbookCommand(base: string): Promise<string[]> {
	const runbook = await readFile(
		fileURLToPath(
			new URL("../../../docs/runbooks/voice_loop.md", import.meta.url),
		),
		"utf8",
	);
	const section = runbook.slice(runbook.indexOf("\n## Run it\n"));
	const line = /^BRAIN_API_TOKEN=\.\.\. pnpm voice:loop (.+)$/m.exec(section);
	if (line === null) throw new Error("the runbook's command was not found");
	const argv = (line[1] as string).split(" ");
	const at = argv.indexOf("--base-url");
	if (at < 0) throw new Error("the runbook's command has no --base-url");
	argv[at + 1] = base;
	return argv;
}
