import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { LlmClient } from "../../../src/adapters/llm/port.js";
import { ScriptedLlmClient } from "../../../src/adapters/llm/scripted.js";
import { ScriptedReplyJudge } from "../../../src/adapters/reply_judge/scripted.js";
import { FileLeadSpool } from "../../../src/adapters/spool/file_spool.js";
import { parseEmergencyLexicon } from "../../../src/domain/safety/index.js";
import {
	type BrainApp,
	type BrainAppDeps,
	buildBrainApp,
	type IdleScheduler,
} from "../../../src/http/brain/app.js";
import { createPublicToolRegistry } from "../../../src/tools/public/index.js";
import { createTestDeps, type TestDeps } from "../services/support.js";

export const BRAIN_TOKEN = "brain-token-for-tests-0123456789";
export const AUTH = { authorization: `Bearer ${BRAIN_TOKEN}` };

const lexicon = (() => {
	const parsed = parseEmergencyLexicon(
		readFileSync(
			new URL("../../../references/emergency_lexicon.yaml", import.meta.url),
			"utf8",
		),
	);
	if (!parsed.ok) throw new Error("lexicon");
	return parsed.value;
})();

/** A scheduler the test drives by hand. */
export class ManualScheduler implements IdleScheduler {
	private job: (() => Promise<void>) | undefined;
	every(_ms: number, run: () => Promise<void>): () => void {
		this.job = run;
		return () => {
			this.job = undefined;
		};
	}
	async tick(): Promise<void> {
		await this.job?.();
	}
	get isScheduled(): boolean {
		return this.job !== undefined;
	}
}

export interface BrainFixture {
	deps: TestDeps;
	app: BrainApp;
	scheduler: ManualScheduler;
	spoolDir: string;
	build(overrides?: Partial<BrainAppDeps>): BrainApp;
	close(): Promise<void>;
}

export async function createBrainFixture(
	options: {
		llm?: LlmClient | BrainAppDeps["llm"];
		limits?: BrainAppDeps["limits"];
		services?: TestDeps;
		/** The model's real timer; a test that holds the model at a gate sets it out of reach. */
		llm_timeout_ms?: number;
	} = {},
): Promise<BrainFixture> {
	const deps = options.services ?? (await createTestDeps());
	const spoolDir = await mkdtemp(join(tmpdir(), "nick-brain-spool-"));
	const scheduler = new ManualScheduler();
	const apps: FastifyInstance[] = [];
	const build = (overrides: Partial<BrainAppDeps> = {}): BrainApp => {
		const app = buildBrainApp({
			services: deps,
			llm: options.llm ?? new ScriptedLlmClient([]),
			registry: createPublicToolRegistry(),
			lexicon,
			spool: new FileLeadSpool(spoolDir),
			api_token: BRAIN_TOKEN,
			monotonic_ms: () => performance.now(),
			llm_timeout_ms: options.llm_timeout_ms ?? 2_000,
			// K-04: live calls need both a model and a reply judge.
			reply_judge: new ScriptedReplyJudge([]),
			reply_judge_timeout_ms: 1_500,
			scheduler,
			...(options.limits === undefined ? {} : { limits: options.limits }),
			...overrides,
		});
		apps.push(app);
		return app;
	};
	const app = build();
	await app.ready();
	return {
		deps,
		app,
		scheduler,
		spoolDir,
		build,
		async close() {
			for (const a of apps) await a.close();
			await rm(spoolDir, { recursive: true, force: true });
			if (options.services === undefined) await deps.close();
		},
	};
}

export type Line = Record<string, unknown> & { type: string };

export function parseNdjson(body: string): Line[] {
	return body
		.split("\n")
		.filter((l) => l !== "")
		.map((l) => JSON.parse(l) as Line);
}

export async function startCall(
	app: FastifyInstance,
	provider_call_id = "pc-1",
	extra: Record<string, unknown> = {},
) {
	const res = await app.inject({
		method: "POST",
		url: "/v1/calls",
		headers: AUTH,
		payload: {
			provider: "testvoice",
			provider_call_id,
			from_e164: "+14165550123",
			...extra,
		},
	});
	const lines = parseNdjson(res.body);
	return { res, lines, callId: String(lines[0]?.call_id ?? "") };
}

export async function countRows(
	deps: TestDeps,
	table: "calls" | "call_turns" | "audit_events",
): Promise<number> {
	const result = await deps.db.execute(
		sql.raw(`select count(*)::int as n from ${table}`),
	);
	return Number((result.rows[0] as { n: number }).n);
}
