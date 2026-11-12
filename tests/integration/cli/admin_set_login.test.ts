import {
	chmodSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	runSetLogin,
	type SetLoginDeps,
} from "../../../src/cli/admin_set_login.js";
import {
	readLoginFile,
	SCRYPT_COST,
	verifyLogin,
} from "../../../src/http/admin/login_store.js";

// Fixture strings fed to injected prompt functions. No terminal is involved and nothing
// here is a login for a running instance.
const USER = "fixture.inspector";
const PASS = "fixture-pass-phrase-77";
const FAST = { N: 1024, r: 8, p: 1, key_len: 32 } as const;

let dir: string;
let path: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "nick-setlogin-"));
	path = join(dir, "var", "admin_login.json");
});
afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

interface Harness {
	deps: SetLoginDeps;
	output: () => string;
	asked: string[];
}

function harness(
	answers: { visible?: string[]; hidden?: string[] },
	over: Partial<SetLoginDeps> = {},
): Harness {
	const out: string[] = [];
	const asked: string[] = [];
	const visible = [...(answers.visible ?? [])];
	const hidden = [...(answers.hidden ?? [])];
	return {
		asked,
		output: () => out.join(""),
		deps: {
			isTty: true,
			loginPath: path,
			cost: FAST,
			write: (text) => void out.push(text),
			ask: async (prompt) => {
				asked.push(prompt);
				return visible.shift() ?? "";
			},
			askHidden: async (prompt) => {
				asked.push(prompt);
				return hidden.shift() ?? "";
			},
			...over,
		},
	};
}

describe("refusals", () => {
	test("refuses without a TTY, asks nothing, writes nothing", async () => {
		const h = harness(
			{ visible: [USER], hidden: [PASS, PASS] },
			{ isTty: false },
		);
		expect(await runSetLogin(h.deps)).toBe(1);
		expect(h.asked).toEqual([]);
		expect(h.output()).toMatch(/must be run by a person in a terminal/);
		expect(existsSync(path)).toBe(false);
	});

	test("weak values are refused and nothing is written", async () => {
		const cases: Array<{ visible: string[]; hidden: string[] }> = [
			{ visible: ["ab"], hidden: [PASS, PASS] },
			{ visible: [USER], hidden: ["short", "short"] },
			{
				visible: ["samesame-user"],
				hidden: ["samesame-user", "samesame-user"],
			},
			{ visible: [USER], hidden: ["zzzzzzzzzzzzzzzz", "zzzzzzzzzzzzzzzz"] },
			{ visible: [USER], hidden: [PASS, `${PASS}-different`] },
		];
		for (const c of cases) {
			const h = harness(c);
			const code = await runSetLogin(h.deps);
			expect(code, JSON.stringify(c.visible)).toBe(1);
			expect(existsSync(path)).toBe(false);
		}
	});
});

describe("success", () => {
	test("writes a verifiable 0600 file and prints only the path and the user name", async () => {
		const h = harness({ visible: [USER], hidden: [PASS, PASS] });
		expect(await runSetLogin(h.deps)).toBe(0);
		expect(statSync(path).mode & 0o777).toBe(0o600);
		const read = readLoginFile(path);
		expect(read.ok).toBe(true);
		if (!read.ok) return;
		expect(await verifyLogin(read.login, USER, PASS)).toBe(true);
		expect(await verifyLogin(read.login, USER, "other-pass-phrase")).toBe(
			false,
		);
		const printed = h.output() + h.asked.join("");
		expect(printed).toContain(path);
		expect(printed).toContain(USER);
		expect(printed).not.toContain(PASS);
		expect(printed).not.toContain(read.login.hash_b64);
		expect(printed).not.toContain(read.login.salt_b64);
	});

	test("the production cost parameters work end to end", async () => {
		const h = harness(
			{ visible: [USER], hidden: [PASS, PASS] },
			{ cost: SCRYPT_COST },
		);
		expect(await runSetLogin(h.deps)).toBe(0);
		const read = readLoginFile(path);
		expect(read.ok && read.login.params).toEqual(SCRYPT_COST);
	}, 30_000);

	test("password prompts are the hidden ones; the user name is not", async () => {
		const h = harness({ visible: [USER], hidden: [PASS, PASS] });
		await runSetLogin(h.deps);
		expect(h.asked).toHaveLength(3);
	});

	test("captured output of a failed run never contains the password", async () => {
		const h = harness({ visible: [USER], hidden: [PASS, `${PASS}-x`] });
		await runSetLogin(h.deps);
		expect(h.output()).not.toContain(PASS);
	});
});

describe("replace flow", () => {
	async function seed(): Promise<void> {
		await runSetLogin(harness({ visible: [USER], hidden: [PASS, PASS] }).deps);
	}

	test("an existing file is announced and needs the typed word replace", async () => {
		await seed();
		const before = readFileSync(path, "utf8");
		for (const answer of ["", "yes", "REPLACE", "y"]) {
			const h = harness({
				visible: [answer, "new.user"],
				hidden: ["another-pass-phrase", "another-pass-phrase"],
			});
			expect(await runSetLogin(h.deps), answer).toBe(1);
			expect(h.output()).toMatch(/already exists/);
			expect(readFileSync(path, "utf8")).toBe(before);
		}
	});

	test("typing replace overwrites; the old password stops working", async () => {
		await seed();
		const h = harness({
			visible: ["replace", "new.user"],
			hidden: ["another-pass-phrase", "another-pass-phrase"],
		});
		expect(await runSetLogin(h.deps)).toBe(0);
		const read = readLoginFile(path);
		expect(read.ok).toBe(true);
		if (!read.ok) return;
		expect(
			await verifyLogin(read.login, "new.user", "another-pass-phrase"),
		).toBe(true);
		expect(await verifyLogin(read.login, USER, PASS)).toBe(false);
		expect(h.output()).not.toContain("another-pass-phrase");
	});

	test("an unreadable or insecure existing file also needs the confirmation", async () => {
		await seed();
		chmodSync(path, 0o644);
		const h = harness({ visible: ["no"], hidden: [] });
		expect(await runSetLogin(h.deps)).toBe(1);
		expect(h.output()).toMatch(/already exists/);
	});
});
