import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { parse as parseYaml, stringify } from "yaml";
import { SystemClock } from "../adapters/clock/system.js";
import { RandomIdGenerator } from "../adapters/ids/random.js";
import {
	DEFAULT_BUSINESS_CONFIG_PATH,
	loadBusinessConfig,
} from "../config/business.js";
import type { ServiceDeps } from "../services/deps.js";
import { activateNegotiationPolicy } from "../services/owner/negotiation_policy.js";
import {
	deactivateNegotiationPolicy,
	listNegotiationPolicies,
	previewNegotiationPolicy,
	saveDraftNegotiationPolicy,
} from "../services/owner/negotiation_policy_admin.js";
import {
	isDirectRun,
	openDatabase,
	refuseSchemaBehind,
} from "./open_database.js";
import { runCli } from "./run_cli.js";

/**
 * `pnpm policy:activate <file> --by <name> [--confirm]`, `pnpm policy:deactivate --by <name>`,
 * `pnpm policy:show [--rules]`: the owner's switch for negotiation, on this machine only.
 * Negotiation is off until a version is activated here, and public code cannot import any of
 * it. The running receptionist reads the active version on each offer, so no restart is needed.
 * The file is YAML (or JSON) in the shape of src/domain/pricing/policy_schema.ts; the client's
 * real prices do not belong in the repository.
 */
export interface NegotiationPolicyContext {
	deps: ServiceDeps;
	stdout(text: string): void;
	stderr(text: string): void;
}

const USAGE = [
	"usage: pnpm policy:activate <policy file> --by <owner's name> [--confirm]",
	"       pnpm policy:deactivate --by <owner's name>",
	"       pnpm policy:show [--rules]",
	"",
].join("\n");

type Command =
	| { name: "activate"; path: string; by: string; confirm: boolean }
	| { name: "deactivate"; by: string }
	| { name: "show"; rules: boolean };

function readCommand(argv: string[]): Command | undefined {
	try {
		const { values, positionals } = parseArgs({
			args: argv,
			options: {
				by: { type: "string" },
				confirm: { type: "boolean", default: false },
				rules: { type: "boolean", default: false },
			},
			allowPositionals: true,
			strict: true,
		});
		const [name, path, ...rest] = positionals;
		const by = values.by?.trim() ?? "";
		if (rest.length > 0) return undefined;
		if (name === "activate" && path !== undefined && by !== "")
			return { name, path, by, confirm: values.confirm === true };
		if (path !== undefined) return undefined;
		if (name === "deactivate" && by !== "") return { name, by };
		if (name === "show") return { name, rules: values.rules === true };
		return undefined;
	} catch {
		return undefined;
	}
}

/** The parsed document, or undefined with one line said; never the file's content. */
function readPolicyFile(
	path: string,
	ctx: NegotiationPolicyContext,
): { rules: unknown } | undefined {
	try {
		return { rules: parseYaml(readFileSync(path, "utf8")) as unknown };
	} catch {
		ctx.stderr("policy: the file cannot be read as YAML or JSON.\n");
		return undefined;
	}
}

type Refusal =
	| { code: "invalid_policy"; issues: string[] }
	| { code: "catalog_issues"; issues: { code: string; sku: string }[] }
	| { code: "version_used"; version: number }
	| { code: "not_found" | "not_draft" };

function explain(refused: Refusal): string {
	if (refused.code === "invalid_policy")
		return `policy: refused, the file is not a valid policy:\n${refused.issues.map((i) => `- ${i}\n`).join("")}`;
	if (refused.code === "catalog_issues")
		return `policy: refused, it does not fit the active catalog:\n${refused.issues.map((i) => `- ${i.code} ${i.sku}\n`).join("")}`;
	if (refused.code === "version_used")
		return `policy: refused, version ${refused.version} was already used; give the file a new version number.\n`;
	return `policy: refused (${refused.code}).\n`;
}

async function activate(
	command: Extract<Command, { name: "activate" }>,
	ctx: NegotiationPolicyContext,
): Promise<number> {
	const { deps } = ctx;
	const file = readPolicyFile(command.path, ctx);
	if (file === undefined) return 1;
	const refuse = (refused: Refusal): number => {
		ctx.stderr(explain(refused));
		return 1;
	};
	const checked = await previewNegotiationPolicy(deps, file.rules);
	if (!checked.ok) return refuse(checked.error);
	if (!command.confirm) {
		ctx.stdout(
			`policy: dry run, nothing changed. version ${checked.value.version} (${checked.value.currency}) is valid and fits the active catalog. Re-run with --confirm to turn negotiation on with it.\n`,
		);
		return 0;
	}
	const draft = await saveDraftNegotiationPolicy(deps, file.rules);
	if (!draft.ok) return refuse(draft.error);
	const done = await activateNegotiationPolicy(deps, {
		policy_id: draft.value.policy_id,
		approved_by: command.by,
	});
	if (!done.ok) return refuse(done.error);
	const retired =
		done.value.retired_version === null
			? ""
			: ` Version ${done.value.retired_version} is retired.`;
	ctx.stdout(
		`policy: negotiation is ON with version ${done.value.version}, approved by ${command.by}.${retired} Every agreement still waits for the owner.\n`,
	);
	return 0;
}

async function show(
	withRules: boolean,
	ctx: NegotiationPolicyContext,
): Promise<number> {
	const all = await listNegotiationPolicies(ctx.deps);
	const active = all.find((row) => row.status === "active");
	ctx.stdout(
		active === undefined
			? "Negotiation is OFF: no policy version is active. Every offer is passed to the owner.\n"
			: `Negotiation is ON: version ${active.version}, approved by ${active.approvedBy ?? "nobody"} at ${active.approvedAt?.toISOString() ?? "no time"}.\n`,
	);
	for (const row of all)
		ctx.stdout(`  version ${row.version}: ${row.status}\n`);
	if (withRules && active !== undefined) ctx.stdout(stringify(active.rules));
	return 0;
}

export async function runNegotiationPolicy(
	argv: string[],
	ctx: NegotiationPolicyContext,
): Promise<number> {
	const command = readCommand(argv);
	if (command === undefined) {
		ctx.stderr(USAGE);
		return 2;
	}
	if (command.name === "activate") return activate(command, ctx);
	if (command.name === "show") return show(command.rules, ctx);
	const retired = await deactivateNegotiationPolicy(ctx.deps);
	ctx.stdout(
		retired === undefined
			? "policy: negotiation was already off.\n"
			: `policy: negotiation is OFF; version ${retired.version} is retired.\n`,
	);
	return 0;
}

async function main(): Promise<void> {
	const handle = await openDatabase(process.env, { profile: "batch" });
	try {
		process.exitCode = await runNegotiationPolicy(process.argv.slice(2), {
			deps: {
				db: handle.db,
				clock: new SystemClock(),
				ids: new RandomIdGenerator(),
				config: loadBusinessConfig(DEFAULT_BUSINESS_CONFIG_PATH),
			},
			stdout: (text) => process.stdout.write(text),
			stderr: (text) => process.stderr.write(text),
		});
	} finally {
		await handle.close();
	}
}

if (isDirectRun(import.meta.url))
	await runCli("policy", refuseSchemaBehind("policy", main));
