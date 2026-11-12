import { z } from "zod";

/** Validated process environment. Errors name variables, never their values. */

export class EnvError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "EnvError";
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
	"ADMIN_PASSWORD",
	"ANTHROPIC_API_KEY",
] as const;

const envSchema = z
	.object({
		DATABASE_URL: z.string().min(1).optional(),
		BRAIN_API_TOKEN: z.string().min(16),
		ADMIN_PASSWORD: z.string().min(8),
		ADMIN_HOST: z.string().min(1).default("127.0.0.1"),
		ADMIN_PORT: z.coerce.number().int().min(1).max(65535).default(4301),
		BRAIN_HOST: z.string().min(1).default("127.0.0.1"),
		BRAIN_PORT: z.coerce.number().int().min(1).max(65535).default(4300),
		LLM_PROVIDER: z.enum(["scripted", "anthropic"]).default("scripted"),
		ANTHROPIC_API_KEY: z.string().min(1).optional(),
		LLM_MODEL: z.string().min(1).optional(),
		LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(8000),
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

export type Env = Readonly<z.output<typeof envSchema>>;

/**
 * Parse an environment. Empty strings count as unset (so `.env.example`
 * placeholders behave). The result serializes with secrets redacted.
 */
export function loadEnv(
	source: Readonly<Record<string, string | undefined>> = process.env,
): Env {
	const cleaned: Record<string, string> = {};
	for (const [key, value] of Object.entries(source)) {
		if (value !== undefined && value !== "") cleaned[key] = value;
	}
	const result = envSchema.safeParse(cleaned);
	if (!result.success) {
		// Only the variable name and a fixed reason: zod messages can echo input.
		const lines = result.error.issues.map((issue) => {
			const name = issue.path.map(String).join(".") || "(environment)";
			const reason =
				issue.code === "custom"
					? issue.message
					: issue.code === "invalid_type"
						? "is missing or has the wrong type"
						: "has an invalid value";
			return `${name} ${reason}`;
		});
		throw new EnvError(`Invalid environment:\n- ${lines.join("\n- ")}`);
	}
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
	return Object.freeze(env) as Env;
}
