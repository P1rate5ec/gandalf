// F-02, fix round 1, F6 and F5: what src/cli/testdrive_follow_ups.ts wires together. The module's own
// `main` runs, with the real page, loop, engine, control and stoppable wait, over an embedded
// database. Only the edges of the process are fakes: the server and its lock session, the port it
// would listen on, the signals it would be sent, and its exit.
// Each of the review's six mutants (a one-line fault in `main`) is named at the test that fails for it.
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";
import { FOLLOW_UP_CLOCK_LOCK } from "../../../src/db/session_lock.js";
import type { ServiceDeps } from "../../../src/services/deps.js";
import { readBeats } from "../../../src/services/heartbeats.js";
import { createTestDatabase, type TestDatabase } from "../../support/db.js";

const PORT = 4999;
const HOST = `127.0.0.1:${PORT}`;
/** A hang guard only. */
const GUARD = { timeout: 30_000, interval: 20 };

type Lock = { held(): Promise<boolean>; release(): Promise<void> };
/** What the mocks below reach: the world of the test that is running. */
const edge = vi.hoisted(() => ({
	main: undefined as undefined | (() => Promise<void>),
	handle: undefined as unknown,
	lock: undefined as undefined | (() => Promise<unknown>),
	lockArgs: [] as unknown[],
	app: undefined as unknown,
	passAt: [] as Date[],
	duringPass: undefined as undefined | (() => Promise<void>),
	order: [] as string[],
}));

vi.mock("../../../src/cli/run_cli.js", async (actual) => ({
	...(await actual<object>()),
	runCli: async (name: string, main: () => Promise<void>) => {
		if (name === "follow-ups") edge.main = main;
	},
}));
vi.mock("../../../src/cli/open_database.js", async (actual) => ({
	...(await actual<object>()),
	isDirectRun: (url: string) => url.includes("testdrive_follow_ups"),
	openDatabase: async () => edge.handle,
}));
vi.mock("../../../src/db/session_lock.js", async (actual) => ({
	...(await actual<object>()),
	takeSessionLock: async (...args: unknown[]) => {
		edge.lockArgs.push(args);
		edge.order.push("lock asked");
		return edge.lock?.();
	},
}));
vi.mock("../../../src/http/phone/due_app.js", async (actual) => {
	const real =
		await actual<typeof import("../../../src/http/phone/due_app.js")>();
	return {
		...real,
		buildDueApp: (deps: Parameters<typeof real.buildDueApp>[0]) => {
			const app = real.buildDueApp(deps);
			edge.app = app;
			app.listen = (async () => {
				edge.order.push("listening");
				return "";
			}) as never;
			const close = app.close.bind(app);
			app.close = (async () => {
				edge.order.push("page closed");
				await close();
			}) as never;
			return app;
		},
	};
});
vi.mock("../../../src/services/follow_ups/run.js", async (actual) => {
	const real =
		await actual<typeof import("../../../src/services/follow_ups/run.js")>();
	return {
		...real,
		runFollowUps: async (...args: Parameters<typeof real.runFollowUps>) => {
			edge.passAt.push(args[1].now);
			edge.order.push("pass");
			await edge.duringPass?.();
			const done = await real.runFollowUps(...args);
			edge.order.push("pass done");
			return done;
		},
	};
});
vi.mock("../../../src/services/office/test_drive_seed.js", () => ({
	seedTestDriveOffice: async () => false,
}));

const gates: (() => void)[] = [];
function gate() {
	let open: () => void = () => undefined;
	const opened = new Promise<void>((done) => {
		open = done;
	});
	gates.push(() => open());
	return { opened, open: () => open() };
}
const held = (over: Partial<Lock> = {}): Lock => ({
	held: async () => true,
	release: async () => {
		edge.order.push("lock released");
	},
	...over,
});

let database: TestDatabase;
let said = "";
let signals: Map<string, () => void>;
let rejections: unknown[];
const onRejection = (reason: unknown) => void rejections.push(reason);
let baseline: ((...args: unknown[]) => void)[] = [];

beforeAll(async () => {
	await import("../../../src/cli/testdrive_follow_ups.js");
	expect(edge.main).toBeDefined();
});
beforeEach(async () => {
	database = await createTestDatabase();
	said = "";
	signals = new Map();
	rejections = [];
	Object.assign(edge, {
		handle: {
			db: database.db,
			close: async () => {
				edge.order.push("database closed");
			},
		},
		lock: async () => held(),
		lockArgs: [],
		app: undefined,
		passAt: [],
		duringPass: undefined,
		order: [],
	});
	vi.stubEnv("TESTDRIVE", "1");
	vi.stubEnv("NODE_ENV", "test");
	vi.stubEnv("DATABASE_URL", "postgres://nobody@127.0.0.1:1/gandalf_testdrive");
	vi.stubEnv("FOLLOW_UPS_PORT", String(PORT));
	vi.stubEnv("SITE_LINK_SECRET", "");
	vi.stubEnv("TESTDRIVE_BUSINESS_FILE", "");
	const once = process.once.bind(process);
	vi.spyOn(process, "once").mockImplementation(((
		name: string,
		run: () => void,
	) => {
		if (name !== "SIGINT" && name !== "SIGTERM")
			return once(name as "exit", run);
		signals.set(name, run);
		return process;
	}) as never);
	vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
		edge.order.push(`exit ${code}`);
	}) as never);
	for (const stream of [process.stdout, process.stderr])
		vi.spyOn(stream, "write").mockImplementation(((text: string) => {
			said += String(text);
			return true;
		}) as never);
	baseline = process.listeners("unhandledRejection") as never;
	process.removeAllListeners("unhandledRejection");
	process.on("unhandledRejection", onRejection);
});
afterEach(async () => {
	// Whatever the test left waiting is ended, down to its exit (a fake one), before the real exit
	// is put back.
	for (const open of gates.splice(0)) open();
	const exits = () => edge.order.filter((what) => what === "exit 0").length;
	const before = exits();
	const end = signals.get("SIGTERM");
	end?.();
	if (end !== undefined)
		await vi.waitFor(() => expect(exits()).toBeGreaterThan(before), GUARD);
	process.removeAllListeners("unhandledRejection");
	for (const one of baseline) process.on("unhandledRejection", one);
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	await database.close();
});

const until = (done: () => void | Promise<void>) => vi.waitFor(done, GUARD);
/** Up and listening; a `main` that fails, or never listens, fails here. */
async function started(): Promise<void> {
	if (edge.main === undefined) throw new Error("no main");
	const listening = until(() => expect(edge.order).toContain("listening"));
	await Promise.race([edge.main(), listening]);
	await listening;
}
const page = () => edge.app as FastifyInstance;
// Only `db` is read.
const beat = async () =>
	(await readBeats({ db: database.db } as ServiceDeps)).clock;
async function advance(minutes: number): Promise<void> {
	const res = await page().inject({
		method: "POST",
		url: "/advance",
		payload: `minutes=${minutes}`,
		headers: {
			host: HOST,
			origin: `http://${HOST}`,
			"content-type": "application/x-www-form-urlencoded",
		},
	});
	expect(res.statusCode).toBe(303);
}
/** The page's own sentence after an action. */
async function saying(): Promise<string> {
	const { body } = await page().inject({ url: "/", headers: { host: HOST } });
	return /<p class="said" role="status">([\s\S]*?)<\/p>/.exec(body)?.[1] ?? "";
}

describe("the loop beside the page", () => {
	// Mutants: the loop not started; awaited before `listen` (the lock here never answers).
	test("the page is up while the clock still waits for its lock, and the loop has asked for it", async () => {
		const never = gate();
		edge.lock = async () => {
			await never.opened;
			return held();
		};
		await started();
		expect(edge.order).toContain("lock asked");
		expect(edge.lockArgs).toEqual([
			[
				expect.objectContaining({
					connectionString: "postgres://nobody@127.0.0.1:1/gandalf_testdrive",
				}),
				FOLLOW_UP_CLOCK_LOCK,
			],
		]);
		expect(edge.passAt).toEqual([]);
		never.open();
		await until(() => expect(edge.order).toContain("pass done"));
	});

	// Mutant: `pass:` dropped (the pass at real time: what the moved clock made due never goes).
	// The other way too: the heartbeat at the moved time, which the pages read as a wrong clock.
	test("the pass is at the moved clock, the heartbeat at the real one", async () => {
		const locked = gate();
		edge.lock = async () => {
			await locked.opened;
			return held();
		};
		const before = Date.now();
		await started();
		await advance(1440);
		locked.open();
		await until(async () =>
			expect(await beat()).toMatchObject({ last_ok_at: expect.any(Date) }),
		);
		const after = Date.now();
		const DAY = 24 * 3_600_000;
		expect(edge.passAt[0]?.getTime()).toBeGreaterThanOrEqual(before + DAY);
		expect(edge.passAt[0]?.getTime()).toBeLessThanOrEqual(after + DAY);
		const read = await beat();
		for (const at of [
			(read as { last_ok_at: Date }).last_ok_at,
			(read as { updated_at: Date }).updated_at,
		]) {
			expect(at.getTime()).toBeGreaterThanOrEqual(before);
			expect(at.getTime()).toBeLessThanOrEqual(after);
		}
	});

	// Mutant: not stopped on a signal (the loop sits in its minute, the process never ends).
	test.each(["SIGINT", "SIGTERM"])(
		"%s while it waits its minute: stopped, lock let go, page, database, exit",
		async (signal) => {
			await started();
			await until(async () =>
				expect(await beat()).toMatchObject({ last_ok_at: expect.any(Date) }),
			);
			const passes = edge.passAt.length;
			signals.get(signal)?.();
			await until(() => expect(edge.order.at(-1)).toBe("exit 0"));
			expect(edge.order.slice(-4)).toEqual([
				"lock released",
				"page closed",
				"database closed",
				"exit 0",
			]);
			expect(edge.passAt).toHaveLength(passes);
		},
	);

	// Mutant: closed without waiting for the pass (its database goes away under it).
	test("a signal in the middle of a pass: the pass is finished and written down first", async () => {
		const reached = gate();
		const go = gate();
		edge.duringPass = async () => {
			reached.open();
			await go.opened;
		};
		await started();
		await until(() => expect(edge.order).toContain("pass"));
		await reached.opened;
		signals.get("SIGINT")?.();
		// What Ctrl-C under `pnpm testdrive` gives: both.
		signals.get("SIGTERM")?.();
		for (let turn = 0; turn < 20; turn++)
			await new Promise((next) => setImmediate(next));
		expect(edge.order).not.toContain("page closed");
		expect(edge.order).not.toContain("database closed");
		expect(edge.order.some((what) => what.startsWith("exit"))).toBe(false);
		go.open();
		await until(() => expect(edge.order).toContain("exit 0"));
		const at = (what: string) => edge.order.indexOf(what);
		expect(at("pass done")).toBeGreaterThan(-1);
		expect(at("pass done")).toBeLessThan(at("lock released"));
		expect(at("lock released")).toBeLessThan(at("page closed"));
		expect(at("page closed")).toBeLessThan(at("database closed"));
		expect(at("database closed")).toBeLessThan(at("exit 0"));
		expect(await beat()).toMatchObject({ last_ok_at: expect.any(Date) });
		expect(rejections).toEqual([]);
	});

	// Mutant: `.catch` removed (an unhandled rejection ends the test drive's page; and a signal after
	// it would never close anything).
	test("a lock that cannot be asked for: one line of class and code, the page stays, a signal still ends it", async () => {
		edge.lock = async () => {
			throw Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1"), {
				code: "ECONNREFUSED",
			});
		};
		await started();
		await until(() => expect(said).toMatch(/^clock: failed: .+$/m));
		for (let turn = 0; turn < 20; turn++)
			await new Promise((next) => setImmediate(next));
		expect(rejections).toEqual([]);
		expect(said).not.toContain("connect ECONNREFUSED 127.0.0.1:1");
		expect(
			(await page().inject({ url: "/", headers: { host: HOST } })).statusCode,
		).toBe(200);
		signals.get("SIGTERM")?.();
		await until(() => expect(edge.order.at(-1)).toBe("exit 0"));
		expect(edge.order).toContain("database closed");
	});

	test("another clock has the lock: it says so, the page stays, a signal still ends it", async () => {
		edge.lock = async () => undefined;
		await started();
		await until(() =>
			expect(said).toContain("another clock is already running"),
		);
		expect(
			(await page().inject({ url: "/", headers: { host: HOST } })).statusCode,
		).toBe(200);
		expect(edge.passAt).toEqual([]);
		signals.get("SIGINT")?.();
		await until(() => expect(edge.order.at(-1)).toBe("exit 0"));
	});
});

/* Fix round 1, F5: with no loop running nothing goes by itself, so a promise of minutes is false. */
describe("what the page says after the clock moved", () => {
	async function moved(): Promise<string> {
		await advance(60);
		const words = await saying();
		expect(words).toContain("The clock moved.");
		expect(words).not.toContain("Nothing goes out until");
		return words;
	}
	// Catches: the sentence fixed at the start of the process, or said whatever became of the loop.
	test.each<[string, () => void, RegExp]>([
		[
			"another clock has the lock",
			() => {
				edge.lock = async () => undefined;
			},
			/already running/,
		],
		[
			"the lock cannot be asked for",
			() => {
				edge.lock = async () => {
					throw new Error("no");
				};
			},
			/clock: failed/,
		],
		[
			"its session is lost",
			() => {
				edge.lock = async () => held({ held: async () => false });
			},
			/lock session was lost/,
		],
		[
			"its heartbeat table is not there",
			() => {
				edge.lock = async () => {
					await database.db.execute(sql`drop table process_heartbeats`);
					return held();
				};
			},
			/refusing to start/,
		],
	])("%s: no minutes promised", async (_name, fault, line) => {
		fault();
		await started();
		await until(() => expect(said).toMatch(line));
		expect(await moved()).not.toMatch(/minute/i);
	});

	// The same before the loop has the lock. Catches: "running" said because it was started.
	test("still waiting for the lock: no minutes promised", async () => {
		const never = gate();
		edge.lock = async () => {
			await never.opened;
			return held();
		};
		await started();
		expect(await moved()).not.toMatch(/minute/i);
		never.open();
		await until(() => expect(edge.order).toContain("pass done"));
	});

	// Catches a fix that says nothing useful at all: the person still has a button.
	test("running or not, it offers the run and is labelled", async () => {
		await started();
		await until(async () =>
			expect(await beat()).toMatchObject({ last_ok_at: expect.any(Date) }),
		);
		const words = await moved();
		expect(words).toContain("SIMULATED, NOT SENT");
		expect(words).toMatch(/\brun\b/i);
	});

	// `pnpm clock` is the real database's; here it would not bring the test drive's clock back.
	test("a lost session in the test drive does not send a person to pnpm clock", async () => {
		edge.lock = async () => held({ held: async () => false });
		await started();
		await until(() => expect(said).toContain("lock session was lost"));
		expect(said).not.toContain("pnpm clock");
	});
});
