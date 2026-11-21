import { EnvError, loadEnv } from "../../config/env.js";
import { type CheckResult, type DoctorMode, result } from "./report.js";

/*
 * `pnpm doctor`, checks 1 and 2: the environment by NAME and the database target. The names,
 * defaults and rules come from the schema in src/config/env.ts through `loadEnv`, called as
 * the brain calls it (src/cli/brain_server.ts); nothing is listed twice. No value is reported.
 */

type Source = Readonly<Record<string, string | undefined>>;

const VARIABLE = /^[A-Z][A-Z0-9_]{0,63}$/;
const names = (lines: readonly string[]): string[] =>
	[
		...new Set(
			lines.map((line) => {
				const first = line.split(" ")[0] ?? "";
				return VARIABLE.test(first) ? first : "(unnamed)";
			}),
		),
	].sort();

/** The variables `pnpm brain` cannot start without, and every rule the schema has. */
export function checkBrainEnv(env: Source): CheckResult {
	try {
		loadEnv(env, { required: ["BRAIN_API_TOKEN"] });
	} catch (error) {
		if (!(error instanceof EnvError)) throw error;
		// EnvError's contract: each problem names a variable and a fixed reason, never a value.
		return result(
			"env.brain",
			"fail",
			"brain_environment_incomplete",
			"The brain would refuse to start: a required variable is missing or invalid.",
			{
				details: {
					variables: names(error.problems),
					problems: [...error.problems],
				},
			},
		);
	}
	return result(
		"env.brain",
		"pass",
		"brain_environment_complete",
		"Every variable the brain requires is set and valid.",
	);
}

/** What `resolveLiveModel` (src/cli/live_model.ts) answered, without the clients it built. */
export type LiveModelProbe =
	| { readonly ok: true }
	| { readonly ok: false; readonly missing: readonly string[] };

/** The model variables a live brain needs (LLM_PROVIDER, its key, LLM_MODEL), by name. */
export function checkModelEnv(probe: LiveModelProbe): CheckResult {
	if (probe.ok)
		return result(
			"env.model",
			"pass",
			"model_configured",
			"A real model provider, its key and a model are configured.",
		);
	return result(
		"env.model",
		"fail",
		"model_not_configured",
		"The brain would refuse to start: a live brain needs a real model provider.",
		{ details: { variables: names(probe.missing) } },
	);
}

/**
 * SEC-9: with DATABASE_URL unset every command silently uses the embedded on-disk database.
 * That is said plainly: a warning by default, a failure before a real call. With it set, the
 * brain migrates at start unless DATABASE_MIGRATE is off, which the runtime role cannot do.
 */
export function checkDatabaseTarget(
	env: Source,
	mode: DoctorMode,
): CheckResult {
	const migrate = env.DATABASE_MIGRATE;
	if (migrate !== undefined && !["", "auto", "off"].includes(migrate))
		return result(
			"database.target",
			"fail",
			"database_migrate_invalid",
			"DATABASE_MIGRATE has an invalid value (expected auto or off): every command refuses to open the database.",
		);
	if (!env.DATABASE_URL)
		return result(
			"database.target",
			mode === "live" ? "fail" : "warn",
			"embedded_database",
			"DATABASE_URL is not set: every command uses the embedded on-disk database (SEC-9).",
			{ runbook: "docs/runbooks/operations.md section 11" },
		);
	if (migrate !== "off")
		return result(
			"database.target",
			"warn",
			"migrations_run_at_start",
			"DATABASE_URL is set: PostgreSQL is used. DATABASE_MIGRATE is not off, so the brain applies migrations at start, which the runtime role cannot do.",
			{ runbook: "docs/database_roles.md" },
		);
	return result(
		"database.target",
		"pass",
		"database_url_set",
		"DATABASE_URL is set: PostgreSQL is used, and migrations are off at start (DATABASE_MIGRATE=off).",
	);
}
