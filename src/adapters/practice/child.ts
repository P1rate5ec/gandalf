import { join } from "node:path";
import { runProcess } from "../computer/process_runner.js";
import type {
	PracticeRequest,
	PracticeResult,
	PracticeRunner,
	PracticeTranscript,
} from "./port.js";

/**
 * `pnpm practice` as a child process. The owner's process imports neither the receptionist nor
 * the evaluation harness, and the child gets an environment written here: no database, no
 * token, and the model's own settings only for a run on a real model.
 */

const TIMEOUT_MS = 20 * 60_000;
/** The settings a real run reads, by name. */
const MODEL_SETTINGS =
	/^(ANTHROPIC_API_KEY|LLM_[A-Z_]+|LOCAL_MODEL_[A-Z_]+|REPLY_JUDGE_[A-Z_]+|EVAL_[A-Z_]+)$/;

type Output = Pick<
	PracticeResult,
	"page" | "calls" | "wrong" | "missing" | "file" | "transcripts"
>;

const MAX_CALLS = 40;
const MAX_LINES = 80;
const MAX_TEXT = 2000;
const WHO = new Set(["caller", "receptionist", "event"]);

/** The child's transcripts, checked line by line and capped; anything else in them is dropped. */
export function transcriptsOf(value: unknown): PracticeTranscript[] {
	if (!Array.isArray(value)) return [];
	const out: PracticeTranscript[] = [];
	for (const one of value.slice(0, MAX_CALLS)) {
		if (one === null || typeof one !== "object") continue;
		const { name, question, lines } = one as Record<string, unknown>;
		if (typeof name !== "string" || typeof question !== "string") continue;
		if (!Array.isArray(lines)) continue;
		const kept: PracticeTranscript["lines"][number][] = [];
		for (const line of lines.slice(0, MAX_LINES)) {
			if (line === null || typeof line !== "object") continue;
			const { who, text } = line as Record<string, unknown>;
			if (typeof who !== "string" || !WHO.has(who) || typeof text !== "string")
				continue;
			kept.push({
				who: who as "caller" | "receptionist" | "event",
				text: text.slice(0, MAX_TEXT),
			});
		}
		out.push({
			name: name.slice(0, 80),
			question: question.slice(0, 300),
			lines: kept,
		});
	}
	return out;
}

function parseOutput(text: string): Output | undefined {
	let value: Partial<Record<string, unknown>>;
	try {
		value = JSON.parse(text) as typeof value;
	} catch {
		return undefined;
	}
	const { page, calls, wrong, missing, file, transcripts } = value ?? {};
	return typeof page === "string" &&
		typeof file === "string" &&
		typeof calls === "number" &&
		typeof wrong === "number" &&
		typeof missing === "number"
		? {
				page,
				calls,
				wrong,
				missing,
				file,
				transcripts: transcriptsOf(transcripts),
			}
		: undefined;
}

export interface ChildPracticeOptions {
	readonly repo: string;
	readonly business_file: string;
	readonly env: Readonly<Record<string, string | undefined>>;
	/** Tests only: the process to run instead. */
	readonly command?: readonly [string, ...string[]];
}

export function practiceEnvironment(
	env: Readonly<Record<string, string | undefined>>,
	real_model: boolean,
): Record<string, string> {
	const out: Record<string, string> = {
		PATH: env.PATH ?? "/usr/bin:/bin",
		HOME: env.HOME ?? "/",
		TMPDIR: env.TMPDIR ?? "/tmp",
	};
	if (real_model)
		for (const [name, value] of Object.entries(env))
			if (value !== undefined && MODEL_SETTINGS.test(name)) out[name] = value;
	return out;
}

export class ChildPractice implements PracticeRunner {
	constructor(private readonly o: ChildPracticeOptions) {}

	get real_off(): string | undefined {
		const missing = [
			"ANTHROPIC_API_KEY",
			"LLM_MODEL",
			"EVAL_CALLER_PROVIDER",
			"EVAL_JUDGE_PROVIDER",
		].filter((name) => (this.o.env[name] ?? "") === "");
		return missing.length === 0
			? undefined
			: `not set in the environment: ${missing.join(", ")}`;
	}

	async run(
		request: PracticeRequest,
		signal: AbortSignal,
	): Promise<PracticeResult> {
		const [file, ...first] = this.o.command ?? [
			process.execPath,
			join(this.o.repo, "node_modules/tsx/dist/cli.mjs"),
			join(this.o.repo, "src/cli/practice.ts"),
		];
		const done = await runProcess(
			{
				file,
				args: [
					...first,
					"--json",
					"--business",
					this.o.business_file,
					"--out",
					join(this.o.repo, "var/practice"),
					...request.only.flatMap((name) => ["--only", name]),
					...(request.real_model
						? ["--real", "--max-usd", String(request.max_usd)]
						: []),
				],
				cwd: this.o.repo,
				env: practiceEnvironment(this.o.env, request.real_model),
				timeout_ms: TIMEOUT_MS,
			},
			signal,
		);
		const failed = (code: string, page: string): PracticeResult => ({
			ok: false,
			code,
			page,
			calls: 0,
			wrong: 0,
			missing: 0,
			file: null,
		});
		if (done.timed_out) return failed("timed_out", "");
		if (done.stopped) return failed("stopped", "");
		const parsed = parseOutput(done.stdout);
		if (parsed === undefined)
			return done.exit_code === 3
				? failed("real_model_off", done.stderr.slice(0, 2000))
				: failed("failed", "");
		return {
			ok: true,
			...(done.exit_code === 4 ? { code: "stopped_at_cap" } : {}),
			...parsed,
		};
	}
}
