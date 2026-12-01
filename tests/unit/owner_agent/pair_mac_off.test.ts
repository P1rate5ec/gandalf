// FROZEN (D-148, closes FL-211; RED written by the test author). Implementers may not edit this file.
// `pnpm owner:pair` and `pnpm owner:unpair` run only while the owner agent's Mac control is off:
// before any phone is paired a spoken yes approves terminal typing, so the agent could start a pairing
// by a spelling the word filter misses, read the code off the screen and pair its own key (FL-211).
//
// Rule (D-148):
//   1. Both refuse to start (exit 1, nothing started or removed) while Mac control is on (no
//      `var/owner_computer_off` flag) or any owner task is running, with plain words telling Bobby to
//      say "stop" first. A task check that cannot answer refuses (fail closed). The TTY refusal stays
//      first and consults neither (no database, no flag).
//   2. While they run they hold the computer-off flag: after the check they take the hold; a flag that
//      is gone by then (removed after the check, by Bobby or a script) is put back, and removed again
//      at exit only because they set it. A flag that was there stays, on every path: success, a thrown
//      error after the start, a terminal that fails while the code is shown.
//   3. They set a terminal title (OSC 0 or 2) holding OWN_NAME ("Nick AI OS"), before the code or the
//      removal, so the window is an approval surface (approval_surface / isOwnPage refuse it).
//
// Interfaces assumed (extending the existing seams; `write` is the one terminal writer and also
// carries the title escape):
//   interface ComputerOffFlag { isSet(): boolean; set(): void; clear(): void }
//   runOwnerPair({ isTty, write, start, computerOff: ComputerOffFlag,
//                  tasksRunning: () => Promise<boolean> }): Promise<number>
//   runOwnerUnpair({ isTty, write, unpair, computerOff: ComputerOffFlag,
//                    tasksRunning: () => Promise<boolean> }): Promise<number>
// On a thrown error after the start the function may reject or return non-zero; either way the flag
// rule holds.
import { describe, expect, test } from "vitest";
import type { ActScene } from "../../../src/domain/computer_use/act_judge.js";
import {
	DEFAULT_OWN_PORTS,
	touchesApprovalSurface,
} from "../../../src/domain/computer_use/approval_surface.js";
import {
	isOwnPage,
	OWN_NAME,
} from "../../../src/domain/computer_use/mac_policy.js";
import type { ComputerAction } from "../../../src/domain/computer_use/policy.js";

interface ComputerOffFlag {
	isSet(): boolean;
	set(): void;
	clear(): void;
}

/** A fixture code: never a pairing code of a running instance. */
const CODE = "fixture-pair-code-BBBBBBBBBB";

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

/**
 * The flag as a fake store. `vanish`: the flag is there at the first read (the check) and gone
 * right after it, as if removed between the check and the hold.
 */
function flagStore(initial: boolean, vanish = false) {
	let present = initial;
	let reads = 0;
	const calls: string[] = [];
	const store: ComputerOffFlag = {
		isSet() {
			reads++;
			calls.push("isSet");
			const seen = present;
			if (vanish && reads === 1) present = false;
			return seen;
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

const untouchable: ComputerOffFlag = {
	isSet: () => {
		throw new Error("the flag was read before the TTY refusal");
	},
	set: () => {
		throw new Error("the flag was set before the TTY refusal");
	},
	clear: () => {
		throw new Error("the flag was cleared before the TTY refusal");
	},
};

interface Case {
	readonly label: string;
	readonly file: "owner_pair" | "owner_unpair";
	readonly fn: "runOwnerPair" | "runOwnerUnpair";
	/** The name of the dep that starts the work, and what it answers. */
	readonly action: "start" | "unpair";
	readonly answer: () => unknown;
	/** What the output says once the work was done. */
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

function harness(
	c: Case,
	options: {
		isTty?: boolean;
		flag: ComputerOffFlag;
		tasksRunning?: () => Promise<boolean>;
		/** Runs inside the action, before it answers (or throws). */
		during?: (output: string) => void;
		throws?: boolean;
	},
) {
	const out: string[] = [];
	let calls = 0;
	const deps: Record<string, unknown> = {
		isTty: options.isTty ?? true,
		write: (text: string) => void out.push(text),
		computerOff: options.flag,
		tasksRunning: options.tasksRunning ?? (async () => false),
		// D-149 rule 2 (amended by the test author): Bobby is present (pair_presence_d149.test.ts).
		presence: async () => true,
		[c.action]: async () => {
			calls++;
			options.during?.(out.join(""));
			if (options.throws === true)
				throw new Error("fixture: the database went away");
			return c.answer();
		},
	};
	return { deps, output: () => out.join(""), calls: () => calls };
}

/** Runs it; a rejection counts as a non-zero exit. */
async function exitOf(c: Case, deps: Record<string, unknown>) {
	const run = await runnerOf(c.file, c.fn);
	try {
		return await run(deps);
	} catch {
		return -1;
	}
}

const SAY_STOP = /\bsay\b[^\n]*\bstop\b/i;

describe.each(CASES)(
	"D-148 rule 1: $label refuses while the agent can act",
	(c) => {
		test("Mac control on (no flag): exit 1, tells Bobby to say stop, nothing done, the flag not touched", async () => {
			const flag = flagStore(false);
			const h = harness(c, { flag: flag.store });
			expect(await exitOf(c, h.deps)).toBe(1);
			expect(h.calls()).toBe(0);
			expect(h.output()).toMatch(SAY_STOP);
			expect(h.output()).not.toContain(CODE);
			expect(flag.calls).not.toContain("set");
			expect(flag.present()).toBe(false);
		});

		test("an owner task is running (flag present): exit 1, tells Bobby to say stop, nothing done, the flag stays", async () => {
			const flag = flagStore(true);
			const h = harness(c, {
				flag: flag.store,
				tasksRunning: async () => true,
			});
			expect(await exitOf(c, h.deps)).toBe(1);
			expect(h.calls()).toBe(0);
			expect(h.output()).toMatch(SAY_STOP);
			expect(h.output()).toMatch(/task/i);
			expect(flag.calls).not.toContain("clear");
			expect(flag.present()).toBe(true);
		});

		test("no flag and a task running: refused", async () => {
			const flag = flagStore(false);
			const h = harness(c, {
				flag: flag.store,
				tasksRunning: async () => true,
			});
			expect(await exitOf(c, h.deps)).toBe(1);
			expect(h.calls()).toBe(0);
			expect(flag.present()).toBe(false);
		});

		test("the task check cannot answer (it throws): refused (fail closed), the flag stays", async () => {
			const flag = flagStore(true);
			const h = harness(c, {
				flag: flag.store,
				tasksRunning: async () => {
					throw new Error("fixture: no database");
				},
			});
			expect(await exitOf(c, h.deps)).not.toBe(0);
			expect(h.calls()).toBe(0);
			expect(h.output()).not.toContain(CODE);
			expect(flag.present()).toBe(true);
		});

		test("control: no TTY still refuses first, consulting neither the flag nor the tasks", async () => {
			let asked = 0;
			const h = harness(c, {
				isTty: false,
				flag: untouchable,
				tasksRunning: async () => {
					asked++;
					return false;
				},
			});
			expect(await exitOf(c, h.deps)).toBe(1);
			expect(h.calls()).toBe(0);
			expect(asked).toBe(0);
			expect(h.output()).toMatch(/terminal/i);
		});
	},
);

describe.each(CASES)(
	"D-148 rule 2: $label holds the computer-off flag",
	(c) => {
		test("control: flag present and no task running: it proceeds as before, exit 0, once", async () => {
			const flag = flagStore(true);
			let heldDuring = false;
			const h = harness(c, {
				flag: flag.store,
				during: () => {
					heldDuring = flag.present();
				},
			});
			expect(await exitOf(c, h.deps)).toBe(0);
			expect(h.calls()).toBe(1);
			expect(h.output()).toMatch(c.done);
			expect(heldDuring).toBe(true);
		});

		test("a flag that was there stays after exit: it never clears what it did not set", async () => {
			const flag = flagStore(true);
			const h = harness(c, { flag: flag.store });
			expect(await exitOf(c, h.deps)).toBe(0);
			expect(flag.calls).not.toContain("clear");
			expect(flag.present()).toBe(true);
		});

		test("a flag that was there stays after a thrown error after the start", async () => {
			const flag = flagStore(true);
			const h = harness(c, { flag: flag.store, throws: true });
			expect(await exitOf(c, h.deps)).not.toBe(0);
			expect(h.calls()).toBe(1);
			expect(flag.calls).not.toContain("clear");
			expect(flag.present()).toBe(true);
		});

		test("a flag removed after the check is put back before the work starts, and removed at exit (it set it)", async () => {
			const flag = flagStore(true, true);
			let heldDuring = false;
			const h = harness(c, {
				flag: flag.store,
				during: () => {
					heldDuring = flag.present();
				},
			});
			expect(await exitOf(c, h.deps)).toBe(0);
			expect(heldDuring).toBe(true);
			expect(flag.calls).toContain("set");
			expect(flag.present()).toBe(false);
		});

		test("the flag it set is removed on a thrown error after the start too", async () => {
			const flag = flagStore(true, true);
			let heldDuring = false;
			const h = harness(c, {
				flag: flag.store,
				throws: true,
				during: () => {
					heldDuring = flag.present();
				},
			});
			expect(await exitOf(c, h.deps)).not.toBe(0);
			expect(heldDuring).toBe(true);
			expect(flag.present()).toBe(false);
		});

		test("the flag it set is removed when the terminal fails while the result is shown", async () => {
			const flag = flagStore(true, true);
			let started = false;
			const out: string[] = [];
			const h = harness(c, {
				flag: flag.store,
				during: () => {
					started = true;
				},
			});
			h.deps.write = (text: string) => {
				if (started) throw new Error("fixture: EPIPE, the terminal went away");
				out.push(text);
			};
			expect(await exitOf(c, h.deps)).not.toBe(0);
			expect(h.calls()).toBe(1);
			expect(flag.present()).toBe(false);
		});
	},
);

/** OSC 0 (icon and title) or OSC 2 (title), ended by BEL or ST. */
const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const OSC_TITLE = new RegExp(
	`${ESC}\\](?:0|2);([^${BEL}${ESC}]*)(?:${BEL}|${ESC}\\\\)`,
);

function titleIn(output: string): string {
	const match = OSC_TITLE.exec(output);
	if (match === null)
		throw new Error("no terminal title (OSC 0 or 2) was written");
	return match[1] ?? "";
}

/** A Terminal window as the Mac helper reports it: the shell and size around the set title. */
const terminal = (title: string): ActScene => ({
	front: {
		bundle: "com.apple.Terminal",
		app: "Terminal",
		title: `bobby — ${title} — -zsh — 80×24`,
		url: "",
	},
	point: [],
	focus: [{ role: "AXTextArea", texts: ["shell"] }],
});
const RETURN: ComputerAction = { name: "key", key: "return", screen: "s1" };
const LOOK_AROUND: ComputerAction = {
	name: "scroll",
	amount: -3,
	screen: "s1",
};

describe.each(CASES)(
	"D-148 rule 3: $label marks its terminal as an approval surface",
	(c) => {
		test("it writes a title holding OWN_NAME before the work starts", async () => {
			const flag = flagStore(true);
			let before = "";
			const h = harness(c, {
				flag: flag.store,
				during: (output) => {
					before = output;
				},
			});
			expect(await exitOf(c, h.deps)).toBe(0);
			const title = titleIn(before);
			expect(title).toContain(OWN_NAME);
			// The code (pairing) comes after the title, never before it.
			if (c.action === "start")
				expect(h.output().indexOf(CODE)).toBeGreaterThan(
					h.output().search(OSC_TITLE),
				);
		});

		test("a Terminal window with that title is refused to the agent (isOwnPage, touchesApprovalSurface)", async () => {
			const flag = flagStore(true);
			const h = harness(c, { flag: flag.store });
			await exitOf(c, h.deps);
			const scene = terminal(titleIn(h.output()));
			expect(isOwnPage(scene.front, DEFAULT_OWN_PORTS)).toBe(true);
			expect(touchesApprovalSurface(RETURN, scene)).toBe(true);
			expect(touchesApprovalSurface(LOOK_AROUND, scene)).toBe(true);
		});
	},
);

describe("control: an ordinary Terminal window is not an approval surface", () => {
	test("without the title, a Return in Terminal is not refused as an approval surface", () => {
		const scene = terminal("~");
		expect(isOwnPage(scene.front, DEFAULT_OWN_PORTS)).toBe(false);
		expect(touchesApprovalSurface(RETURN, scene)).toBe(false);
	});
});
