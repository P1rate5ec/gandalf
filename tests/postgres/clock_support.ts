// F-02: what the clock's two real-server files share. Each world is a scratch database with the
// real grants; `url()` is the connection string of one of its roles (never printed).
import { ManualClock } from "../../src/adapters/clock/manual.js";
import { RandomIdGenerator } from "../../src/adapters/ids/random.js";
import type { ClockContext } from "../../src/cli/clock.js";
import { parseBusinessConfig } from "../../src/config/business.js";
import {
	applyRuntimeGrants,
	type RuntimeKind,
} from "../../src/db/runtime_role.js";
import type { SessionLock } from "../../src/db/session_lock.js";
import type { ServiceDeps } from "../../src/services/deps.js";
import { setSetting } from "../../src/services/follow_ups/owner_switches.js";
import {
	approved,
	CONFIG,
	completedJob,
	contactWith,
	HOUR,
	must,
	on,
	START,
	type World,
} from "../integration/follow_ups/support.js";
import { createScratchPg, type ScratchPg } from "./support.js";

export const ADMIN = process.env.PG_TEST_ADMIN_URL as string;

/** The scratch database as the admin login, or as the role under test. */
export function urlOf(scratch: ScratchPg, as?: "runtime"): string {
	const url = new URL(ADMIN);
	url.pathname = `/${scratch.database}`;
	if (as !== undefined)
		url.searchParams.set("options", `-c role=${scratch.runtime_role}`);
	return url.toString().replace(/\+/g, "%20");
}

export async function grant(
	scratch: ScratchPg,
	kind: RuntimeKind,
): Promise<void> {
	const c = await scratch.client("owner");
	try {
		const done = await applyRuntimeGrants(
			c,
			{ runtime_role: scratch.runtime_role, owner_role: scratch.owner_role },
			kind,
		);
		if (!done.ok) throw new Error("the grants were refused");
	} finally {
		await c.end();
	}
}

export async function scratchWith(kind: RuntimeKind): Promise<ScratchPg> {
	const scratch = await createScratchPg(ADMIN);
	try {
		await grant(scratch, kind);
		return scratch;
	} catch (error) {
		await scratch.drop();
		throw error;
	}
}

/** Services over one role's own pool, on a clock the test moves. */
export function depsOf(
	scratch: ScratchPg,
	as: "owner" | "runtime",
	clock = new ManualClock(START),
): ServiceDeps & { clock: ManualClock } {
	return {
		db: scratch.connect(as, 2).db,
		clock,
		ids: new RandomIdGenerator(),
		config: parseBusinessConfig(CONFIG),
	};
}

/** Function 3 on and one job due for it, written as the owner of the tables. */
export async function dueJob(
	owner: ServiceDeps & { clock: ManualClock },
): Promise<void> {
	const w = {
		deps: { ...owner, close: async () => undefined },
		now: () => owner.clock.now(),
		advance: (ms: number) => owner.clock.advance(ms),
	} as unknown as World;
	for (const [key, value] of Object.entries({
		quiet_hours: { start: "21:00", end: "08:00" },
		per_trigger_per_day: 50,
		review_wait_minutes: 60,
		review_link: "https://reviews.example/leave",
	}))
		await must(setSetting(owner, { key, value }));
	await approved(w, "review_after_completion");
	const contact = await contactWith(w);
	await completedJob(w, contact.id);
	w.advance(2 * HOUR);
	await on(w, 3);
}

export function clockCtx(
	deps: ServiceDeps,
	lock: () => Promise<SessionLock | undefined>,
	over: Partial<ClockContext> = {},
): ClockContext & { said: string } {
	const out = (text: string) => {
		c.said += text;
	};
	const c = {
		said: "",
		deps,
		lock,
		wait: async () => false,
		stopped: () => false,
		stdout: out,
		stderr: out,
		...over,
	};
	return c;
}

/** Ends the session that holds this database's clock lock, and waits until it is gone. */
export async function killHolder(
	scratch: ScratchPg,
	namespace: number,
): Promise<number> {
	const holder =
		"from pg_locks where locktype = 'advisory' and database = (select oid from pg_database where datname = current_database()) and classid = $1::bigint::oid and objid = 1 and objsubid = 2 and granted";
	const killed = await scratch.admin(
		`select pg_terminate_backend(pid) ${holder}`,
		[namespace],
	);
	while ((await scratch.admin(`select 1 ${holder}`, [namespace])).length > 0)
		await new Promise((done) => setTimeout(done, 20));
	return killed.length;
}

export function gate(): { opened: Promise<void>; open(): void } {
	let open: () => void = () => undefined;
	const opened = new Promise<void>((done) => {
		open = done;
	});
	return { opened, open };
}
