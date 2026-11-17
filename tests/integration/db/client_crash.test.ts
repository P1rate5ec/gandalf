import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

/**
 * CORE-9 / SEC-1, DB-1 and DB-3: the decisive form of "never crashes the process". Each
 * scenario runs in its own Node process (tests/support/db_crash_child.ts); before the fix
 * an `error` event with no listener killed it.
 */

const CHILD = fileURLToPath(
	new URL("../../support/db_crash_child.ts", import.meta.url),
);
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

function runChild(
	scenario: string,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
	return new Promise((resolve, reject) => {
		const child = spawn(
			process.execPath,
			["--import", "tsx", CHILD, scenario],
			{
				cwd: ROOT,
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk) => {
			stdout += String(chunk);
		});
		child.stderr.on("data", (chunk) => {
			stderr += String(chunk);
		});
		child.on("error", reject);
		child.on("exit", (code) => resolve({ code, stdout, stderr }));
	});
}

describe("the database client never takes the process down", () => {
	test("DB-1 a dropped idle pooled connection: the process survives and recovers", {
		timeout: 60_000,
	}, async () => {
		const result = await runChild("idle");
		expect(result.stdout).toContain("survived");
		expect(result.code).toBe(0);
		expect(result.stderr).not.toContain("Pw-Child-Secret");
	});

	test("DB-3 a backend terminated mid-transaction: the process survives and recovers", {
		timeout: 60_000,
	}, async () => {
		const result = await runChild("in_transaction");
		expect(result.stdout).toContain("survived");
		expect(result.code).toBe(0);
		expect(result.stderr).not.toContain("Pw-Child-Secret");
	});
});
