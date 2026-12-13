import { parseArgs } from "node:util";
import {
	applyRuntimeGrants,
	connectGrantClient,
	isAllowedRoleName,
	OwnerRoleNotFoundError,
	type RuntimeKind,
} from "../db/runtime_role.js";
import { isDirectRun } from "./open_database.js";

export interface GrantClient {
	query(
		text: string,
		values?: unknown[],
	): Promise<{ rows: Record<string, unknown>[] }>;
	end(): Promise<void>;
}

type Io = { stdout(text: string): void; stderr(text: string): void };

const PREFIX = "db:grant-runtime: ";
const USAGE = `${PREFIX}usage: pnpm db:grant-runtime --runtime <role> --owner <role> [--office] (DATABASE_URL connects as the owner role)\n`;
/** Driver and network codes look like this (ECONNREFUSED, 42501); anything else is not printed. */
const PRINTABLE_CODE = /^[A-Z0-9_]{1,32}$/;
const PRINTABLE_CLASS = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

const ARGS = {
	options: {
		runtime: { type: "string" },
		owner: { type: "string" },
		office: { type: "boolean" },
	},
	strict: true,
	allowPositionals: false,
	tokens: true,
} as const;

/** `--runtime <role> --owner <role>`, and `--office` at most once, in any order; else undefined. */
function parseRoles(
	argv: string[],
): { runtime_role: string; owner_role: string; kind: RuntimeKind } | undefined {
	try {
		const { values, tokens } = parseArgs({ ...ARGS, args: argv });
		const counts = new Map<string, number>();
		for (const token of tokens) {
			if (token.kind === "option-terminator") return undefined;
			if (token.kind === "option") {
				counts.set(token.name, (counts.get(token.name) ?? 0) + 1);
			}
		}
		if (
			counts.get("runtime") !== 1 ||
			counts.get("owner") !== 1 ||
			(counts.get("office") ?? 0) > 1
		) {
			return undefined;
		}
		const { runtime, owner } = values;
		if (typeof runtime !== "string" || typeof owner !== "string") {
			return undefined;
		}
		return {
			runtime_role: runtime,
			owner_role: owner,
			kind: values.office === true ? "office" : "public",
		};
	} catch {
		return undefined;
	}
}

/** The error's code, or its class name; never its message, which can name the host. */
function describeError(error: unknown): string {
	for (const candidate of [error, (error as { cause?: unknown })?.cause]) {
		const code = (candidate as { code?: unknown } | undefined)?.code;
		if (typeof code === "string" && PRINTABLE_CODE.test(code)) return code;
	}
	const name =
		error instanceof Error ? error.constructor.name || error.name : undefined;
	return typeof name === "string" && PRINTABLE_CLASS.test(name)
		? name
		: "unknown error";
}

/**
 * `pnpm db:grant-runtime --runtime <role> --owner <role> [--office]`: applies the ten grant
 * statements for the runtime role (`--office`: the inspection UI's role, which may also write
 * the owner's records and delete from its five tables, D-162), as the owner (DATABASE_URL), in one transaction,
 * refusing a runtime role that is secretly privileged. Never prints DATABASE_URL and
 * never creates a role or a password. Returns the exit code.
 */
export async function runGrantRuntime(
	argv: string[],
	env: Readonly<Record<string, string | undefined>>,
	io: Io,
	connect: (
		connectionString: string,
		env: Readonly<Record<string, string | undefined>>,
	) => Promise<GrantClient> = connectGrantClient,
): Promise<number> {
	const parsed = parseRoles(argv);
	if (parsed === undefined) {
		io.stderr(USAGE);
		return 1;
	}
	const { kind, ...roles } = parsed;
	for (const [flag, name] of [
		["--runtime", roles.runtime_role],
		["--owner", roles.owner_role],
	] as const) {
		if (!isAllowedRoleName(name)) {
			io.stderr(
				`${PREFIX}${flag} is not a valid role name (lower-case letters, digits and _, at most 63 characters, not starting with pg_)\n`,
			);
			return 1;
		}
	}
	if (roles.runtime_role === roles.owner_role) {
		io.stderr(`${PREFIX}--runtime and --owner must be different roles\n`);
		return 1;
	}
	const connectionString = env.DATABASE_URL;
	if (!connectionString) {
		io.stderr(
			`${PREFIX}DATABASE_URL is required but not set (connect as the owner role)\n`,
		);
		return 1;
	}

	let client: GrantClient;
	try {
		client = await connect(connectionString, env);
	} catch (error) {
		io.stderr(`${PREFIX}failed (${describeError(error)})\n`);
		return 1;
	}
	try {
		const outcome = await applyRuntimeGrants(client, roles, kind);
		if (outcome.ok) {
			io.stdout(
				`${PREFIX}${outcome.statements} statements applied for ${roles.runtime_role}\n`,
			);
			return 0;
		}
		const problems = outcome.problems.join(", ");
		io.stderr(
			outcome.stage === "before"
				? `${PREFIX}refused before applying: ${problems}\n`
				: `${PREFIX}rolled back; still unsafe after the grants: ${problems}\n`,
		);
		return 1;
	} catch (error) {
		io.stderr(
			error instanceof OwnerRoleNotFoundError
				? `${PREFIX}refused before applying: owner_role_not_found\n`
				: `${PREFIX}failed (${describeError(error)})\n`,
		);
		return 1;
	} finally {
		await client.end().catch(() => undefined);
	}
}

if (isDirectRun(import.meta.url)) {
	process.exitCode = await runGrantRuntime(process.argv.slice(2), process.env, {
		stdout: (text) => process.stdout.write(text),
		stderr: (text) => process.stderr.write(text),
	});
}
