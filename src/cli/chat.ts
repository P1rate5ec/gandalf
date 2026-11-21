/**
 * `pnpm chat`: a text conversation with the receptionist in the terminal, using a REAL model.
 *
 * Needs LLM_PROVIDER (and its key and LLM_MODEL); without them it says what is missing and
 * exits 1. There is no fake fallback. It always uses the on-disk local database
 * (PGLITE_DATA_DIR, default var/pglite) and ignores DATABASE_URL, so a chat can never write
 * into a real Postgres. The call is marked is_simulated. Its spool (used only when that local
 * database fails mid-chat) is a directory of its own, CHAT_SPOOL_DIR (var/spool-chat): chat
 * ignores SPOOL_DIR, never opens the brain's spool directory and takes no lock (SB-1 fix round
 * 1, review SBR-3), so it can neither write a brain's spool nor block a brain's restart.
 *
 * Commands: /dtmf <digits>, /silence, /interrupt <words the caller heard>, /transfer
 * connected|failed (answers a transfer action), /end. Plain text is caller speech.
 * Tests prove the wiring with an injected scripted model, not model quality.
 */

import { performance } from "node:perf_hooks";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { SystemClock } from "../adapters/clock/system.js";
import { RandomIdGenerator } from "../adapters/ids/random.js";
import type { LlmClient } from "../adapters/llm/port.js";
import type { ReplyJudge } from "../adapters/reply_judge/port.js";
import { FileLeadSpool } from "../adapters/spool/file_spool.js";
import type { LeadSpool } from "../adapters/spool/port.js";
import {
	type BusinessConfig,
	ConfigError,
	DEFAULT_BUSINESS_CONFIG_PATH,
} from "../config/business.js";
import { describeConfigError } from "../config/config_error.js";
import { createDatabase, migrate } from "../db/client.js";
import type { EmergencyLexicon } from "../domain/safety/index.js";
import { createCallSession } from "../receptionist/call_session.js";
import type {
	CallerInput,
	CallSession,
	OutputEvent,
	TurnMetrics,
} from "../receptionist/types.js";
import { loadCallConfig, prepareServices } from "../services/config_audit.js";
import type { ServiceDeps } from "../services/deps.js";
import { createPublicToolRegistry } from "../tools/public/index.js";
import { loadEmergencyLexicon } from "./emergency_lexicon.js";
import { describeMissing, resolveLiveModel } from "./live_model.js";
import { isDirectRun, resolveDataDir } from "./open_database.js";
import { CHAT_SPOOL_DIR } from "./spool_replay.js";

export interface ChatContext {
	services: ServiceDeps;
	llm: LlmClient;
	/** K-04: the reply judge, beside the model. */
	reply_judge: ReplyJudge;
	reply_judge_timeout_ms: number;
	input: Readable;
	stdout(text: string): void;
	stderr(text: string): void;
	/** Dim text for actions and tool names. */
	color: boolean;
	spool: LeadSpool;
	lexicon?: EmergencyLexicon;
	llm_timeout_ms?: number;
}

const DIM = "\u001b[2m";
const RESET = "\u001b[0m";
const HELP =
	"commands: /dtmf <digits>  /silence  /interrupt <words you heard>  /transfer connected|failed  /end\n";

/** Reports tool names (never arguments) to `onTool` as the model streams them. */
function observeTools(
	llm: LlmClient,
	onTool: (name: string) => void,
): LlmClient {
	return {
		stream(request, signal) {
			const inner = llm.stream(request, signal);
			return (async function* () {
				for await (const event of inner) {
					if (event.type === "tool_call") onTool(event.name);
					yield event;
				}
			})();
		},
	};
}

class Chat {
	readonly metrics: TurnMetrics[] = [];
	private unreported: { turn_id: string; text: string } | undefined;
	private awaitingTransfer = false;
	hungUp = false;
	pendingTools: string[] = [];

	constructor(
		private readonly ctx: ChatContext,
		private readonly session: CallSession,
	) {}

	private dim(text: string): void {
		this.ctx.stdout(this.ctx.color ? `${DIM}${text}${RESET}\n` : `${text}\n`);
	}

	private flushTools(): void {
		for (const name of this.pendingTools.splice(0))
			this.dim(`  [tool: ${name}]`);
	}

	async consume(events: AsyncIterable<OutputEvent>): Promise<void> {
		const said: string[] = [];
		for await (const event of events) {
			this.flushTools();
			if (event.type === "say") {
				said.push(event.text);
				this.ctx.stdout(`AI: ${event.text}\n`);
			} else if (event.type === "action") {
				this.dim(`  [action: ${event.action.kind}]`);
				if (event.action.kind === "hangup") this.hungUp = true;
				if (event.action.kind === "transfer") {
					this.awaitingTransfer = true;
					this.dim(
						"  (simulated transfer: type /transfer connected or /transfer failed)",
					);
				}
			} else {
				this.metrics.push(event.metrics);
				if (said.length > 0)
					this.unreported = { turn_id: event.turn_id, text: said.join(" ") };
			}
		}
		this.flushTools();
	}

	/** The previous turn counts as fully heard unless the caller interrupted it. */
	async reportPrevious(interruptedAfter?: string): Promise<boolean> {
		const previous = this.unreported;
		if (previous === undefined) return false;
		this.unreported = undefined;
		const result = await this.session.noteSpoken(previous.turn_id, {
			text: interruptedAfter ?? previous.text,
			was_interrupted: interruptedAfter !== undefined,
		});
		// Task 13b Part H: a refused report is shown by its code only, never the text.
		if (!result.ok) this.dim(`  (spoken report refused: ${result.code})`);
		return true;
	}

	async send(input: CallerInput): Promise<void> {
		await this.reportPrevious();
		await this.consume(this.session.handleInput(input));
	}

	async command(line: string): Promise<"end" | "continue"> {
		const [name = "", ...rest] = line.split(/\s+/);
		const argument = rest.join(" ");
		switch (name) {
			case "/end":
				return "end";
			case "/silence":
				await this.send({ kind: "silence" });
				return "continue";
			case "/dtmf":
				if (!/^[0-9*#]{1,32}$/.test(argument)) {
					this.ctx.stderr("usage: /dtmf <digits 0-9 * #>\n");
					return "continue";
				}
				await this.send({ kind: "dtmf", digits: argument });
				return "continue";
			case "/interrupt":
				if (argument === "" || !(await this.reportPrevious(argument))) {
					this.ctx.stderr(
						"usage: /interrupt <the words you heard>, after the AI has said something\n",
					);
				} else {
					this.dim(`  (interrupted after "${argument}")`);
				}
				return "continue";
			case "/transfer":
				if (
					!this.awaitingTransfer ||
					(argument !== "connected" && argument !== "failed")
				) {
					this.ctx.stderr(
						"usage: /transfer connected|failed, only after a transfer action\n",
					);
					return "continue";
				}
				this.awaitingTransfer = false;
				await this.consume(this.session.noteTransferResult(argument));
				if (argument === "connected") this.hungUp = true;
				return "continue";
			default:
				this.ctx.stderr(`unknown command ${name}\n${HELP}`);
				return "continue";
		}
	}

	async finish(): Promise<void> {
		await this.reportPrevious();
		const summary = await this.session.end(
			this.hungUp ? "assistant_hangup" : "caller_hangup",
		);
		const out = this.ctx.stdout;
		out("\n--- call summary ---\n");
		out(
			`end_reason=${summary.end_reason} turns=${summary.turn_count} leads=${summary.lead_ids.length} appointments=${summary.appointment_ids.length} tasks=${summary.task_ids.length} product_requests=${summary.product_request_ids.length} urgent=${summary.is_urgent}\n`,
		);
		out(
			"--- per-turn latency (ms): includes real model latency; no speech recognition or synthesis, so this is not what a phone caller would experience ---\n",
		);
		const fmt = (n: number | null): string => (n === null ? "-" : n.toFixed(0));
		this.metrics.forEach((m, i) => {
			out(
				`turn ${i + 1}: first_sentence=${fmt(m.first_sentence_ms)} model_first_token=${fmt(m.llm_ttft_ms)} tools=${fmt(m.tool_ms)} total=${fmt(m.total_ms)} (model calls: ${m.llm_calls})\n`,
			);
		});
	}
}

/** Runs one chat against the given services and model. Returns the process exit code. */
export async function runChat(ctx: ChatContext): Promise<number> {
	let chat: Chat | undefined;
	const llm = observeTools(ctx.llm, (name) => chat?.pendingTools.push(name));
	const session = createCallSession(
		{
			services: ctx.services,
			llm,
			registry: createPublicToolRegistry(),
			lexicon: ctx.lexicon ?? loadEmergencyLexicon(),
			spool: ctx.spool,
			monotonic_ms: () => performance.now(),
			llm_timeout_ms: ctx.llm_timeout_ms ?? 30_000,
			reply_judge: ctx.reply_judge,
			reply_judge_timeout_ms: ctx.reply_judge_timeout_ms,
		},
		{
			provider: "chat",
			provider_call_id: `chat-${ctx.services.ids.uuid()}`,
			from_e164: null,
			to_e164: null,
			is_simulated: true,
		},
	);
	chat = new Chat(ctx, session);
	ctx.stdout(`${HELP}\n`);
	await chat.consume(session.greet());
	const lines = createInterface({ input: ctx.input, crlfDelay: Infinity });
	try {
		for await (const raw of lines) {
			const line = raw.trim();
			if (line === "") continue;
			if (line.startsWith("/")) {
				if ((await chat.command(line)) === "end") break;
			} else {
				await chat.send({ kind: "speech", text: line });
			}
			if (chat.hungUp) break;
		}
	} finally {
		lines.close();
	}
	await chat.finish();
	return 0;
}

export interface ChatCliContext {
	env: Readonly<Record<string, string | undefined>>;
	input: Readable;
	stdout(text: string): void;
	stderr(text: string): void;
	color?: boolean;
}

/** Entry point: resolves the real model and the local database, then chats. Exit code 1 when no model is configured. */
export async function runChatCli(ctx: ChatCliContext): Promise<number> {
	const model = resolveLiveModel(ctx.env);
	if (!model.ok) {
		ctx.stderr(`chat: ${describeMissing(model.missing)}\n`);
		return 1;
	}
	const warn = (line: string) => ctx.stderr(`chat: warning: ${line}\n`);
	// W3 2a: the configuration is loaded before the database is opened. A local chat is warned
	// about scheduling being enabled, never refused; a configuration that cannot be loaded prints
	// its one line (the file and the failing paths, never a value) and the chat does not start.
	let checkedConfig: BusinessConfig;
	try {
		checkedConfig = loadCallConfig({
			config_path: DEFAULT_BUSINESS_CONFIG_PATH,
			serves_real_calls: false,
			warn,
		});
	} catch (error) {
		if (!(error instanceof ConfigError)) throw error;
		ctx.stderr(`chat: ${describeConfigError(error)}\n`);
		return 1;
	}
	const handle = await createDatabase({
		dataDir: resolveDataDir(ctx.env),
	});
	try {
		await migrate(handle.db);
		const services = await prepareServices({
			db: handle.db,
			clock: new SystemClock(),
			ids: new RandomIdGenerator(),
			config: checkedConfig,
			warn,
		});
		return await runChat({
			services,
			llm: model.client,
			reply_judge: model.reply_judge,
			reply_judge_timeout_ms: model.reply_judge_timeout_ms,
			input: ctx.input,
			stdout: ctx.stdout,
			stderr: ctx.stderr,
			color: ctx.color ?? false,
			spool: new FileLeadSpool(CHAT_SPOOL_DIR),
			llm_timeout_ms: model.timeout_ms,
		});
	} finally {
		await handle.close();
	}
}

if (isDirectRun(import.meta.url)) {
	process.exitCode = await runChatCli({
		env: process.env,
		input: process.stdin,
		stdout: (text) => {
			process.stdout.write(text);
		},
		stderr: (text) => {
			process.stderr.write(text);
		},
		color: process.stdout.isTTY === true,
	});
}
