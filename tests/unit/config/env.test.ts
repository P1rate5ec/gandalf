import { describe, expect, test } from "vitest";
import { EnvError, loadEnv } from "../../../src/config/env.js";

const TOKEN = "t".repeat(32);
const PASSWORD = "p".repeat(16);
const valid = { BRAIN_API_TOKEN: TOKEN, ADMIN_PASSWORD: PASSWORD };

function envMessage(source: Record<string, string | undefined>): string {
	try {
		loadEnv(source);
	} catch (error) {
		expect(error).toBeInstanceOf(EnvError);
		return (error as Error).message;
	}
	throw new Error("expected the environment to be rejected");
}

describe("loadEnv", () => {
	test("applies defaults", () => {
		const env = loadEnv(valid);
		expect(env.LLM_PROVIDER).toBe("scripted");
		expect(env.LOG_LEVEL).toBe("info");
		expect(env.NODE_ENV).toBe("development");
		expect(env.DATABASE_URL).toBeUndefined();
		expect(env.ANTHROPIC_API_KEY).toBeUndefined();
	});

	test("brain API binds to localhost:4300 by default and accepts overrides", () => {
		const env = loadEnv(valid);
		expect(env.BRAIN_HOST).toBe("127.0.0.1");
		expect(env.BRAIN_PORT).toBe(4300);
		const custom = loadEnv({
			...valid,
			BRAIN_HOST: "10.0.0.5",
			BRAIN_PORT: "4400",
		});
		expect(custom.BRAIN_HOST).toBe("10.0.0.5");
		expect(custom.BRAIN_PORT).toBe(4400);
		expect(envMessage({ ...valid, BRAIN_PORT: "70000" })).toContain(
			"BRAIN_PORT",
		);
	});

	test("treats empty strings as unset", () => {
		const env = loadEnv({
			...valid,
			DATABASE_URL: "",
			ANTHROPIC_API_KEY: "",
			LOG_LEVEL: "",
		});
		expect(env.DATABASE_URL).toBeUndefined();
		expect(env.LOG_LEVEL).toBe("info");
	});

	test("a command names only the variables it needs", () => {
		expect(() => loadEnv({})).not.toThrow();
		expect(() =>
			loadEnv({ BRAIN_API_TOKEN: TOKEN }, { require: ["BRAIN_API_TOKEN"] }),
		).not.toThrow();
		expect(() =>
			loadEnv({ ADMIN_PASSWORD: PASSWORD }, { require: ["ADMIN_PASSWORD"] }),
		).not.toThrow();
	});

	test("missing required variables are named, one problem each", () => {
		try {
			loadEnv({}, { require: ["BRAIN_API_TOKEN", "ADMIN_PASSWORD"] });
			throw new Error("expected rejection");
		} catch (error) {
			expect(error).toBeInstanceOf(EnvError);
			const problems = (error as EnvError).problems;
			expect(problems).toHaveLength(2);
			expect(problems[0]).toContain("BRAIN_API_TOKEN");
			expect(problems[1]).toContain("ADMIN_PASSWORD");
		}
	});

	test("a required variable that is not listed is not demanded", () => {
		try {
			loadEnv({}, { require: ["BRAIN_API_TOKEN"] });
			throw new Error("expected rejection");
		} catch (error) {
			expect((error as EnvError).problems.join("\n")).not.toContain(
				"ADMIN_PASSWORD",
			);
		}
	});

	test("a supplied but too-short secret is still rejected when not required, without its value", () => {
		try {
			loadEnv({ BRAIN_API_TOKEN: "x7q" });
			throw new Error("expected rejection");
		} catch (error) {
			const problems = (error as EnvError).problems.join("\n");
			expect(problems).toContain("BRAIN_API_TOKEN");
			expect(problems).not.toContain("x7q");
		}
	});

	test("anthropic provider requires its key", () => {
		const message = envMessage({ ...valid, LLM_PROVIDER: "anthropic" });
		expect(message).toContain("ANTHROPIC_API_KEY");
		expect(
			loadEnv({
				...valid,
				LLM_PROVIDER: "anthropic",
				ANTHROPIC_API_KEY: "k-123",
			}).LLM_PROVIDER,
		).toBe("anthropic");
	});

	test("errors never contain the values supplied", () => {
		const secretToken = "SECRET-TOKEN";
		const secretPassword = "SECRET";
		const secretUrl = "postgres://user:hunter2@db.internal/app";
		const secretKey = "sk-ant-SUPERSECRET";
		const messages = [
			envMessage({
				BRAIN_API_TOKEN: secretToken,
				ADMIN_PASSWORD: secretPassword,
			}),
			envMessage({
				...valid,
				LLM_PROVIDER: "not-a-provider",
				ANTHROPIC_API_KEY: secretKey,
			}),
			envMessage({
				...valid,
				DATABASE_URL: secretUrl,
				LOG_LEVEL: "loud-SECRET",
				NODE_ENV: "prod-SECRET",
			}),
		];
		for (const message of messages) {
			for (const secret of [
				secretToken,
				secretPassword,
				secretUrl,
				secretKey,
				"hunter2",
				"SECRET",
				"SUPERSECRET",
			]) {
				expect(message).not.toContain(secret);
			}
		}
		expect(messages[0]).toContain("BRAIN_API_TOKEN");
		expect(messages[1]).toContain("LLM_PROVIDER");
		expect(messages[2]).toContain("LOG_LEVEL");
		expect(messages[2]).toContain("NODE_ENV");
	});

	test("the returned object does not enumerate secrets when stringified", () => {
		const env = loadEnv(valid);
		expect(JSON.stringify(env)).not.toContain(TOKEN);
		expect(JSON.stringify(env)).not.toContain(PASSWORD);
		expect(String(Object.keys(env))).toContain("BRAIN_API_TOKEN");
	});
});

describe("loadEnv LLM settings", () => {
	test("LLM_TIMEOUT_MS defaults to 8000; LLM_MODEL is optional", () => {
		const env = loadEnv(valid);
		expect(env.LLM_TIMEOUT_MS).toBe(8000);
		expect(env.LLM_MODEL).toBeUndefined();
	});

	test("LLM_TIMEOUT_MS and LLM_MODEL are read; bad timeouts are rejected by name", () => {
		const env = loadEnv({
			...valid,
			LLM_TIMEOUT_MS: "2500",
			LLM_MODEL: "some-model",
		});
		expect(env.LLM_TIMEOUT_MS).toBe(2500);
		expect(env.LLM_MODEL).toBe("some-model");
		expect(envMessage({ ...valid, LLM_TIMEOUT_MS: "soon" })).toContain(
			"LLM_TIMEOUT_MS",
		);
		expect(envMessage({ ...valid, LLM_TIMEOUT_MS: "0" })).toContain(
			"LLM_TIMEOUT_MS",
		);
	});
});
