// H2 (review of 2026-11-24): every process that reaches the follow-up engine knows the link key.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { linkSecretProblem } from "../../../src/cli/service_deps.js";
import { planEnvironments } from "../../../src/cli/testdrive.js";

const CLI = resolve("src/cli");
const ENGINE = resolve("src/services/follow_ups/run.ts");

const seen = new Map<string, string[]>();
function imports(file: string): string[] {
	const known = seen.get(file);
	if (known !== undefined) return known;
	const source = readFileSync(file, "utf8");
	const out = [
		...source.matchAll(
			/^(?:import|export)\s+(?!type\b)[^;]*?from\s+"(\.[^"]+)\.js"/gms,
		),
		...source.matchAll(/import\("(\.[^"]+)\.js"\)/g),
	].map((m) => resolve(dirname(file), `${m[1]}.ts`));
	seen.set(file, out);
	return out;
}
function reaches(
	file: string,
	target: string,
	done = new Set<string>(),
): boolean {
	if (file === target) return true;
	if (done.has(file)) return false;
	done.add(file);
	return imports(file).some((next) => reaches(next, target, done));
}

describe("a command that reaches the follow-up engine", () => {
	const commands = readdirSync(CLI).filter(
		(name) =>
			/isDirectRun\(import\.meta\.url\)/.test(
				readFileSync(resolve(CLI, name), "utf8"),
			) && reaches(resolve(CLI, name), ENGINE),
	);
	test("the list is the one this file was written for", () => {
		expect(commands).toEqual(
			expect.arrayContaining([
				"admin_server.ts",
				"clock.ts",
				"deliver.ts",
				"owner_chat.ts",
				"owner_server.ts",
				"testdrive_follow_ups.ts",
			]),
		);
	});
	test.each(commands)("%s builds its services with the link key", (name) => {
		expect(readFileSync(resolve(CLI, name), "utf8")).toMatch(
			/serviceDeps\(\s*handle\.db,[\s\S]*?SITE_LINK_SECRET|serviceDeps\(\s*handle\.db,[\s\S]*?link_secret/,
		);
	});
	test("a key too short to be one is refused by name", () => {
		expect(linkSecretProblem(undefined)).toEqual([]);
		expect(linkSecretProblem("")).toEqual([]);
		expect(linkSecretProblem("k".repeat(32))).toEqual([]);
		const [said] = linkSecretProblem("short-key");
		expect(said).toContain("SITE_LINK_SECRET");
		expect(said).not.toContain("short-key");
	});
	test("in the test drive the owner's process has the key of the site", () => {
		const plan = planEnvironments(
			{},
			{
				token: "b",
				owner_token: "o",
				site_token: "s",
				link_secret: "link-secret",
				user: "u",
				voice: false,
				admin: false,
			},
		);
		expect(plan.owner.SITE_LINK_SECRET).toBe("link-secret");
	});
});
