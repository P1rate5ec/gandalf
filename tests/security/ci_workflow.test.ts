// The CI workflow's security posture (.github/workflows/ci.yml): what can trigger it,
// what its token may do, what code it runs (pinned actions, a checksum-verified gitleaks,
// the phone app's lockfile with install scripts off) and that the real-PostgreSQL proofs
// run against a passwordless, trust-auth service.
//
// The core check is an allowlist: every job must equal EXPECTED_JOBS exactly (its keys,
// its ordered steps, each step's `uses` and `with` or its exact `run` text). The named
// tests after it repeat the security-relevant parts so a failure says what broke.
// Changing the workflow means changing this file in the same commit, on purpose.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";

const ROOT = join(import.meta.dirname, "..", "..");
const WORKFLOW_FILE = join(ROOT, ".github", "workflows", "ci.yml");

/**
 * Each action, the commit it is pinned to and the tag that commit was looked up from:
 * `git ls-remote https://github.com/<action> refs/tags/<tag> "refs/tags/<tag>^{}"`
 * (the peeled `^{}` commit for an annotated tag). Looked up 2026-11-15.
 */
const PINS = {
	"actions/checkout": {
		sha: "3d3c42e5aac5ba805825da76410c181273ba90b1",
		tag: "v7.0.1",
	},
	"actions/setup-node": {
		sha: "949feb2413d6458794dcd2491c4babbbce0c15c1",
		tag: "v7.1.0",
	},
	"pnpm/action-setup": {
		sha: "ea17c68df8912ef543352723c149a84f56e3d413",
		tag: "v6.1.0",
	},
} as const;
type Action = keyof typeof PINS;
const ACTIONS = Object.keys(PINS) as Action[];
const pinned = (action: Action): string => `${action}@${PINS[action].sha}`;

/** The only `with:` keys each action may be given. */
const WITH_KEYS: Record<Action, readonly string[]> = {
	"actions/checkout": ["fetch-depth", "persist-credentials"],
	"actions/setup-node": ["node-version-file", "package-manager-cache"],
	"pnpm/action-setup": ["version"],
};

/** From gitleaks_8.30.1_checksums.txt on the gitleaks v8.30.1 release (also the API asset digest). */
const GITLEAKS_VERSION = "8.30.1";
const GITLEAKS_LINUX_X64_SHA256 =
	"551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb";

/** postgres:17 multi-arch index digest from registry-1.docker.io, looked up 2026-11-15 (17.12). */
const POSTGRES_IMAGE =
	"postgres:17@sha256:0d938e975177bef9f1f61f3f9dbcf2e0aa0a139568f66d3415ed8892eb97f6ac";
const POSTGRES_OPTIONS =
	'--health-cmd "pg_isready -h 127.0.0.1 -U postgres -d postgres" --health-interval 5s --health-timeout 5s --health-retries 12';
const PG_TEST_ADMIN_URL = "postgres://postgres@127.0.0.1:5432/postgres";

// The `${version}` and `${archive}` below are shell variables in the step, not JS.
const GITLEAKS_INSTALL = `${[
	`version=${GITLEAKS_VERSION}`,
	`archive="gitleaks_\${version}_linux_x64.tar.gz"`,
	`curl --proto '=https' --tlsv1.2 -fsSL -o "$RUNNER_TEMP/$archive" \\`,
	`  "https://github.com/gitleaks/gitleaks/releases/download/v\${version}/\${archive}"`,
	`# From gitleaks_${GITLEAKS_VERSION}_checksums.txt published with the v${GITLEAKS_VERSION} release.`,
	`echo "${GITLEAKS_LINUX_X64_SHA256}  $RUNNER_TEMP/$archive" \\`,
	"  | sha256sum --check --strict -",
	'mkdir -p "$RUNNER_TEMP/gitleaks"',
	'tar -xzf "$RUNNER_TEMP/$archive" -C "$RUNNER_TEMP/gitleaks"',
	'echo "$RUNNER_TEMP/gitleaks" >> "$GITHUB_PATH"',
].join("\n")}\n`;
const GITLEAKS_CURL = `curl --proto '=https' --tlsv1.2 -fsSL -o "$RUNNER_TEMP/$archive" "https://github.com/gitleaks/gitleaks/releases/download/v\${version}/\${archive}"`;
const GITLEAKS_CHECK = `echo "${GITLEAKS_LINUX_X64_SHA256}  $RUNNER_TEMP/$archive" | sha256sum --check --strict -`;

/** The only GitHub expressions (dollar, double brace) the workflow may contain. */
const expression = (body: string): string => `\${{ ${body} }}`;
const EXPRESSIONS = [expression("github.ref"), expression("github.workflow")];

/** Keys that could skip, soften or re-host a gate; none may appear under `jobs`. */
const FORBIDDEN_JOB_KEYS = [
	"if",
	"continue-on-error",
	"container",
	"shell",
	"permissions",
	"defaults",
	"strategy",
	"run_install",
	"working-directory",
];

/**
 * The phone app's install: exactly its lockfile (npm ci), into mobile/, with no install scripts
 * (no package runs code at install time). The typecheck and tests are the app's own scripts.
 */
const MOBILE_INSTALL = "npm ci --prefix mobile --ignore-scripts";

/**
 * The phone app's resolved config (`expo config --type public`, network off), checked for each
 * build variant by the app's own script (D-159). It runs after the install, which ran no scripts.
 */
const MOBILE_CONFIG_CHECK = "npm --prefix mobile run config:check";

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asObj(value: unknown, what: string): Obj {
	if (!isObj(value)) throw new Error(`${what} is not a mapping`);
	return value;
}

function rawText(): string {
	return readFileSync(WORKFLOW_FILE, "utf8");
}

function workflow(): Obj {
	return asObj(parse(rawText()), "the workflow");
}

function packageJson(): Obj {
	return asObj(
		JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")),
		"package.json",
	);
}

function pnpmVersion(): string {
	const packageManager = String(packageJson().packageManager);
	if (!packageManager.startsWith("pnpm@"))
		throw new Error("packageManager is not pnpm@<version>");
	return packageManager.slice("pnpm@".length).split("+")[0] ?? "";
}

function secretsScript(): string {
	return String(asObj(packageJson().scripts, "scripts").secrets);
}

function jobs(): [string, Obj][] {
	return Object.entries(asObj(workflow().jobs, "jobs")).map(([id, job]) => [
		id,
		asObj(job, `job ${id}`),
	]);
}

function job(id: string): Obj {
	return asObj(asObj(workflow().jobs, "jobs")[id], `job ${id}`);
}

function steps(of: Obj): Obj[] {
	const list = of.steps;
	if (!Array.isArray(list)) return [];
	return list.map((step, i) => asObj(step, `step ${i}`));
}

function allSteps(): Obj[] {
	return jobs().flatMap(([, j]) => steps(j));
}

function runText(step: Obj): string {
	return typeof step.run === "string" ? step.run : "";
}

/** A script's lines with backslash continuations joined, trimmed, blanks dropped. */
function logicalLines(script: string): string[] {
	return script
		.replace(/\s*\\\n\s*/g, " ")
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line !== "");
}

function isGitleaksInstall(step: Obj): boolean {
	return runText(step).includes("gitleaks_");
}

/** Every key and every string value in the parsed document (YAML comments excluded, escapes decoded). */
function allStrings(node: unknown): string[] {
	if (typeof node === "string") return [node];
	if (Array.isArray(node)) return node.flatMap(allStrings);
	if (!isObj(node)) return [];
	return Object.entries(node).flatMap(([key, value]) => [
		key,
		...allStrings(value),
	]);
}

function allKeys(node: unknown): string[] {
	if (Array.isArray(node)) return node.flatMap(allKeys);
	if (!isObj(node)) return [];
	return Object.entries(node).flatMap(([key, value]) => [
		key,
		...allKeys(value),
	]);
}

function allValuesOf(node: unknown, wanted: string): unknown[] {
	if (Array.isArray(node)) return node.flatMap((n) => allValuesOf(n, wanted));
	if (!isObj(node)) return [];
	return Object.entries(node).flatMap(([key, value]) =>
		key === wanted ? [value] : allValuesOf(value, wanted),
	);
}

/** The whole allowlist: every job, its keys and its ordered steps. */
function expectedJobs(): Record<string, Obj> {
	const checkout = (extra: Obj = {}): Obj => ({
		uses: pinned("actions/checkout"),
		with: { "persist-credentials": false, ...extra },
	});
	const node: Obj = {
		uses: pinned("actions/setup-node"),
		with: { "node-version-file": ".nvmrc", "package-manager-cache": false },
	};
	const pnpm: Obj = {
		uses: pinned("pnpm/action-setup"),
		with: { version: pnpmVersion() },
	};
	const install: Obj = { run: "pnpm install --frozen-lockfile" };
	return {
		gate: {
			name: "gate (pnpm check, pnpm sim:all)",
			"runs-on": "ubuntu-latest",
			"timeout-minutes": 90,
			steps: [
				checkout(),
				node,
				pnpm,
				install,
				{ run: "pnpm check" },
				{ run: "pnpm sim:all" },
			],
		},
		secrets: {
			name: "secrets (gitleaks, full history)",
			"runs-on": "ubuntu-latest",
			"timeout-minutes": 10,
			steps: [
				checkout({ "fetch-depth": 0 }),
				{
					name: "Install gitleaks (pinned release, sha256-verified)",
					run: GITLEAKS_INSTALL,
				},
				{
					name: "Scan (same command as pnpm secrets; uses .gitleaks.toml)",
					run: secretsScript(),
				},
			],
		},
		audit: {
			name: "audit (pnpm audit)",
			"runs-on": "ubuntu-latest",
			"timeout-minutes": 10,
			steps: [
				checkout(),
				node,
				pnpm,
				{ run: "pnpm audit --prod\npnpm audit --audit-level high\n" },
			],
		},
		mobile: {
			name: "mobile (npm ci, tsc, jest, expo config)",
			"runs-on": "ubuntu-latest",
			"timeout-minutes": 20,
			steps: [
				checkout(),
				node,
				{ run: MOBILE_INSTALL },
				{ run: "npm --prefix mobile run typecheck" },
				{ run: "npm --prefix mobile test" },
				{ run: MOBILE_CONFIG_CHECK },
			],
		},
		postgres: {
			name: "postgres (pnpm test:pg)",
			"runs-on": "ubuntu-latest",
			"timeout-minutes": 20,
			services: {
				postgres: {
					image: POSTGRES_IMAGE,
					env: { POSTGRES_HOST_AUTH_METHOD: "trust" },
					ports: ["5432:5432"],
					options: POSTGRES_OPTIONS,
				},
			},
			steps: [
				checkout(),
				node,
				pnpm,
				install,
				{ run: "pnpm test:pg", env: { PG_TEST_ADMIN_URL } },
			],
		},
	};
}

describe("CI workflow: exact shape (allowlist)", () => {
	test(".github holds only workflows/ci.yml (no other workflow, action or config goes unchecked)", () => {
		expect(readdirSync(join(ROOT, ".github")).sort()).toEqual(["workflows"]);
		expect(readdirSync(join(ROOT, ".github", "workflows")).sort()).toEqual([
			"ci.yml",
		]);
	});

	test("has exactly the expected top-level keys", () => {
		expect(Object.keys(workflow()).sort()).toEqual([
			"concurrency",
			"defaults",
			"jobs",
			"name",
			"on",
			"permissions",
		]);
	});

	test("has exactly the jobs gate, secrets, audit, mobile, postgres", () => {
		expect(jobs().map(([id]) => id)).toEqual(Object.keys(expectedJobs()));
		expect(Object.keys(expectedJobs())).toEqual([
			"gate",
			"secrets",
			"audit",
			"mobile",
			"postgres",
		]);
	});

	test.each(["gate", "secrets", "audit", "mobile", "postgres"])(
		"job %s equals the allowlisted job exactly (keys, steps, uses, with, run)",
		(id) => {
			expect(job(id)).toEqual(expectedJobs()[id]);
		},
	);

	test("no job or step can be skipped, softened or re-hosted", () => {
		const keys = allKeys(workflow().jobs);
		for (const forbidden of FORBIDDEN_JOB_KEYS) {
			expect(keys, `key ${forbidden}`).not.toContain(forbidden);
		}
	});

	test("every run: uses bash with -e and pipefail (defaults.run.shell is exactly bash)", () => {
		expect(workflow().defaults).toEqual({ run: { shell: "bash" } });
	});
});

describe("CI workflow: triggers and token", () => {
	test("is triggered by push and pull_request only", () => {
		expect(workflow().on).toEqual({ push: null, pull_request: null });
		for (const text of [rawText(), ...allStrings(workflow())]) {
			expect(text).not.toContain("pull_request_target");
			expect(text).not.toContain("workflow_run");
		}
	});

	test("top-level permissions are exactly contents: read", () => {
		expect(workflow().permissions).toEqual({ contents: "read" });
	});

	test("a superseded run of the same ref is cancelled", () => {
		expect(workflow().concurrency).toEqual({
			group: `ci-${expression("github.workflow")}-${expression("github.ref")}`,
			"cancel-in-progress": true,
		});
	});

	test("contains only the allowlisted expressions", () => {
		const found = allStrings(workflow()).flatMap(
			(text) => text.match(/\$\{\{[\s\S]*?\}\}/g) ?? [],
		);
		expect([...new Set(found)].sort()).toEqual(EXPRESSIONS);
	});

	test("references no secret and no token", () => {
		expect(rawText()).not.toMatch(/secrets\s*[.[]/);
		for (const text of allStrings(workflow())) {
			expect(text).not.toMatch(/secrets\s*[.[)]/);
			expect(text).not.toMatch(/github\.token/i);
			expect(text).not.toMatch(/github_token/i);
		}
	});

	test("every checkout has persist-credentials: false", () => {
		const checkouts = allSteps().filter(
			(step) => step.uses === pinned("actions/checkout"),
		);
		expect(checkouts.length).toBe(jobs().length);
		for (const checkout of checkouts) {
			expect(asObj(checkout.with, "checkout with")["persist-credentials"]).toBe(
				false,
			);
		}
	});
});

describe("CI workflow: what code it runs", () => {
	test("every uses: is a pinned action from the pin table (exact SHA)", () => {
		const uses = allValuesOf(workflow(), "uses");
		expect(uses.length).toBeGreaterThan(0);
		const allowed = ACTIONS.map(pinned);
		for (const value of uses) expect(allowed).toContain(value);
	});

	test("every uses: line carries the pin table's tag in its trailing comment", () => {
		const lines = rawText()
			.split("\n")
			.filter((line) => /\buses\s*:/.test(line));
		expect(lines.length).toBe(allValuesOf(workflow(), "uses").length);
		const allowed = ACTIONS.map(
			(action) => `- uses: ${pinned(action)} # ${PINS[action].tag}`,
		);
		for (const line of lines) expect(allowed).toContain(line.trim());
	});

	test("each action gets only its allowlisted with: keys", () => {
		for (const step of allSteps()) {
			if (step.uses === undefined) continue;
			const action = ACTIONS.find((a) => step.uses === pinned(a));
			expect(action, String(step.uses)).toBeDefined();
			const keys = Object.keys(asObj(step.with ?? {}, "with"));
			for (const key of keys) {
				expect(WITH_KEYS[action as Action], `${action} with ${key}`).toContain(
					key,
				);
			}
		}
	});

	test("every job has a timeout-minutes", () => {
		for (const [id, j] of jobs()) {
			const minutes = j["timeout-minutes"];
			expect(
				typeof minutes === "number" && Number.isInteger(minutes) && minutes > 0,
				`job ${id} timeout-minutes`,
			).toBe(true);
		}
	});

	test("node comes from .nvmrc and pnpm is the packageManager version", () => {
		for (const step of allSteps()) {
			if (step.uses === pinned("actions/setup-node")) {
				expect(step.with).toEqual({
					"node-version-file": ".nvmrc",
					"package-manager-cache": false,
				});
			}
			if (step.uses === pinned("pnpm/action-setup")) {
				expect(step.with).toEqual({ version: pnpmVersion() });
			}
		}
	});

	test("every pnpm install is exactly `pnpm install --frozen-lockfile`", () => {
		const installs = allSteps()
			.flatMap((step) => logicalLines(runText(step)))
			.filter((line) =>
				/\bpnpm\s+(i|install|add|up|update|import|fetch)\b/.test(line),
			);
		expect(installs.length).toBe(2);
		for (const line of installs) {
			expect(line).toBe("pnpm install --frozen-lockfile");
		}
	});

	test("every npm install is exactly the mobile lockfile install, scripts off", () => {
		const npm = allSteps()
			.flatMap((step) => logicalLines(runText(step)))
			.filter((line) => /\bnpm\b|\bnpx\b|\byarn\b/.test(line));
		expect(npm).toEqual([
			MOBILE_INSTALL,
			"npm --prefix mobile run typecheck",
			"npm --prefix mobile test",
			MOBILE_CONFIG_CHECK,
		]);
	});

	test("the mobile scripts CI runs are the typecheck and jest, and its lockfile is committed", () => {
		const mobile = asObj(
			JSON.parse(readFileSync(join(ROOT, "mobile", "package.json"), "utf8")),
			"mobile/package.json",
		);
		const scripts = asObj(mobile.scripts, "mobile scripts");
		expect(scripts.typecheck).toBe("tsc --noEmit");
		expect(scripts.test).toBe("jest");
		expect(scripts["config:check"]).toBe("node scripts/check_config.mjs");
		// The config check sets EXPO_OFFLINE itself and downloads nothing.
		const check = readFileSync(
			join(ROOT, "mobile", "scripts", "check_config.mjs"),
			"utf8",
		);
		expect(check).toContain('EXPO_OFFLINE: "1"');
		expect(check).not.toMatch(/\bfetch\(|https?:\/\/|\bnpx\b|\bcurl\b/);
		// Hold-to-talk (D-158) needs the microphone: the check requires RECORD_AUDIO to stay
		// allowed, and still requires storage and overlay permissions to be blocked (D-163).
		const listed = (name: string) =>
			(new RegExp(`const ${name} = \\[([^\\]]*)\\]`).exec(check)?.[1] ?? "")
				.split(",")
				.map((p) => p.trim().replace(/^"|"$/g, ""))
				.filter((p) => p !== "");
		expect(listed("MUST_BLOCK").sort()).toEqual([
			"android.permission.READ_EXTERNAL_STORAGE",
			"android.permission.SYSTEM_ALERT_WINDOW",
		]);
		expect(listed("MUST_ALLOW")).toEqual(["android.permission.RECORD_AUDIO"]);
		for (const hook of [
			"preinstall",
			"install",
			"postinstall",
			"prepare",
			"pretest",
			"posttest",
			"pretypecheck",
			"posttypecheck",
			"preconfig:check",
			"postconfig:check",
		])
			expect(scripts[hook], hook).toBeUndefined();
		const lock = asObj(
			JSON.parse(
				readFileSync(join(ROOT, "mobile", "package-lock.json"), "utf8"),
			),
			"mobile/package-lock.json",
		);
		expect(lock.lockfileVersion).toBe(3);
	});

	test("only the gitleaks install step downloads anything, and nothing pipes into a shell", () => {
		for (const step of allSteps()) {
			for (const line of logicalLines(runText(step))) {
				expect(line).not.toMatch(/\|\s*(sudo\s+)?(ba|z|k|da)?sh\b/);
				if (!isGitleaksInstall(step)) {
					expect(line).not.toMatch(/\b(curl|wget)\b/);
				}
			}
		}
	});

	test("outside the gitleaks install, each run line is one plain command (no ||, &&, ;, |, $( ), backtick)", () => {
		for (const step of allSteps()) {
			if (isGitleaksInstall(step)) continue;
			for (const line of logicalLines(runText(step))) {
				expect(line).not.toMatch(/\|\||&&|;|\||\$\(|`/);
			}
		}
	});
});

describe("CI workflow: the checks it runs", () => {
	const commandLines = () =>
		allSteps().flatMap((step) => logicalLines(runText(step)));

	test.each([
		"pnpm check",
		"pnpm sim:all",
		"pnpm audit --prod",
		"pnpm audit --audit-level high",
		"pnpm test:pg",
		MOBILE_INSTALL,
		"npm --prefix mobile run typecheck",
		"npm --prefix mobile test",
		MOBILE_CONFIG_CHECK,
	])("runs %s as a whole line", (command) => {
		expect(commandLines()).toContain(command);
	});

	test("the gate runs pnpm check before pnpm sim:all", () => {
		const lines = steps(job("gate")).flatMap((step) =>
			logicalLines(runText(step)),
		);
		const check = lines.indexOf("pnpm check");
		expect(check).toBeGreaterThanOrEqual(0);
		expect(lines.indexOf("pnpm sim:all")).toBeGreaterThan(check);
	});

	test("the scan line equals the `pnpm secrets` script exactly, over full history", () => {
		const scan = secretsScript();
		expect(scan).toBe("gitleaks detect --no-banner --redact");
		const secretsSteps = steps(job("secrets"));
		expect(secretsSteps.at(-1)?.run).toBe(scan);
		expect(secretsSteps[0]?.with).toEqual({
			"persist-credentials": false,
			"fetch-depth": 0,
		});
	});
});

describe("CI workflow: the gitleaks install", () => {
	const install = (): string => {
		const found = allSteps().filter(isGitleaksInstall);
		expect(found.length).toBe(1);
		return runText(found[0] as Obj);
	};

	test("is exactly the expected script", () => {
		expect(install()).toBe(GITLEAKS_INSTALL);
	});

	test("downloads the pinned version from the official release URL, on the curl line itself", () => {
		const lines = logicalLines(install());
		expect(lines[0]).toBe(`version=${GITLEAKS_VERSION}`);
		expect(lines[1]).toBe(`archive="gitleaks_\${version}_linux_x64.tar.gz"`);
		expect(lines.filter((line) => /\bcurl\b/.test(line))).toEqual([
			GITLEAKS_CURL,
		]);
	});

	test("verifies the pinned sha256 before anything is unpacked, with nothing that can mask a failure", () => {
		const script = install();
		const lines = logicalLines(script);
		const check = lines.indexOf(GITLEAKS_CHECK);
		expect(check).toBeGreaterThan(lines.indexOf(GITLEAKS_CURL));
		const isTar = (line: string) => /(^|[\s;&|(])tar(\s|$)/.test(line);
		expect(lines.slice(0, check).filter(isTar)).toEqual([]);
		expect(lines.slice(check).filter(isTar).length).toBe(1);
		expect(script).not.toMatch(/\|\||&&|;|\$\(|`|http:\/\//);
	});
});

describe("CI workflow: the PostgreSQL service", () => {
	test("is the one service, exactly as allowlisted (pinned image, trust auth, TCP health check)", () => {
		expect(job("postgres").services).toEqual({
			postgres: {
				image: POSTGRES_IMAGE,
				env: { POSTGRES_HOST_AUTH_METHOD: "trust" },
				ports: ["5432:5432"],
				options: POSTGRES_OPTIONS,
			},
		});
	});

	test("the only image anywhere is the pinned postgres:17 digest", () => {
		expect(allValuesOf(workflow(), "image")).toEqual([POSTGRES_IMAGE]);
		expect(allValuesOf(workflow(), "services").length).toBe(1);
	});

	test("no password appears anywhere (keys, values, decoded escapes)", () => {
		for (const text of allStrings(workflow())) {
			expect(text).not.toMatch(/passw(or)?d/i);
		}
	});

	test("test:pg points at the service on loopback as the default role, no password, no query", () => {
		const step = steps(job("postgres")).find(
			(s) => s.run === "pnpm test:pg",
		) as Obj;
		expect(step.env).toEqual({ PG_TEST_ADMIN_URL });
		const url = new URL(PG_TEST_ADMIN_URL);
		expect(url.hostname).toBe("127.0.0.1");
		expect(url.username).toBe("postgres");
		expect(url.password).toBe("");
		expect(url.search).toBe("");
	});
});
