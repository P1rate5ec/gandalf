import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { resolve, sep } from "node:path";
import {
	ChromeDriver,
	chromeIsInstalled,
	launchChrome,
} from "../adapters/computer/chrome_driver.js";
import { MacComputer, macStatus } from "../adapters/computer/mac_driver.js";
import type { ComputerDriver, Shell } from "../adapters/computer/port.js";
import { SandboxedShell } from "../adapters/computer/sandboxed_shell.js";
import { SimulatedComputer } from "../adapters/computer/simulated.js";
import { FsWorkspace } from "../adapters/computer/workspace_fs.js";
import type { LlmClient } from "../adapters/llm/port.js";
import { paymentPortOf } from "../adapters/payments/from_settings.js";
import { ChildPractice } from "../adapters/practice/child.js";
import type { SkillCatalogue } from "../adapters/skills/port.js";
import {
	DiskSkillStore,
	GithubSkillCatalogue,
	LocalSkillCatalogue,
} from "../adapters/skills/store.js";
import { paymentsSettings } from "../config/payments_env.js";
import { MAC_HELP, trustHelp } from "../domain/computer_use/mac_policy.js";
import type {
	AssistantSurface,
	DriverState,
} from "../domain/owner_agent/surface.js";
import type { ServiceDeps } from "../services/deps.js";
import { createOwnerRegistry } from "../tools/owner/index.js";
import { resaleDevices } from "./resale_devices.js";
import { OwnerRunner } from "./runner.js";
import { createSurface } from "./surface.js";

/**
 * The owner's assistant, put together from local switches. A real driver is off until its
 * switch is set; the page shows which are on.
 *   OWNER_AGENT_WORKSPACE     the folder the agents work in (default var/owner_workspace)
 *   OWNER_AGENT_SHELL         "sandbox" turns on commands (macOS sandbox-exec); unset is off
 *   OWNER_AGENT_BROWSER       "chrome" turns on a real browser; unset is the simulated screen
 *   OWNER_AGENT_COMPUTER      "mac" turns on this Mac itself (needs pnpm mac:build and the
 *                             owner's own Accessibility permission); it wins over the browser
 *   OWNER_AGENT_SKILLS_DIR    a folder of SKILL.md folders; unset is none
 *   OWNER_AGENT_SKILL_SEARCH  "github" allows asking to search online; unset is off
 *   RESALE_DIR, OWNER_STOCK_DESCRIBER, OWNER_STOCK_DESCRIBER_MODEL: see resale_devices.ts
 */
export type Env = Readonly<Record<string, string | undefined>>;

export class OwnerSetupError extends Error {}

/** A folder the agents may own: never a home, a root, a repository or one of their parents. */
export function workspaceRoot(env: Env, repo: string, home: string): string {
	const wanted = resolve(
		repo,
		env.OWNER_AGENT_WORKSPACE || "var/owner_workspace",
	);
	mkdirSync(wanted, { recursive: true, mode: 0o700 });
	const root = realpathSync(wanted);
	const holds = (folder: string): boolean =>
		folder === root || folder.startsWith(root === sep ? sep : root + sep);
	const inside = (folder: string): boolean => root.startsWith(folder + sep);
	const vars = resolve(repo, "var");
	const under = inside(vars) ? vars : inside(home) ? home : "";
	const hidden = /\/\.[^/]+(\/|$)/.test(root.slice(under.length));
	if (
		holds(home) ||
		holds(repo) ||
		hidden ||
		(inside(repo) && !inside(vars)) ||
		// Another program's folder, or another checkout.
		existsSync(resolve(root, ".git", "HEAD"))
	)
		throw new OwnerSetupError(
			"OWNER_AGENT_WORKSPACE must be its own folder: not a home, a hidden folder, a repository or one of their parents",
		);
	return root;
}

const httpsText = async (
	url: string,
	signal: AbortSignal,
): Promise<{ status: number; text: string }> => {
	const answer = await fetch(url, {
		method: "GET",
		redirect: "error",
		headers: { accept: "application/json, text/plain" },
		signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
	});
	return { status: answer.status, text: await answer.text() };
};

export interface ComposeOptions {
	readonly deps: ServiceDeps;
	readonly env: Env;
	readonly repo: string;
	/** Where a confirmed fact is written; absent, the facts tools are withheld. */
	readonly business_file?: string;
	readonly llm?: LlmClient;
	readonly cheap_llm?: LlmClient;
	/** Names of what is missing, when there is no model. */
	readonly off_reason?: string;
	readonly killed?: () => boolean;
}

export interface ComposedOwner {
	readonly surface: AssistantSurface;
	readonly runner: OwnerRunner | undefined;
}

export function composeOwner(options: ComposeOptions): ComposedOwner {
	const { deps, env, repo } = options;
	const realRepo = realpathSync(repo);
	const root = workspaceRoot(env, realRepo, realpathSync(homedir()));
	const drivers: DriverState[] = [
		{ name: "Files", state: "on", note: "one workspace folder" },
	];

	let shell: Shell | undefined;
	if (
		env.OWNER_AGENT_SHELL === "sandbox" &&
		process.platform === "darwin" &&
		existsSync("/usr/bin/sandbox-exec")
	)
		shell = new SandboxedShell(root);
	drivers.push({
		name: "Commands",
		state: shell === undefined ? "off" : "on",
		note:
			shell === undefined
				? "set OWNER_AGENT_SHELL=sandbox"
				: "macOS sandbox, workspace only, no network without approval",
	});

	let computer: ComputerDriver = new SimulatedComputer();
	if (env.OWNER_AGENT_BROWSER === "chrome" && chromeIsInstalled())
		computer = new ChromeDriver(launchChrome);
	let state: DriverState["state"] =
		computer.kind === "simulated" ? "simulated" : "on";
	let note =
		computer.kind === "simulated"
			? "set OWNER_AGENT_BROWSER=chrome for a real browser, or OWNER_AGENT_COMPUTER=mac for this Mac"
			: "Chrome with a fresh profile; each page, click and key asks first";
	if (env.OWNER_AGENT_COMPUTER === "mac" && process.platform === "darwin") {
		const helper = { file: resolve(realRepo, "var/bin/mac_computer") };
		// The pages that approve: this assistant's own, and the inspection UI's.
		computer = new MacComputer({
			helper,
			own_ports: [
				Number(env.OWNER_PORT || 4320),
				Number(env.ADMIN_PORT || 4301),
			],
		});
		const seen = macStatus(helper);
		state = seen.built && seen.trusted ? "on" : "off";
		note = !seen.built
			? (MAC_HELP.not_built ?? "")
			: seen.trusted
				? "this Mac; looking is free, each click, key and typed text asks first"
				: trustHelp(seen.responsible);
	}
	drivers.push({ name: "Computer", state, note });

	const catalogues: SkillCatalogue[] = [];
	const folder = env.OWNER_AGENT_SKILLS_DIR ?? "";
	if (folder !== "" && existsSync(resolve(repo, folder)))
		catalogues.push(new LocalSkillCatalogue(resolve(repo, folder)));
	const online = env.OWNER_AGENT_SKILL_SEARCH === "github";
	if (online) catalogues.push(new GithubSkillCatalogue(httpsText));
	const quarantine = resolve(realRepo, "var/owner_skills");
	mkdirSync(quarantine, { recursive: true, mode: 0o700 });
	const killed =
		options.killed ??
		// The owner's switch: while this file exists nothing touches the computer.
		(() => existsSync(resolve(realRepo, "var/owner_computer_off")));
	const skills = new DiskSkillStore(catalogues, quarantine);
	drivers.push({
		name: "Skill search online",
		state: online ? "on" : "off",
		note: online
			? "one approval per task"
			: "set OWNER_AGENT_SKILL_SEARCH=github",
	});

	const resale = resaleDevices(env, realRepo);
	drivers.push(resale.state);
	const payments = paymentPortOf(paymentsSettings(env).settings);

	const runner =
		options.llm === undefined
			? undefined
			: new OwnerRunner({
					deps,
					llm: options.llm,
					...(options.cheap_llm === undefined
						? {}
						: { cheap_llm: options.cheap_llm }),
					registry: createOwnerRegistry(),
					devices: {
						workspace: new FsWorkspace(root),
						computer,
						skills,
						resale: resale.devices,
						...(shell === undefined ? {} : { shell }),
						computerKilled: killed,
						// D-181: pay links, off unless Bobby set a provider and its key.
						...(payments === undefined ? {} : { payments }),
						...(options.business_file === undefined
							? {}
							: {
									business_file: resolve(repo, options.business_file),
									practice: new ChildPractice({
										repo: realRepo,
										business_file: resolve(repo, options.business_file),
										env,
									}),
								}),
					},
				});
	const surface = createSurface({
		deps,
		drivers,
		skills,
		...(runner === undefined ? {} : { runner }),
		...(options.off_reason === undefined
			? {}
			: { off_reason: options.off_reason }),
	});
	return {
		runner,
		surface: {
			...surface,
			async close() {
				await surface.close();
				await computer.close();
			},
		},
	};
}
