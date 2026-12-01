// FROZEN (D-149 rule 2; third security review F2; RED written by the test author). Implementers may
// not edit this file.
//
// F2: before the first pairing a spoken yes on terminal typing can plant a process that later runs
// `owner:pair` under `script` (a TTY), sets the computer-off flag itself, and pairs its own key or
// rewrites Bobby's phone row. The TTY check, the flag and the task check cannot tell Bobby from
// such a process. Rule 2 (D-149): `owner:pair` and `owner:unpair` require a macOS user-presence
// check before they act: `sudo -v` (Touch ID if enabled, else the account password, typed by Bobby;
// the agent never has it; nothing is stored).
//
// Pinned here:
//   1. Both take a dep `presence: () => Promise<boolean>` (the real one in main runs `sudo -v`). It is
//      called after the TTY, flag and task checks (never when one of them refused) and before
//      anything is started or removed (`start` / `unpair`), and before the code is shown.
//   2. `false` or a throw: exit 1, a message naming Touch ID or the Mac password, nothing started or
//      removed, no code shown, the computer-off flag not taken (a flag that was there stays; no
//      `set`, no `clear`).
//   3. `true`: it proceeds as before (exit 0, once).
//   4. The fingerprint (D-149 rule 2, "the Mac prints the new key's fingerprint"): `owner:pair` exits
//      right after printing the code, before the phone completes the pairing (the code lives 10
//      minutes; waiting for it is F4, not pinned). So the CHOICE here is: the server's pairing answer
//      and the audit line carry the stored `key_id` (pair_key_id_d149.test.ts), and `owner:pair`'s
//      output tells Bobby to compare the fingerprint (key_id) the phone shows with the one this Mac
//      recorded. Pinned loosely: the success output names the fingerprint and the phone.
//
// Interfaces assumed (extending D-148's, pair_mac_off.test.ts):
//   runOwnerPair({ isTty, write, start, computerOff, tasksRunning,
//                  presence: () => Promise<boolean> }): Promise<number>
//   runOwnerUnpair({ isTty, write, unpair, computerOff, tasksRunning,
//                    presence: () => Promise<boolean> }): Promise<number>
// On a refusal the function may return 1 or (for a throw) reject; a rejection counts as non-zero.
import { describe, expect, test } from "vitest";

interface ComputerOffFlag {
	isSet(): boolean;
	set(): void;
	clear(): void;
}

/** A fixture code: never a pairing code of a running instance. */
const CODE = "fixture-pair-code-CCCCCCCCCC";

type Runner = (deps: Record<string, unknown>) => Promise<number>;

async function runnerOf(
	file: "owner_pair" | "owner_unpair",
	name: "runOwnerPair" | "runOwnerUnpair",
): Promise<Runner> {
	const module = (file === "owner_pair"
		? await import("../../../src/cli/owner_pair.js")
		: await import("../../../src/cli/owner_unpair.js")) as unknown as Record<
		string,
		unknown
	>;
	const fn = module[name];
	if (typeof fn !== "function")
		throw new Error(`src/cli/${file}.ts exports no ${name}`);
	return fn as Runner;
}

function flagStore(initial: boolean) {
	let present = initial;
	const calls: string[] = [];
	const store: ComputerOffFlag = {
		isSet() {
			calls.push("isSet");
			return present;
		},
		set() {
			calls.push("set");
			present = true;
		},
		clear() {
			calls.push("clear");
			present = false;
		},
	};
	return { store, present: () => present, calls };
}

interface Case {
	readonly label: string;
	readonly file: "owner_pair" | "owner_unpair";
	readonly fn: "runOwnerPair" | "runOwnerUnpair";
	readonly action: "start" | "unpair";
	readonly answer: () => unknown;
	readonly done: RegExp;
}

const CASES: readonly Case[] = [
	{
		label: "owner:pair",
		file: "owner_pair",
		fn: "runOwnerPair",
		action: "start",
		answer: () => ({
			code: CODE,
			expires_at: new Date("2030-01-07T15:10:00.000Z"),
			qr_url: `nick://pair?v=1&c=${CODE}`,
		}),
		done: new RegExp(CODE),
	},
	{
		label: "owner:unpair",
		file: "owner_unpair",
		fn: "runOwnerUnpair",
		action: "unpair",
		answer: () => ({ removed: true, voided: 1 }),
		done: /removed/i,
	},
];

type Presence = () => Promise<boolean>;

function harness(
	c: Case,
	options: {
		isTty?: boolean;
		flag?: ComputerOffFlag;
		tasksRunning?: () => Promise<boolean>;
		presence?: Presence;
	} = {},
) {
	const out: string[] = [];
	const order: string[] = [];
	let acted = 0;
	let asked = 0;
	const deps: Record<string, unknown> = {
		isTty: options.isTty ?? true,
		write: (text: string) => void out.push(text),
		computerOff: options.flag ?? flagStore(true).store,
		tasksRunning: async () => {
			order.push("tasks");
			return (await options.tasksRunning?.()) ?? false;
		},
		presence: async () => {
			asked++;
			order.push("presence");
			return (options.presence ?? (async () => true))();
		},
		[c.action]: async () => {
			acted++;
			order.push("act");
			return c.answer();
		},
	};
	return {
		deps,
		output: () => out.join(""),
		acted: () => acted,
		asked: () => asked,
		order,
	};
}

async function exitOf(c: Case, deps: Record<string, unknown>) {
	const run = await runnerOf(c.file, c.fn);
	try {
		return await run(deps);
	} catch {
		return -1;
	}
}

const NAMES_PRESENCE = /touch id|password/i;

describe.each(CASES)(
	"D-149 rule 2: $label needs Bobby's presence at the Mac",
	(c) => {
		test("presence says no: exit 1, names Touch ID or the password, nothing done, no code, the flag untouched", async () => {
			const flag = flagStore(true);
			const h = harness(c, { flag: flag.store, presence: async () => false });
			expect(await exitOf(c, h.deps)).toBe(1);
			expect(h.asked()).toBe(1);
			expect(h.acted()).toBe(0);
			expect(h.output()).toMatch(NAMES_PRESENCE);
			expect(h.output()).not.toContain(CODE);
			expect(flag.calls).not.toContain("set");
			expect(flag.calls).not.toContain("clear");
			expect(flag.present()).toBe(true);
		});

		test("presence throws (sudo missing, cancelled): refused (fail closed), nothing done, no code, the flag untouched", async () => {
			const flag = flagStore(true);
			const h = harness(c, {
				flag: flag.store,
				presence: async () => {
					throw new Error("fixture: sudo could not run");
				},
			});
			expect(await exitOf(c, h.deps)).not.toBe(0);
			expect(h.acted()).toBe(0);
			expect(h.output()).toMatch(NAMES_PRESENCE);
			expect(h.output()).not.toContain(CODE);
			expect(flag.calls).not.toContain("set");
			expect(flag.calls).not.toContain("clear");
			expect(flag.present()).toBe(true);
		});

		test("presence is asked after the task check and before the work starts", async () => {
			const h = harness(c);
			expect(await exitOf(c, h.deps)).toBe(0);
			expect(h.order).toEqual(["tasks", "presence", "act"]);
		});

		test("presence says yes: asked once, then it proceeds as before, exit 0, once", async () => {
			const h = harness(c);
			expect(await exitOf(c, h.deps)).toBe(0);
			expect(h.asked()).toBe(1);
			expect(h.acted()).toBe(1);
			expect(h.output()).toMatch(c.done);
		});

		test("no TTY: refused first; presence never asked", async () => {
			const h = harness(c, { isTty: false });
			expect(await exitOf(c, h.deps)).toBe(1);
			expect(h.asked()).toBe(0);
			expect(h.acted()).toBe(0);
		});

		test("Mac control on (no flag): refused; presence never asked", async () => {
			const h = harness(c, { flag: flagStore(false).store });
			expect(await exitOf(c, h.deps)).toBe(1);
			expect(h.asked()).toBe(0);
			expect(h.acted()).toBe(0);
		});

		test("a task running: refused; presence never asked", async () => {
			const h = harness(c, { tasksRunning: async () => true });
			expect(await exitOf(c, h.deps)).toBe(1);
			expect(h.asked()).toBe(0);
			expect(h.acted()).toBe(0);
		});
	},
);

describe("D-149 rule 2: owner:pair tells Bobby to compare the key's fingerprint", () => {
	test("the success output names the fingerprint and says the phone shows it, after the code", async () => {
		const c = CASES[0];
		if (c === undefined) throw new Error("no case");
		const h = harness(c);
		expect(await exitOf(c, h.deps)).toBe(0);
		const output = h.output();
		expect(output).toMatch(/fingerprint/i);
		const after = output.slice(output.indexOf(CODE));
		expect(after).toMatch(
			/fingerprint[^\n]*\bphone\b|\bphone\b[^\n]*fingerprint/i,
		);
	});
});
