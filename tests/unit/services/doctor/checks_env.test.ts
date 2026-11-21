// pnpm doctor, checks 1 and 2: the brain's variables by NAME (the schema in src/config/env.ts is
// the one source) and the database target (SEC-9: with DATABASE_URL unset every command uses the
// embedded database, silently). No value is ever reported.
import { describe, expect, test } from "vitest";
import {
	checkBrainEnv,
	checkDatabaseTarget,
	checkModelEnv,
} from "../../../../src/services/doctor/checks_env.js";

const SENTINEL = "ZZ-sentinel-9f3c1e77aa";
const TOKEN = `${SENTINEL}-token-long-enough`;

describe("checkBrainEnv", () => {
	test("pass when the brain's own loader accepts the environment", () => {
		const got = checkBrainEnv({ BRAIN_API_TOKEN: TOKEN });
		expect(got).toEqual({
			id: "env.brain",
			status: "pass",
			code: "brain_environment_complete",
			message: "Every variable the brain requires is set and valid.",
		});
	});

	test("fail naming the missing variable", () => {
		const got = checkBrainEnv({});
		expect(got.status).toBe("fail");
		expect(got.code).toBe("brain_environment_incomplete");
		expect(got.details).toEqual({
			variables: ["BRAIN_API_TOKEN"],
			problems: ["BRAIN_API_TOKEN is required but not set"],
		});
	});

	test("an empty value counts as unset, as it does for the brain", () => {
		expect(checkBrainEnv({ BRAIN_API_TOKEN: "" }).status).toBe("fail");
	});

	test("fail naming every invalid variable, never a value", () => {
		const got = checkBrainEnv({
			BRAIN_API_TOKEN: SENTINEL.slice(0, 5),
			DATABASE_CONNECT_TIMEOUT_MS: `${SENTINEL}ms`,
			LOG_LEVEL: SENTINEL,
		});
		expect(got.status).toBe("fail");
		expect(got.details?.variables).toEqual([
			"BRAIN_API_TOKEN",
			"DATABASE_CONNECT_TIMEOUT_MS",
			"LOG_LEVEL",
		]);
		expect(JSON.stringify(got)).not.toContain("ZZ-se");
	});

	test("a rule across variables is reported under the variable it names", () => {
		const got = checkBrainEnv({
			BRAIN_API_TOKEN: TOKEN,
			LLM_PROVIDER: "anthropic",
		});
		expect(got.details?.variables).toEqual(["ANTHROPIC_API_KEY"]);
	});

	test("an error that is not the loader's own propagates (the runner reports it)", () => {
		const hostile = new Proxy(
			{},
			{
				ownKeys() {
					throw new RangeError("not an EnvError");
				},
			},
		);
		expect(() => checkBrainEnv(hostile)).toThrow(RangeError);
	});
});

describe("checkModelEnv", () => {
	test("pass when a real model resolves", () => {
		expect(checkModelEnv({ ok: true })).toEqual({
			id: "env.model",
			status: "pass",
			code: "model_configured",
			message: "A real model provider, its key and a model are configured.",
		});
	});

	test("fail naming the variables, taken from the first word of each entry only", () => {
		const got = checkModelEnv({
			ok: false,
			missing: [
				'LLM_PROVIDER (unset or "scripted"; a real provider is required: anthropic)',
				"ANTHROPIC_API_KEY",
				"LLM_MODEL",
			],
		});
		expect(got.status).toBe("fail");
		expect(got.code).toBe("model_not_configured");
		expect(got.details).toEqual({
			variables: ["ANTHROPIC_API_KEY", "LLM_MODEL", "LLM_PROVIDER"],
		});
	});

	test("an entry that does not start with a variable name is never echoed", () => {
		const got = checkModelEnv({ ok: false, missing: [`${SENTINEL} oops`] });
		expect(got.status).toBe("fail");
		expect(got.details).toEqual({ variables: ["(unnamed)"] });
	});

	test("an empty missing list is still not a pass", () => {
		expect(checkModelEnv({ ok: false, missing: [] }).status).toBe("fail");
	});
});

describe("checkDatabaseTarget", () => {
	const url = `postgres://user:${SENTINEL}@db.internal.example:5432/nick`;

	test("DATABASE_URL set and migrations off: pass, and the value never appears", () => {
		const got = checkDatabaseTarget(
			{ DATABASE_URL: url, DATABASE_MIGRATE: "off" },
			"live",
		);
		expect(got).toEqual({
			id: "database.target",
			status: "pass",
			code: "database_url_set",
			message:
				"DATABASE_URL is set: PostgreSQL is used, and migrations are off at start (DATABASE_MIGRATE=off).",
		});
	});

	test.each([[undefined], [""], ["auto"]])(
		"DATABASE_URL set and DATABASE_MIGRATE %j: warn, the brain would migrate at start",
		(migrate) => {
			const got = checkDatabaseTarget(
				{ DATABASE_URL: url, DATABASE_MIGRATE: migrate },
				"live",
			);
			expect(got.status).toBe("warn");
			expect(got.code).toBe("migrations_run_at_start");
			expect(JSON.stringify(got)).not.toContain(SENTINEL);
			expect(JSON.stringify(got)).not.toContain("db.internal");
		},
	);

	test("an invalid DATABASE_MIGRATE is a fail naming the variable only", () => {
		const got = checkDatabaseTarget(
			{ DATABASE_URL: url, DATABASE_MIGRATE: SENTINEL },
			"default",
		);
		expect(got.status).toBe("fail");
		expect(got.code).toBe("database_migrate_invalid");
		expect(JSON.stringify(got)).not.toContain(SENTINEL);
	});

	test.each([[{}], [{ DATABASE_URL: "" }]])(
		"unset or empty DATABASE_URL %j: the embedded database, warn by default",
		(env) => {
			const got = checkDatabaseTarget(env, "default");
			expect(got.status).toBe("warn");
			expect(got.code).toBe("embedded_database");
			expect(got.message).toBe(
				"DATABASE_URL is not set: every command uses the embedded on-disk database (SEC-9).",
			);
		},
	);

	test("the embedded database is a fail before a real call", () => {
		const got = checkDatabaseTarget({}, "live");
		expect(got.status).toBe("fail");
		expect(got.code).toBe("embedded_database");
	});
});
