/**
 * `pnpm testdrive [--fresh] [--no-voice] [--no-open]`: everything needed to try the receptionist
 * on this machine, in one command. Run it in the shell that holds ANTHROPIC_API_KEY.
 *
 * It starts, as separate processes (the two worlds stay apart, CLAUDE.md invariant 1):
 *   the voice box   local speech, when var/voice/.venv exists          127.0.0.1:4399
 *   the brain       fictional business, real model                     127.0.0.1:4300
 *   the test phone  the page to talk on                                127.0.0.1:4310
 *   the inspection  the CRM, when Bobby has created its login          127.0.0.1:4301
 *   the follow-ups  the engine's clock and SIMULATED outbox            127.0.0.1:4311
 *   the owner       the owner's assistant, by voice, real model        127.0.0.1:4320
 *   the website     the public site of the fictional business          127.0.0.1:4330
 *   the phone API   the owner's phone app's server (pair: pnpm phone:pair) 127.0.0.1:4340
 * over its own database `gandalf_testdrive` on the local test PostgreSQL (port 54329).
 * The model key is handed to the brain and the owner process only. Each has its own token, made
 * here, at random, for this run, and never printed. Ctrl-C stops everything. `--fresh` drops and re-creates
 * the test drive's own database first.
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { macStatus } from "../adapters/computer/mac_driver.js";
import { trustHelp } from "../domain/computer_use/mac_policy.js";
import { isDirectRun } from "./open_database.js";
import { loadTestdriveBusiness, testdriveCopy } from "./testdrive_business.js";
import { childIsUp, takenPort } from "./testdrive_ports.js";

const DATABASE = "gandalf_testdrive";
const PG_PORT = "54329";
const PG_BIN = "/opt/homebrew/opt/postgresql@17/bin";
const VENV = "var/voice/.venv/bin/python";
const TESTDRIVE_PHOTOS = "var/testdrive/photos";
const MAC_HELPER = "var/bin/mac_computer";
const BUSINESS_FILE = "var/testdrive/business.yaml";
const PORTS = {
	brain: 4300,
	admin: 4301,
	phone: 4310,
	due: 4311,
	voice: 4399,
	owner: 4320,
	site: 4330,
	phone_api: 4340,
} as const;
/**
 * What a child may take from the shell, by exact name: anything else there, every secret and
 * every switch of real sending included, reaches no child unless the plan below gives it.
 */
const FROM_SHELL = {
	everyone: [
		"PATH",
		"HOME",
		"USER",
		"LOGNAME",
		"SHELL",
		"TMPDIR",
		"LANG",
		"LC_ALL",
		"LC_CTYPE",
		"TERM",
		"__CF_USER_TEXT_ENCODING",
		"NODE_OPTIONS",
		"NODE_EXTRA_CA_CERTS",
		"DATABASE_CONNECT_TIMEOUT_MS",
		"DATABASE_STATEMENT_TIMEOUT_MS",
		"DATABASE_LOCK_TIMEOUT_MS",
		"DATABASE_READ_DEADLINE_MS",
		"DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS",
		"DATABASE_MAINTENANCE_TIMEOUT_MS",
	],
	brain: ["LLM_REFUSAL_FALLBACKS", "REPLY_JUDGE_MODEL", "REPLY_JUDGE_EFFORT"],
	admin: ["ADMIN_LOGIN_FILE"],
	voice: [
		"VOICEBOX_KOKORO",
		"VOICEBOX_VOICE",
		"VOICEBOX_SPEED",
		"VOICEBOX_WHISPER",
		"VOICEBOX_HINT",
		"VOICEBOX_PHONON_VOICE",
		"VOICEBOX_TTS",
		"VOICEBOX_STT",
		"VOICEBOX_ONLINE",
		"HF_HOME",
		"HF_HUB_CACHE",
		"XDG_CACHE_HOME",
	],
	owner: [
		"OWNER_AGENT_LLM_TIMEOUT_MS",
		"OWNER_AGENT_SKILLS_DIR",
		"OWNER_AGENT_WORKSPACE",
		"OWNER_STOCK_DESCRIBER_MODEL",
		"OWNER_BRIEFING_AT",
		"OWNER_DEBRIEF_AT",
	],
	// The owner's own choice of where the phone API listens (docs/runbooks/phone.md).
	phone_api: [
		"OWNER_AGENT_LLM_TIMEOUT_MS",
		"OWNER_AGENT_SKILLS_DIR",
		"OWNER_AGENT_WORKSPACE",
		"OWNER_STOCK_DESCRIBER_MODEL",
		"PHONE_API_ALLOWED_HOSTS",
		"PHONE_API_HOST",
	],
} as const;

function fromShell(source: Env, names: readonly string[]): Env {
	return Object.fromEntries(
		names.flatMap((name) =>
			source[name] === undefined ? [] : [[name, source[name]]],
		),
	);
}

type Env = Record<string, string | undefined>;

export interface TestdrivePlan {
	readonly brain: Env;
	readonly phone: Env;
	readonly admin: Env;
	readonly due: Env;
	readonly voice: Env;
	readonly owner: Env;
	readonly site: Env;
	readonly phone_api: Env;
}

/**
 * The environment of each process. Only the brain's and the owner's two (the assistant and the
 * phone API, which answers the phone's Ask) hold the model key. Pure.
 */
export function planEnvironments(
	source: Env,
	options: {
		token: string;
		owner_token: string;
		/** The website's own token: it opens the web chat of the brain and nothing else. */
		site_token: string;
		/** The key of the booking links: the website checks what the follow-ups write. */
		link_secret: string;
		user: string;
		voice: boolean;
		admin: boolean;
	},
): TestdrivePlan {
	// Only the real provider answers, unless a test says out loud that a stand-in does.
	const standIn = source.TESTDRIVE_STAND_IN === "1";
	const model_access: Env = {
		ANTHROPIC_API_KEY: source.ANTHROPIC_API_KEY,
		...(standIn ? fromShell(source, ["ANTHROPIC_BASE_URL"]) : {}),
	};
	const model = source.TESTDRIVE_MODEL || "claude-sonnet-5-5";
	const base: Env = {
		...fromShell(source, FROM_SHELL.everyone),
		TESTDRIVE: "1",
		NODE_ENV: "development",
		DATABASE_URL: `postgres://${options.user}@127.0.0.1:${PG_PORT}/${DATABASE}`,
		DATABASE_MIGRATE: "auto",
		LOG_LEVEL: source.LOG_LEVEL || "warn",
		LLM_MODEL: model,
		BRAIN_PORT: String(PORTS.brain),
		BRAIN_HOST: "127.0.0.1",
		ADMIN_PORT: String(PORTS.admin),
		ADMIN_HOST: "127.0.0.1",
		// The copy the owner's assistant may change (the shipped fiction is never written).
		TESTDRIVE_BUSINESS_FILE: BUSINESS_FILE,
		...(options.voice ? { VOICEBOX_PORT: String(PORTS.voice) } : {}),
	};
	return {
		brain: {
			...base,
			...fromShell(source, FROM_SHELL.brain),
			...model_access,
			BRAIN_API_TOKEN: options.token,
			BRAIN_SITE_TOKEN: options.site_token,
			LLM_PROVIDER: "anthropic",
			LLM_EFFORT: source.LLM_EFFORT || "low",
			LLM_TIMEOUT_MS: source.LLM_TIMEOUT_MS || "15000",
			REPLY_JUDGE_TIMEOUT_MS: source.REPLY_JUDGE_TIMEOUT_MS || "4000",
			SPOOL_DIR: "var/testdrive/spool",
		},
		phone: {
			...base,
			BRAIN_API_TOKEN: options.token,
			PHONE_PORT: String(PORTS.phone),
			PHONE_MODEL_LABEL: standIn ? "STAND-IN, not Claude" : model,
			...(options.admin
				? { PHONE_INSPECTION_URL: `http://127.0.0.1:${PORTS.admin}/` }
				: {}),
		},
		admin: {
			...base,
			...fromShell(source, FROM_SHELL.admin),
			RESALE_DIR,
			DATABASE_MIGRATE: "off",
			SITE_LINK_SECRET: options.link_secret,
			PHOTO_DIR: TESTDRIVE_PHOTOS,
			// The same copy the other processes read and the owner's assistant may change.
			ADMIN_BUSINESS_CONFIG: BUSINESS_FILE,
			JOB_PHOTO_DIR: "var/testdrive/job_photos",
		},
		site: {
			...base,
			DATABASE_MIGRATE: "off",
			SITE_PORT: String(PORTS.site),
			BRAIN_SITE_TOKEN: options.site_token,
			SITE_LINK_SECRET: options.link_secret,
			PHOTO_DIR: TESTDRIVE_PHOTOS,
		},
		due: {
			...base,
			SITE_LINK_SECRET: options.link_secret,
			DATABASE_MIGRATE: "off",
			FOLLOW_UPS_PORT: String(PORTS.due),
		},
		voice: {
			...base,
			...fromShell(source, FROM_SHELL.voice),
			DATABASE_URL: undefined,
		},
		// Its own token, its own connection setting; nothing of the brain's. Real drivers are on
		// because each gated act still waits for the owner's yes.
		owner: {
			...base,
			...fromShell(source, FROM_SHELL.owner),
			...model_access,
			DATABASE_URL: undefined,
			LLM_MODEL: undefined,
			OWNER_DATABASE_URL: base.DATABASE_URL,
			OWNER_API_TOKEN: options.owner_token,
			OWNER_PORT: String(PORTS.owner),
			SITE_LINK_SECRET: options.link_secret,
			OWNER_BUSINESS_CONFIG: BUSINESS_FILE,
			OWNER_AGENT_MODEL: source.OWNER_AGENT_MODEL || "claude-sonnet-5-5",
			OWNER_AGENT_CHEAP_MODEL:
				source.OWNER_AGENT_CHEAP_MODEL || "claude-haiku-5-5",
			OWNER_AGENT_SHELL: source.OWNER_AGENT_SHELL ?? "sandbox",
			OWNER_AGENT_BROWSER: source.OWNER_AGENT_BROWSER ?? "chrome",
			// The owner's ruling (2026-11-24): his real Mac, once he allowed it (readyMac).
			OWNER_AGENT_COMPUTER: source.OWNER_AGENT_COMPUTER ?? "",
			RESALE_DIR,
			// Photos go to the model provider only when the owner sets this himself.
			OWNER_STOCK_DESCRIBER: source.OWNER_STOCK_DESCRIBER ?? "",
			OWNER_AGENT_SKILL_SEARCH: source.OWNER_AGENT_SKILL_SEARCH ?? "github",
		},
		// The owner's phone API: the owner's assistant as above, no page token, its own port.
		phone_api: {
			...base,
			...fromShell(source, FROM_SHELL.phone_api),
			...model_access,
			DATABASE_URL: undefined,
			LLM_MODEL: undefined,
			OWNER_DATABASE_URL: base.DATABASE_URL,
			PHONE_API_PORT: String(PORTS.phone_api),
			SITE_LINK_SECRET: options.link_secret,
			OWNER_BUSINESS_CONFIG: BUSINESS_FILE,
			OWNER_AGENT_MODEL: source.OWNER_AGENT_MODEL || "claude-sonnet-5-5",
			OWNER_AGENT_CHEAP_MODEL:
				source.OWNER_AGENT_CHEAP_MODEL || "claude-haiku-5-5",
			OWNER_AGENT_SHELL: source.OWNER_AGENT_SHELL ?? "sandbox",
			OWNER_AGENT_BROWSER: source.OWNER_AGENT_BROWSER ?? "chrome",
			OWNER_AGENT_COMPUTER: source.OWNER_AGENT_COMPUTER ?? "",
			RESALE_DIR,
			OWNER_STOCK_DESCRIBER: source.OWNER_STOCK_DESCRIBER ?? "",
			OWNER_AGENT_SKILL_SEARCH: source.OWNER_AGENT_SKILL_SEARCH ?? "github",
		},
	};
}

/**
 * How to pair the phone app with this test drive. The pairing code is Bobby's to make (CLAUDE.md
 * invariant 12): the test drive prints the command, it never makes one.
 */
export function phoneHelp(host: string, database_url: string): string {
	const base = `http://${host}:${PORTS.phone_api}/m/v1`;
	return [
		`  The phone API (SIMULATED, nothing real is sent): ${base}`,
		"  To pair the Gandalf app, run this in another terminal and scan the code:",
		`    OWNER_DATABASE_URL=${database_url} pnpm phone:pair --url ${base}`,
		host === "127.0.0.1"
			? "  (127.0.0.1 reaches it from a simulator on this computer; for a real phone see docs/runbooks/phone.md.)"
			: "",
	]
		.filter((line) => line !== "")
		.join("\n");
}

/** The fictional desk's photos, apart from the real one's folder. */
const RESALE_DIR = "var/testdrive/resale";

const out = (text: string): void => void process.stdout.write(`${text}\n`);

function postgres(tool: string, ...args: string[]): boolean {
	return (
		spawnSync(
			`${PG_BIN}/${tool}`,
			["-h", "127.0.0.1", "-p", PG_PORT, ...args],
			{ stdio: "ignore" },
		).status === 0
	);
}

function prepareDatabase(fresh: boolean): string | undefined {
	if (!postgres("pg_isready")) {
		if (!existsSync("var/pg17/PG_VERSION"))
			return "no test PostgreSQL under var/pg17 (see README, Real PostgreSQL proofs).";
		spawnSync(
			`${PG_BIN}/pg_ctl`,
			[
				"-D",
				"var/pg17",
				"-w",
				"-l",
				"var/pg17/server.log",
				"-o",
				`-p ${PG_PORT} -c listen_addresses=127.0.0.1 -c unix_socket_directories=`,
				"start",
			],
			{ stdio: "ignore" },
		);
		if (!postgres("pg_isready")) return "the test PostgreSQL did not start.";
	}
	if (fresh && !postgres("dropdb", "--if-exists", "--force", DATABASE))
		return "the test drive's database could not be dropped.";
	if (!postgres("psql", "-d", DATABASE, "-c", "select 1"))
		if (!postgres("createdb", DATABASE))
			return "the test drive's database could not be created.";
	return undefined;
}

const children: { name: string; child: ChildProcess }[] = [];
let stopping = false;

function start(
	name: string,
	command: string,
	args: string[],
	env: Env,
	needed: boolean,
): ChildProcess {
	const child = spawn(command, args, {
		env: env as NodeJS.ProcessEnv,
		stdio: ["ignore", "inherit", "inherit"],
	});
	children.push({ name, child });
	child.on("exit", (code) => {
		if (stopping) return;
		out(`testdrive: ${name} stopped (exit ${code ?? "signal"}).`);
		if (needed) stop(1);
	});
	return child;
}

function stop(code: number): void {
	if (stopping) return;
	stopping = true;
	for (const { child } of children) child.kill("SIGTERM");
	setTimeout(() => {
		for (const { child } of children)
			if (child.exitCode === null) child.kill("SIGKILL");
		process.exit(code);
	}, 4_000).unref();
	void Promise.all(
		children.map(({ child }) =>
			child.exitCode !== null || child.signalCode !== null
				? undefined
				: new Promise((resolve) => child.once("exit", resolve)),
		),
	).then(() => process.exit(code));
}

/** "mac" once macOS allows it; until then the owner keeps the browser. Grants nothing itself. */
function readyMac(): string {
	if (process.platform !== "darwin") return "";
	const built =
		existsSync(MAC_HELPER) ||
		spawnSync("pnpm", ["--silent", "mac:build"], { stdio: "ignore" }).status ===
			0;
	if (!built) {
		out("testdrive: the Mac helper could not be built; using the browser.");
		return "";
	}
	const seen = macStatus({ file: resolve(MAC_HELPER) });
	if (seen.trusted) return "mac";
	out(`testdrive: using the browser for now. ${trustHelp(seen.responsible)}`);
	return "";
}

/** Nothing is opened or announced on a port this run's own child does not hold. */
const until = (url: string, child: ChildProcess, seconds: number) =>
	childIsUp({ url, child, seconds, stopping: () => stopping });

/** Reads one line without echoing it; undefined when there is no terminal to ask in. */
async function askHidden(): Promise<string | undefined> {
	const { stdin } = process;
	if (!stdin.isTTY) return undefined;
	process.stdout.write("Anthropic API key (hidden): ");
	stdin.setRawMode(true);
	stdin.resume();
	stdin.setEncoding("utf8");
	return new Promise((resolve) => {
		let typed = "";
		const done = (value: string | undefined): void => {
			stdin.off("data", take);
			stdin.setRawMode(false);
			stdin.pause();
			out("");
			resolve(value);
		};
		const take = (chunk: string): void => {
			for (const ch of chunk) {
				const enter = ch === "\r" || ch === "\n";
				if (enter || ch === "\u0003" || ch === "\u0004") {
					done(enter ? typed.trim() : undefined);
					return;
				}
				if (ch === "\u007f") typed = typed.slice(0, -1);
				else if (ch >= " ") typed += ch;
			}
		};
		stdin.on("data", take);
	});
}

async function main(): Promise<void> {
	const { values } = parseArgs({
		options: {
			fresh: { type: "boolean", default: false },
			"no-voice": { type: "boolean", default: false },
			"no-open": { type: "boolean", default: false },
		},
		strict: true,
	});
	const fail = (text: string): void => {
		process.stderr.write(`testdrive: ${text}\n`);
		process.exitCode = 1;
	};
	if (process.env.NODE_ENV === "production")
		return fail("refusing to start with NODE_ENV=production.");
	// Held in this process's memory for the brain and the owner: never written, printed or logged.
	const key = process.env.ANTHROPIC_API_KEY || (await askHidden());
	if (!key)
		return fail(
			"ANTHROPIC_API_KEY is not set. Run this in your own terminal and paste it when asked.",
		);
	const voice = !values["no-voice"] && existsSync(VENV);
	const admin = existsSync(
		process.env.ADMIN_LOGIN_FILE || "var/admin_login.json",
	);
	const taken = await takenPort(
		Object.entries(PORTS)
			.filter(([name]) => name !== "voice" || voice)
			.filter(([name]) => name !== "admin" || admin)
			.map(([name, port]) => ({ name, port })),
	);
	if (taken !== undefined) return fail(taken);
	const business = loadTestdriveBusiness(testdriveCopy());
	const problem = prepareDatabase(values.fresh);
	if (problem !== undefined) return fail(problem);
	mkdirSync("var/testdrive/spool", { recursive: true, mode: 0o700 });

	const ownerToken = randomBytes(32).toString("hex");
	const plan = planEnvironments(
		{
			...process.env,
			ANTHROPIC_API_KEY: key,
			OWNER_AGENT_COMPUTER: process.env.OWNER_AGENT_COMPUTER ?? readyMac(),
		},
		{
			token: randomBytes(32).toString("hex"),
			owner_token: ownerToken,
			site_token: randomBytes(32).toString("hex"),
			link_secret: randomBytes(32).toString("hex"),
			user: process.env.USER ?? "postgres",
			voice,
			admin,
		},
	);
	for (const signal of ["SIGINT", "SIGTERM"] as const)
		process.on(signal, () => stop(0));

	const tsx = "node_modules/.bin/tsx";
	out(
		`testdrive: ${business.business.spoken_name} (fictional) on ${plan.brain.LLM_MODEL}. Starting.`,
	);
	let voicebox: ChildProcess | undefined;
	if (voice)
		voicebox = start(
			"the voice box",
			VENV,
			["scripts/voicebox/voicebox.py"],
			{
				...plan.voice,
				VOICEBOX_HINT:
					"A phone call to Birchline Builders about a cedar deck, fence, porch or pergola in Etobicoke, Toronto or Mississauga.",
			},
			false,
		);
	else out("testdrive: no voice box (var/voice/.venv); you can type instead.");
	const brain = start(
		"the brain",
		tsx,
		["src/cli/testdrive_brain.ts"],
		plan.brain,
		true,
	);
	if (!(await until(`http://127.0.0.1:${PORTS.brain}/healthz`, brain, 200))) {
		if (!stopping) {
			process.stderr.write("testdrive: the brain did not come up.\n");
			stop(1);
		}
		return;
	}
	spawnSync(tsx, ["src/cli/testdrive_resale.ts"], {
		env: plan.due as NodeJS.ProcessEnv,
		stdio: ["ignore", "inherit", "inherit"],
		timeout: 60_000,
	});
	if (admin)
		start(
			"the inspection",
			tsx,
			["src/cli/admin_server.ts"],
			plan.admin,
			false,
		);
	else
		out(
			"testdrive: the CRM is off: run `pnpm admin:set-login` once (you choose the login), then start this again.",
		);
	const due = start(
		"the follow-ups",
		tsx,
		["src/cli/testdrive_follow_ups.ts"],
		plan.due,
		false,
	);
	const assistant = start(
		"the owner",
		tsx,
		["src/cli/owner_server.ts"],
		plan.owner,
		false,
	);
	const phoneApi = start(
		"the phone API",
		tsx,
		["src/cli/phone_api_server.ts"],
		plan.phone_api,
		false,
	);
	const site = start(
		"the website",
		tsx,
		["src/cli/site_server.ts"],
		plan.site,
		false,
	);
	const phone = start(
		"the test phone",
		tsx,
		["src/cli/phone_server.ts"],
		plan.phone,
		true,
	);
	const url = `http://127.0.0.1:${PORTS.phone}/`;
	if (!(await until(url, phone, 60))) {
		if (!stopping) {
			process.stderr.write("testdrive: the test phone did not come up.\n");
			stop(1);
		}
		return;
	}
	if (
		voicebox !== undefined &&
		!(await until(`http://127.0.0.1:${PORTS.voice}/healthz`, voicebox, 120))
	)
		out("testdrive: the voice box is not ready yet; type until it is.");
	out(`\n  Ready. Talk to it at ${url}`);
	const dueUrl = `http://127.0.0.1:${PORTS.due}/`;
	out(
		(await until(dueUrl, due, 60))
			? `  What the follow-ups would say (SIMULATED, NOT SENT): ${dueUrl}`
			: "testdrive: the follow-ups page did not come up; everything else runs.",
	);
	const siteUrl = `http://127.0.0.1:${PORTS.site}/`;
	out(
		(await until(`${siteUrl}healthz`, site, 60))
			? `  The website: ${siteUrl}`
			: "testdrive: the website did not come up; everything else runs.",
	);
	const phoneHost = plan.phone_api.PHONE_API_HOST || "127.0.0.1";
	out(
		(await until(
			`http://${phoneHost}:${PORTS.phone_api}/m/v1/healthz`,
			phoneApi,
			60,
		))
			? phoneHelp(phoneHost, plan.phone_api.OWNER_DATABASE_URL ?? "")
			: "testdrive: the phone API did not come up; everything else runs.",
	);
	out("  Ctrl-C stops everything.\n");
	const owner = `http://127.0.0.1:${PORTS.owner}/`;
	const ownerUp = await until(`${owner}healthz`, assistant, 60);
	out(
		ownerUp
			? `  Your assistant: ${owner} (opens signed in)`
			: "testdrive: your assistant did not come up; everything else runs.",
	);
	if (values["no-open"]) return;
	spawn("open", ["-a", "Google Chrome", url], { stdio: "ignore" });
	// The page takes the token from the fragment, keeps it for the tab and clears the address.
	if (ownerUp)
		spawn("open", ["-a", "Google Chrome", `${owner}#token=${ownerToken}`], {
			stdio: "ignore",
		});
}

if (isDirectRun(import.meta.url)) await main();
