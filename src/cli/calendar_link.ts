import { SystemClock } from "../adapters/clock/system.js";
import { RandomIdGenerator } from "../adapters/ids/random.js";
import type { ServiceDeps } from "../services/deps.js";
import {
	createCalendarLink,
	revokeCalendarLink,
	showCalendarLink,
} from "../services/owner/calendar_links.js";
import {
	isDirectRun,
	openDatabase,
	refuseSchemaBehind,
} from "./open_database.js";
import { runCli } from "./run_cli.js";
import { businessFor } from "./testdrive_business.js";

export interface CalendarLinkContext {
	deps: ServiceDeps;
	stdout(text: string): void;
	stderr(text: string): void;
}

const USAGE = "usage: pnpm calendar:link create | revoke | show\n";

/** `pnpm calendar:link`: the owner's own command. The link is printed once, on "create". */
export async function runCalendarLink(
	argv: string[],
	ctx: CalendarLinkContext,
): Promise<number> {
	const [command, ...more] = argv;
	if (more.length > 0 || command === undefined) {
		ctx.stderr(USAGE);
		return 2;
	}
	if (command === "create") {
		const made = await createCalendarLink(ctx.deps);
		if (!made.ok) {
			ctx.stderr(
				"calendar:link: website.address is not set in the business configuration, so there is no address to link to. Nothing was made.\n",
			);
			return 1;
		}
		const details = ctx.deps.config.website.calendar_details;
		ctx.stdout(
			`${made.replaced > 0 ? "The old link has stopped working. " : ""}Your calendar link, shown this once:\n\n  ${made.link}\n\nAnyone who has it can read your visits (${details === "full" ? "names, phones, addresses and purposes" : "first names and areas only"}). To end it: pnpm calendar:link revoke\n`,
		);
		return 0;
	}
	if (command === "revoke") {
		const ended = await revokeCalendarLink(ctx.deps);
		ctx.stdout(
			ended === 0
				? "calendar:link: there was no live link.\n"
				: "calendar:link: the link has stopped working.\n",
		);
		return 0;
	}
	if (command === "show") {
		const live = await showCalendarLink(ctx.deps);
		ctx.stdout(
			live === undefined
				? "calendar:link: there is no live link.\n"
				: `calendar:link: one live link, made ${live.created_at.toISOString()}, last read ${live.last_used_at?.toISOString() ?? "never"} (to the hour). The link itself is not stored.\n`,
		);
		return 0;
	}
	ctx.stderr(USAGE);
	return 2;
}

async function main(): Promise<void> {
	const config = businessFor(process.env);
	if (typeof config === "string") {
		process.stderr.write(`calendar:link: ${config}\n`);
		process.exitCode = 1;
		return;
	}
	const handle = await openDatabase(process.env, { profile: "batch" });
	try {
		process.exitCode = await runCalendarLink(process.argv.slice(2), {
			deps: {
				db: handle.db,
				clock: new SystemClock(),
				ids: new RandomIdGenerator(),
				config,
			},
			stdout: (text) => process.stdout.write(text),
			stderr: (text) => process.stderr.write(text),
		});
	} finally {
		await handle.close();
	}
}

if (isDirectRun(import.meta.url))
	await runCli("calendar:link", refuseSchemaBehind("calendar:link", main));
