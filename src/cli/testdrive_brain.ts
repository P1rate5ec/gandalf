/**
 * The brain of `pnpm testdrive`: the same brain API, session, tools and model adapter as
 * `pnpm brain`, over the FICTIONAL business in testdrive/ and the test drive's own database.
 * Two things differ from the shipped command: where the business facts come from, and one
 * warm-up request before it takes calls (the provider compiles a tool schema on its first use,
 * which can outlast a phone turn's time limit; the result is cached for a day).
 */
import { performance } from "node:perf_hooks";
import { SystemClock } from "../adapters/clock/system.js";
import { RandomIdGenerator } from "../adapters/ids/random.js";
import { type LlmClient, LlmError } from "../adapters/llm/port.js";
import { createLogger } from "../adapters/logging/logger.js";
import type { ReplyJudge } from "../adapters/reply_judge/port.js";
import { FileLeadSpool } from "../adapters/spool/file_spool.js";
import type { BusinessConfig } from "../config/business.js";
import { loadEnv } from "../config/env.js";
import { buildBrainApp } from "../http/brain/app.js";
import { buildSystemPrompt } from "../receptionist/prompt.js";
import { listProductRows } from "../services/inspection.js";
import { liveRequestsOf } from "../services/live_requests.js";
import { fixtureSchema } from "../simulator/fixture_schema.js";
import { seedFixture } from "../simulator/seed.js";
import { createPublicToolRegistry } from "../tools/public/index.js";
import type { ToolRegistry } from "../tools/registry.js";
import { loadEmergencyLexicon } from "./emergency_lexicon.js";
import { describeMissing, resolveLiveModel } from "./live_model.js";
import { isDirectRun, openDatabase } from "./open_database.js";
import { runCli } from "./run_cli.js";
import { closeAfterFailedStart } from "./server_start.js";
import {
	loadTestdriveBusiness,
	loadTestdriveNegotiation,
	loadTestdriveProducts,
	testdriveRefusal,
} from "./testdrive_business.js";

/** The provider's own compile limit for a tool schema. */
export const WARM_UP_TIMEOUT_MS = 180_000;

const FINAL_REASONS: ReadonlySet<string> = new Set([
	"authentication",
	"permission",
	"bad_request",
	"not_found",
]);

export type WarmUp =
	| { ok: true; ms: number; judge_ms: number; judge_failed: boolean }
	| { ok: false; reason: string };

/** One real request in the shape of a call's first turn, then one judgement. Never throws. */
export async function warmUp(
	config: BusinessConfig,
	registry: Pick<ToolRegistry, "specs">,
	llm: LlmClient,
	judge: ReplyJudge,
	now: () => number = () => performance.now(),
): Promise<WarmUp> {
	const signal = AbortSignal.timeout(WARM_UP_TIMEOUT_MS);
	const began = now();
	try {
		for await (const event of llm.stream(
			{
				system: buildSystemPrompt(config, { has_caller_id: true }),
				messages: [{ role: "user", text: "Hello, what areas do you serve?" }],
				tools: registry.specs(),
				max_output_tokens: 200,
			},
			signal,
		)) {
			if (event.type === "done") break;
		}
	} catch (error) {
		// Fixed words only: never provider text, never a key.
		return {
			ok: false,
			reason:
				error instanceof LlmError
					? (error.detail ?? error.kind)
					: "unusable_response",
		};
	}
	const ms = now() - began;
	const judging = now();
	const judged = await judge.judge(
		{ read_back: "I have Dana Cole. Is that right?", reply: "Yes please." },
		AbortSignal.timeout(WARM_UP_TIMEOUT_MS),
	);
	return {
		ok: true,
		ms,
		judge_ms: now() - judging,
		judge_failed: judged.failed,
	};
}

async function main(): Promise<void> {
	const refusal = testdriveRefusal(process.env);
	const env = loadEnv(process.env, { required: ["BRAIN_API_TOKEN"] });
	const live = resolveLiveModel(process.env);
	if (refusal !== undefined || !live.ok) {
		process.stderr.write(
			`testdrive brain: ${refusal ?? (live.ok ? "" : describeMissing(live.missing))}\n`,
		);
		process.exitCode = 1;
		return;
	}
	const config = loadTestdriveBusiness();
	const registry = createPublicToolRegistry();
	const slow = resolveLiveModel({
		...process.env,
		LLM_TIMEOUT_MS: String(WARM_UP_TIMEOUT_MS),
		REPLY_JUDGE_TIMEOUT_MS: "60000",
	});
	if (!slow.ok) throw new Error("live model");
	let warmed = await warmUp(config, registry, slow.client, slow.reply_judge);
	// A busy provider gets two more tries; a refused key or request does not.
	for (
		let i = 0;
		i < 2 && !warmed.ok && !FINAL_REASONS.has(warmed.reason);
		i++
	) {
		await new Promise((resolve) => setTimeout(resolve, 3_000));
		warmed = await warmUp(config, registry, slow.client, slow.reply_judge);
	}
	if (!warmed.ok) {
		process.stderr.write(
			`testdrive brain: the model did not answer the warm-up (${warmed.reason}); not taking calls.\n`,
		);
		process.exitCode = 1;
		return;
	}
	process.stdout.write(
		`testdrive brain: model ready (first request ${(warmed.ms / 1000).toFixed(1)} s, reply check ${(warmed.judge_ms / 1000).toFixed(1)} s${warmed.judge_failed ? ", reply check FAILED" : ""})\n`,
	);
	const logger = createLogger({ level: env.LOG_LEVEL });
	const handle = await openDatabase(process.env, { logger });
	let app: ReturnType<typeof buildBrainApp> | undefined;
	try {
		const services = {
			db: handle.db,
			clock: new SystemClock(),
			ids: new RandomIdGenerator(),
			config,
		};
		if ((await listProductRows(services)).length === 0)
			await seedFixture(
				handle.db,
				services.clock,
				services.ids,
				fixtureSchema.shape.setup.parse({
					products: loadTestdriveProducts(),
					negotiation_policy: loadTestdriveNegotiation(),
				}),
			);
		const started = buildBrainApp({
			services,
			// D-165: the owner can watch and take over the test phone's call from his phone.
			live_requests: liveRequestsOf(services),
			llm: live.client,
			registry,
			lexicon: loadEmergencyLexicon(),
			spool: new FileLeadSpool(process.env.SPOOL_DIR || "var/testdrive/spool"),
			api_token: env.BRAIN_API_TOKEN,
			site_token: env.BRAIN_SITE_TOKEN,
			logger,
			monotonic_ms: () => performance.now(),
			llm_timeout_ms: env.LLM_TIMEOUT_MS,
			model_failures_tolerated: 3,
			reply_judge: live.reply_judge,
			reply_judge_timeout_ms: env.REPLY_JUDGE_TIMEOUT_MS,
		});
		app = started;
		let stopping = false;
		for (const signal of ["SIGINT", "SIGTERM"] as const)
			process.on(signal, () => {
				if (stopping) return;
				stopping = true;
				void started
					.close()
					.then(() => handle.close())
					.then(() => process.exit(0));
			});
		await started.listen({ host: "127.0.0.1", port: env.BRAIN_PORT });
		process.stdout.write("testdrive brain: taking calls\n");
	} catch (error) {
		await closeAfterFailedStart(app, handle);
		throw error;
	}
}

if (isDirectRun(import.meta.url)) await runCli("testdrive brain", main);
