import { z } from "zod";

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
const SECRET_KEYS = [
	"DATABASE_URL",
	"BRAIN_API_TOKEN",
	"ANTHROPIC_API_KEY",
] as const;

const envSchema = z
	.object({
		DATABASE_URL: z.string().min(1).optional(),
		// Optional here; each command lists what it needs through `loadEnv(.., { require })`.
		BRAIN_API_TOKEN: z.string().min(16).optional(),
		// Where the inspection login (salted hash) lives; created only by `pnpm admin:set-login`.
		ADMIN_LOGIN_FILE: z.string().min(1).default("var/admin_login.json"),
		ADMIN_HOST: z.string().min(1).default("127.0.0.1"),
		ADMIN_PORT: z.coerce.number().int().min(1).max(65535).default(4301),
		BRAIN_HOST: z.string().min(1).default("127.0.0.1"),
		BRAIN_PORT: z.coerce.number().int().min(1).max(65535).default(4300),
		LLM_PROVIDER: z.enum(["scripted", "anthropic"]).default("scripted"),
		ANTHROPIC_API_KEY: z.string().min(1).optional(),
		LLM_MODEL: z.string().min(1).optional(),
		LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(8000),
		// K-04: the reply judge's model (falls back to LLM_MODEL) and its own timeout.
		REPLY_JUDGE_MODEL: z.string().min(1).optional(),
		REPLY_JUDGE_TIMEOUT_MS: z.coerce.number().int().positive().default(1500),
		LOG_LEVEL: z.enum(LOG_LEVELS).default("info"),
		NODE_ENV: z
			.enum(["development", "test", "production"])
			.default("development"),
	})
	.superRefine((env, ctx) => {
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
	readonly require?: readonly K[];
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
					: "has an invalid value";
		return `${name} ${reason}`;
	});
	const required = missing
		.filter((name) => !issues.some((issue) => issue.path[0] === name))
		.map((name) => `${name} is required but not set`);
	throw new EnvError([...required, ...lines]);
}

/**
 * Parse an environment. Empty strings count as unset (so `.env.example`
 * placeholders behave). The result serializes with secrets redacted.
 */
export function loadEnv<K extends EnvName = never>(
	source: Readonly<Record<string, string | undefined>> = process.env,
	options: LoadEnvOptions<K> = {},
): EnvWith<K> {
	const cleaned: Record<string, string> = {};
	for (const [key, value] of Object.entries(source)) {
		if (value !== undefined && value !== "") cleaned[key] = value;
	}
	const result = envSchema.safeParse(cleaned);
	const missing = (options.require ?? []).filter(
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
