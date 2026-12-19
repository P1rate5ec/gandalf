import { z } from "zod";
import { effortsOf } from "../adapters/llm/anthropic_models.js";
import {
	isLongEffort,
	LONG_EFFORT_MIN_TIMEOUT_MS,
	LONG_EFFORT_TIMEOUT_MESSAGE,
	MODEL_EFFORTS,
} from "../adapters/llm/port.js";
import {
	DEFAULT_REPLY_JUDGE_MODEL,
	isReplyJudgeEffort,
	REPLY_JUDGE_EFFORTS,
} from "../adapters/reply_judge/port.js";
import { CARRIER_ENV, CARRIER_SECRETS } from "./carrier_env.js";
import { PAYMENTS_ENV, PAYMENTS_SECRETS } from "./payments_env.js";

/** Validated process environment. Errors name variables, never their values. */

export class EnvError extends Error {
	/** One line per problem; each names a variable and never its value. */
	readonly problems: readonly string[];
	constructor(problems: readonly string[]) {
		super(`Invalid environment:\n- ${problems.join("\n- ")}`);
		this.name = "EnvError";
		this.problems = problems;
	}
}

const LOG_LEVELS = [
	"fatal",
	"error",
	"warn",
	"info",
	"debug",
	"trace",
] as const;
export const SECRET_KEYS = [
	"DATABASE_URL",
	"BRAIN_API_TOKEN",
	"BRAIN_SITE_TOKEN",
	"SITE_LINK_SECRET",
	"ANTHROPIC_API_KEY",
	"LOCAL_MODEL_API_KEY",
	"ELEVENLABS_API_KEY",
	...CARRIER_SECRETS,
	...PAYMENTS_SECRETS,
] as const;

/**
 * Default models of the evaluation harness's simulated CALLER and its rubric JUDGE (one place;
 * the EVAL_*_MODEL variables override them). Current ids per the claude-api skill (model table
 * cached 2026-11-03): a small fast model plays the caller, a stronger one judges.
 */
export const EVAL_DEFAULT_MODELS = {
	caller: "claude-haiku-5-5",
	judge: "claude-opus-5-5",
} as const;
/**
 * A model id as configured: no surrounding whitespace (D-031, review RE-2). A padded id would be
 * sent as is and match no entry of the adapters' capability table.
 */
const modelId = z
	.string()
	.min(1)
	.refine((value) => value === value.trim(), {
		message: "has surrounding whitespace",
	});

/** "on" or "off", read as a boolean (ME-10). */
const onOff = z.enum(["on", "off"]).transform((value) => value === "on");

/** Providers the evaluation harness can use for its caller and judge roles. */
export const EVAL_PROVIDERS = ["anthropic"] as const;

/**
 * CORE-9 / SEC-1, D-031 (DB-7): the database client's bounds, in milliseconds. Each value
 * is plain ASCII digits (no sign, unit, decimal point, exponent, separator or surrounding
 * whitespace); unset or empty takes the default; zero or a value past the maximum is
 * refused at start-up. Defaults are chosen for a caller waiting on a live phone line; the
 * reasoning is in docs/limitations.md (CORE-9) and the task's review record.
 */
export interface DatabaseLimits {
	/** A new connection, or a free pooled one, within this; else the outage path. */
	readonly connectTimeoutMs: number;
	/** Server-side `statement_timeout` on every runtime connection. */
	readonly statementTimeoutMs: number;
	/**
	 * Server-side `lock_timeout` on every connection: a statement waiting this long for a
	 * lock ends (SQLSTATE 55P03). Below the statement timeout, so a lock wait is told apart.
	 */
	readonly lockTimeoutMs: number;
	/** Client-side: a query with no answer by then has its connection destroyed. */
	readonly readDeadlineMs: number;
	/** Server-side `idle_in_transaction_session_timeout` on every runtime connection. */
	readonly idleInTransactionTimeoutMs: number;
	/** `statement_timeout` of the start-up migration's own session (never the per-turn one). */
	readonly maintenanceTimeoutMs: number;
}

/** Environment variable per limit; each name carries its unit. */
export const DATABASE_LIMIT_VARIABLES = {
	connectTimeoutMs: "DATABASE_CONNECT_TIMEOUT_MS",
	statementTimeoutMs: "DATABASE_STATEMENT_TIMEOUT_MS",
	lockTimeoutMs: "DATABASE_LOCK_TIMEOUT_MS",
	readDeadlineMs: "DATABASE_READ_DEADLINE_MS",
	idleInTransactionTimeoutMs: "DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS",
	maintenanceTimeoutMs: "DATABASE_MAINTENANCE_TIMEOUT_MS",
} as const satisfies Record<keyof DatabaseLimits, string>;

/** Inclusive range and default of each limit. */
export const DATABASE_LIMIT_RANGES: Readonly<
	Record<
		keyof DatabaseLimits,
		{ readonly min: number; readonly max: number; readonly default: number }
	>
> = {
	connectTimeoutMs: { min: 100, max: 60_000, default: 2_000 },
	statementTimeoutMs: { min: 100, max: 60_000, default: 3_000 },
	lockTimeoutMs: { min: 50, max: 60_000, default: 1_000 },
	readDeadlineMs: { min: 200, max: 120_000, default: 4_000 },
	idleInTransactionTimeoutMs: { min: 100, max: 600_000, default: 5_000 },
	maintenanceTimeoutMs: { min: 1_000, max: 3_600_000, default: 300_000 },
};

export const DATABASE_LIMIT_DEFAULTS: DatabaseLimits = Object.freeze(
	Object.fromEntries(
		Object.entries(DATABASE_LIMIT_RANGES).map(([k, r]) => [k, r.default]),
	) as unknown as DatabaseLimits,
);

/** Plain ASCII digits only; at most 9 of them, so the number is exact. */
const PLAIN_DIGITS = /^[0-9]{1,9}$/;

/**
 * A duration in milliseconds, parsed strictly (D-031; RE-2): plain ASCII digits within an
 * inclusive range, or unset for the default. No coercion: a sign, unit, decimal point,
 * exponent, separator or surrounding whitespace is refused, under the variable's name only.
 */
function strictMs(range: {
	readonly min: number;
	readonly max: number;
	readonly default: number;
}) {
	return z
		.string()
		.regex(PLAIN_DIGITS)
		.transform(Number)
		.pipe(z.number().int().min(range.min).max(range.max))
		.default(range.default);
}

function durationMs(limit: keyof DatabaseLimits) {
	return strictMs(DATABASE_LIMIT_RANGES[limit]);
}

/**
 * RE-2 (D-031, fix round 2): the model and judge timeouts, parsed like the database
 * settings. Defaults unchanged; LLM_TIMEOUT_MS reaches past the 1,800,000 ms a
 * receptionist effort above high needs (LONG_EFFORT_MIN_TIMEOUT_MS).
 */
export const MODEL_TIMEOUT_RANGES = {
	LLM_TIMEOUT_MS: { min: 100, max: 3_600_000, default: 8_000 },
	REPLY_JUDGE_TIMEOUT_MS: { min: 100, max: 60_000, default: 1_500 },
	EVAL_CALLER_TIMEOUT_MS: { min: 1_000, max: 3_600_000, default: 30_000 },
	EVAL_JUDGE_TIMEOUT_MS: { min: 1_000, max: 3_600_000, default: 600_000 },
} as const;

const DATABASE_SETTINGS = {
	DATABASE_URL: z
		.string()
		.min(1)
		.refine((value) => value.trim() === value, {
			message: "must not have surrounding whitespace",
		})
		.optional(),
	DATABASE_CONNECT_TIMEOUT_MS: durationMs("connectTimeoutMs"),
	DATABASE_STATEMENT_TIMEOUT_MS: durationMs("statementTimeoutMs"),
	DATABASE_LOCK_TIMEOUT_MS: durationMs("lockTimeoutMs"),
	DATABASE_READ_DEADLINE_MS: durationMs("readDeadlineMs"),
	DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS: durationMs(
		"idleInTransactionTimeoutMs",
	),
	DATABASE_MAINTENANCE_TIMEOUT_MS: durationMs("maintenanceTimeoutMs"),
};

function inRange(limit: keyof DatabaseLimits, value: unknown): value is number {
	const range = DATABASE_LIMIT_RANGES[limit];
	return (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= range.min &&
		value <= range.max
	);
}

/** The orderings the limits must respect; one problem per broken ordering. */
function refineDatabaseSettings(
	env: {
		DATABASE_STATEMENT_TIMEOUT_MS: unknown;
		DATABASE_LOCK_TIMEOUT_MS: unknown;
		DATABASE_READ_DEADLINE_MS: unknown;
		DATABASE_MAINTENANCE_TIMEOUT_MS: unknown;
	},
	ctx: z.RefinementCtx,
): void {
	// Observed 2026-11-21 (zod 4): this does NOT run when any field failed its own checks, so
	// a cross-variable problem is reported only once every field is valid (two rounds for the
	// operator). The range guards below are kept: they cost nothing if that ever changes.
	const statement = env.DATABASE_STATEMENT_TIMEOUT_MS;
	if (!inRange("statementTimeoutMs", statement)) return;
	if (
		inRange("lockTimeoutMs", env.DATABASE_LOCK_TIMEOUT_MS) &&
		env.DATABASE_LOCK_TIMEOUT_MS >= statement
	)
		ctx.addIssue({
			code: "custom",
			path: ["DATABASE_LOCK_TIMEOUT_MS"],
			message: "must be less than DATABASE_STATEMENT_TIMEOUT_MS",
		});
	if (
		inRange("readDeadlineMs", env.DATABASE_READ_DEADLINE_MS) &&
		env.DATABASE_READ_DEADLINE_MS <= statement
	)
		ctx.addIssue({
			code: "custom",
			path: ["DATABASE_READ_DEADLINE_MS"],
			message: "must be greater than DATABASE_STATEMENT_TIMEOUT_MS",
		});
	if (
		inRange("maintenanceTimeoutMs", env.DATABASE_MAINTENANCE_TIMEOUT_MS) &&
		env.DATABASE_MAINTENANCE_TIMEOUT_MS <= statement
	)
		ctx.addIssue({
			code: "custom",
			path: ["DATABASE_MAINTENANCE_TIMEOUT_MS"],
			message: "must be greater than DATABASE_STATEMENT_TIMEOUT_MS",
		});
}

const databaseSettingsSchema = z
	.object(DATABASE_SETTINGS)
	.superRefine(refineDatabaseSettings);

const envSchema = z
	.object({
		...DATABASE_SETTINGS,
		// The phone company, email and the delivery worker (carrier_env.ts): all off by default.
		...CARRIER_ENV,
		// Online payment by link (payments_env.ts, D-181): off by default.
		...PAYMENTS_ENV,
		// Optional here; each command lists what it needs through `loadEnv(.., { required })`.
		BRAIN_API_TOKEN: z.string().min(16).optional(),
		/** The website's own token for the brain: web chat and nothing else. Unset: no chat. */
		BRAIN_SITE_TOKEN: z.string().min(16).optional(),
		/** The key of the booking links. Unset: no link is made or accepted. */
		SITE_LINK_SECRET: z.string().min(32).optional(),
		// Where the inspection login (salted hash) lives; created only by `pnpm admin:set-login`.
		ADMIN_LOGIN_FILE: z.string().min(1).default("var/admin_login.json"),
		// Where job photos are kept (git-ignored; readable by this computer's user only).
		JOB_PHOTO_DIR: z.string().min(1).default("var/job_photos"),
		ADMIN_HOST: z.string().min(1).default("127.0.0.1"),
		ADMIN_PORT: z.coerce.number().int().min(1).max(65535).default(4301),
		BRAIN_HOST: z.string().min(1).default("127.0.0.1"),
		BRAIN_PORT: z.coerce.number().int().min(1).max(65535).default(4300),
		/** The public website (src/cli/site_server.ts). */
		SITE_BEHIND_PROXY: onOff.default(false),
		/** Photos sent with estimate requests; outside any web root. */
		PHOTO_DIR: z.string().min(1).default("var/photos"),
		SITE_PORT: z.coerce.number().int().min(1).max(65535).default(4330),
		LLM_PROVIDER: z
			.enum(["scripted", "anthropic", "openai_compatible"])
			.default("scripted"),
		ANTHROPIC_API_KEY: z.string().min(1).optional(),
		/** OpenAI-compatible base, for example http://127.0.0.1:11434/v1. No secret in the URL. */
		LOCAL_MODEL_BASE_URL: z
			.string()
			.url()
			.refine(
				(value) => value.startsWith("http://") || value.startsWith("https://"),
				{
					message: "must be an http(s) URL",
				},
			)
			.optional(),
		LOCAL_MODEL_API_KEY: z.string().min(1).optional(),
		ELEVENLABS_API_KEY: z.string().min(1).optional(),
		ELEVENLABS_VOICE_ID: z.string().min(1).optional(),
		LLM_MODEL: modelId.optional(),
		// The receptionist's per-request timeout and SDK retries 0 (the dialogue loop retries once).
		LLM_TIMEOUT_MS: strictMs(MODEL_TIMEOUT_RANGES.LLM_TIMEOUT_MS),
		// ME-2: reasoning effort where the model supports it. Low: a phone turn is short and
		// time to first token matters (the reference's advice for Opus 5.5 and Sonnet 5.5).
		LLM_EFFORT: z.enum(MODEL_EFFORTS).default("low"),
		// K-04: the reply judge's model (falls back to LLM_MODEL) and its own timeout.
		REPLY_JUDGE_MODEL: modelId.optional(),
		REPLY_JUDGE_TIMEOUT_MS: strictMs(
			MODEL_TIMEOUT_RANGES.REPLY_JUDGE_TIMEOUT_MS,
		),
		// ME-2: the reply check is a four-way classification; low effort. Item 7 / MR-9: only
		// low, medium or high (it is one non-streamed request), checked below.
		REPLY_JUDGE_EFFORT: z.enum(MODEL_EFFORTS).default("low"),
		// ME-10: server-side refusal fallbacks for both adapters, where the model has them.
		LLM_REFUSAL_FALLBACKS: onOff.default(true),
		// The evaluation harness's caller and judge (pnpm eval:callers --live). The key is
		// ANTHROPIC_API_KEY, the same variable the receptionist's adapter uses.
		EVAL_CALLER_PROVIDER: z.enum(EVAL_PROVIDERS).optional(),
		EVAL_CALLER_MODEL: z.string().min(1).default(EVAL_DEFAULT_MODELS.caller),
		EVAL_CALLER_TIMEOUT_MS: strictMs(
			MODEL_TIMEOUT_RANGES.EVAL_CALLER_TIMEOUT_MS,
		),
		EVAL_JUDGE_PROVIDER: z.enum(EVAL_PROVIDERS).optional(),
		EVAL_JUDGE_MODEL: z.string().min(1).default(EVAL_DEFAULT_MODELS.judge),
		// The judge's whole-response deadline: its answer is long (high effort) and streamed.
		EVAL_JUDGE_TIMEOUT_MS: strictMs(MODEL_TIMEOUT_RANGES.EVAL_JUDGE_TIMEOUT_MS),
		LOG_LEVEL: z.enum(LOG_LEVELS).default("info"),
		NODE_ENV: z
			.enum(["development", "test", "production"])
			.default("development"),
	})
	.superRefine((env, ctx) => {
		refineDatabaseSettings(env, ctx);
		if (
			env.LLM_PROVIDER === "anthropic" &&
			env.ANTHROPIC_API_KEY === undefined
		) {
			ctx.addIssue({
				code: "custom",
				path: ["ANTHROPIC_API_KEY"],
				message: "is required when LLM_PROVIDER is anthropic",
			});
		}
		if (
			env.LLM_PROVIDER === "openai_compatible" &&
			env.LOCAL_MODEL_BASE_URL === undefined
		) {
			ctx.addIssue({
				code: "custom",
				path: ["LOCAL_MODEL_BASE_URL"],
				message: "is required when LLM_PROVIDER is openai_compatible",
			});
		}
		if (
			env.LOCAL_MODEL_BASE_URL !== undefined &&
			env.LOCAL_MODEL_API_KEY !== undefined &&
			env.LOCAL_MODEL_BASE_URL.includes(env.LOCAL_MODEL_API_KEY)
		) {
			ctx.addIssue({
				code: "custom",
				path: ["LOCAL_MODEL_BASE_URL"],
				message: "must not contain LOCAL_MODEL_API_KEY",
			});
		}
		// Item 7: an effort the configured model's request cannot carry is refused here, by name.
		if (!isReplyJudgeEffort(env.REPLY_JUDGE_EFFORT))
			ctx.addIssue({
				code: "custom",
				path: ["REPLY_JUDGE_EFFORT"],
				message: `must be one of ${REPLY_JUDGE_EFFORTS.join(", ")} (the reply check is not streamed)`,
			});
		const judgeModel =
			env.REPLY_JUDGE_MODEL ??
			(env.LLM_PROVIDER === "anthropic"
				? DEFAULT_REPLY_JUDGE_MODEL
				: env.LLM_MODEL);
		for (const [variable, effort, model, modelVariable] of [
			["LLM_EFFORT", env.LLM_EFFORT, env.LLM_MODEL, "LLM_MODEL"],
			[
				"REPLY_JUDGE_EFFORT",
				env.REPLY_JUDGE_EFFORT,
				judgeModel,
				env.REPLY_JUDGE_MODEL === undefined && env.LLM_PROVIDER !== "anthropic"
					? "LLM_MODEL"
					: "REPLY_JUDGE_MODEL",
			],
		] as const)
			if (model !== undefined && !effortsOf(model).includes(effort))
				ctx.addIssue({
					code: "custom",
					path: [variable],
					message: `is not an effort the model in ${modelVariable} accepts`,
				});
		// A receptionist effort above high asks for a 64,000-token allowance; the whole-call
		// deadline must be able to hold it (port.ts, LONG_EFFORT_MIN_TIMEOUT_MS).
		// Observed 2026-11-21 (zod 4): this refinement does not run when a field failed its own
		// checks; the typeof guard below stays in case that ever changes.
		if (
			isLongEffort(env.LLM_EFFORT) &&
			typeof env.LLM_TIMEOUT_MS === "number" &&
			env.LLM_TIMEOUT_MS < LONG_EFFORT_MIN_TIMEOUT_MS
		)
			ctx.addIssue({
				code: "custom",
				path: ["LLM_EFFORT"],
				message: LONG_EFFORT_TIMEOUT_MESSAGE,
			});
		for (const role of ["EVAL_CALLER_PROVIDER", "EVAL_JUDGE_PROVIDER"] as const)
			if (env[role] === "anthropic" && env.ANTHROPIC_API_KEY === undefined)
				ctx.addIssue({
					code: "custom",
					path: ["ANTHROPIC_API_KEY"],
					message: `is required when ${role} is anthropic`,
				});
	});

type BaseEnv = z.output<typeof envSchema>;
export type EnvName = keyof BaseEnv;
export type Env = Readonly<BaseEnv>;
/** The environment with the named variables guaranteed present. */
export type EnvWith<K extends EnvName> = Readonly<
	BaseEnv & { [P in K]-?: NonNullable<BaseEnv[P]> }
>;

export interface LoadEnvOptions<K extends EnvName> {
	/** Variables this command cannot run without. The schema stays the one source of names, defaults and validation. */
	readonly required?: readonly K[];
}

/** The choices of the schema (never the input), where there is a list of them. */
function accepted(issue: z.core.$ZodIssue): string {
	if (issue.code !== "invalid_value") return "";
	const values = issue.values.map(String);
	const last = values.pop();
	return `: it accepts ${values.length === 0 ? "" : `${values.join(", ")} or `}${last}`;
}

/** Only the variable name and a fixed reason: zod messages can echo input. */
function fail(
	issues: readonly z.core.$ZodIssue[],
	missing: readonly string[],
): never {
	const lines = issues.map((issue) => {
		const name = issue.path.map(String).join(".") || "(environment)";
		const reason =
			issue.code === "custom"
				? issue.message
				: issue.code === "invalid_type"
					? "is missing or has the wrong type"
					: `has an invalid value${accepted(issue)}`;
		return `${name} ${reason}`;
	});
	const required = missing
		.filter((name) => !issues.some((issue) => issue.path[0] === name))
		.map((name) => `${name} is required but not set`);
	throw new EnvError([...required, ...lines]);
}

/** Empty strings count as unset (so `.env.example` placeholders behave). */
function withoutEmpty(
	source: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
	const cleaned: Record<string, string> = {};
	for (const [key, value] of Object.entries(source)) {
		if (value !== undefined && value !== "") cleaned[key] = value;
	}
	return cleaned;
}

/**
 * The database client's limits from an environment, parsed exactly as `loadEnv` parses
 * them but looking at the database settings only, so the database layer can apply them
 * without demanding the rest of a command's variables. Throws EnvError (names only).
 */
export function loadDatabaseLimits(
	source: Readonly<Record<string, string | undefined>> = process.env,
): DatabaseLimits {
	const result = databaseSettingsSchema.safeParse(withoutEmpty(source));
	if (!result.success) fail(result.error.issues, []);
	const env = result.data;
	return Object.freeze({
		connectTimeoutMs: env.DATABASE_CONNECT_TIMEOUT_MS,
		statementTimeoutMs: env.DATABASE_STATEMENT_TIMEOUT_MS,
		lockTimeoutMs: env.DATABASE_LOCK_TIMEOUT_MS,
		readDeadlineMs: env.DATABASE_READ_DEADLINE_MS,
		idleInTransactionTimeoutMs: env.DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS,
		maintenanceTimeoutMs: env.DATABASE_MAINTENANCE_TIMEOUT_MS,
	});
}

/**
 * Parse an environment. Empty strings count as unset (so `.env.example`
 * placeholders behave). The result serializes with secrets redacted.
 */
export function loadEnv<K extends EnvName = never>(
	source: Readonly<Record<string, string | undefined>> = process.env,
	options: LoadEnvOptions<K> = {},
): EnvWith<K> {
	const cleaned = withoutEmpty(source);
	const result = envSchema.safeParse(cleaned);
	const missing = (options.required ?? []).filter(
		(name) => cleaned[name] === undefined,
	);
	if (!result.success) fail(result.error.issues, missing);
	if (missing.length > 0) fail([], missing);
	const env: Record<string, unknown> = { ...result.data };
	Object.defineProperty(env, "toJSON", {
		enumerable: false,
		value: () =>
			Object.fromEntries(
				Object.entries(env).map(([key, value]) => [
					key,
					value !== undefined &&
					(SECRET_KEYS as readonly string[]).includes(key)
						? "[redacted]"
						: value,
				]),
			),
	});
	return Object.freeze(env) as EnvWith<K>;
}
