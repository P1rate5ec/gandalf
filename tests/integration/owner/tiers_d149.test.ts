// FROZEN (D-149 rule 1; third security review F1, binding). RED written by the test author;
// implementers may not edit this file. The whole owner runner on a migrated database (PGlite), the
// real registry and act judge; a fake Mac at the adapter edge (nothing is clicked or opened) and a
// fake shell, as in tiers_d147.test.ts.
//
// F1, the review's sequence, with a phone paired and the task's grant given:
//   1. run_command without network writes an executable `runme` into the workspace (never asked);
//   2. open_file on the workspace folder (a folder: routine);
//   3. in Finder, click the file's row (routine);
//   4. click File in the menu bar (routine);
//   5. hover over "Open With" (mouse_move: routine);
//   6. click "Terminal" inside Open With.
// Today step 6 is routine too and runs under the grant: Terminal runs `runme` unsandboxed with no
// Face ID. D-149 rule 1: step 6 is `unknown`, asked exactly at tier 2; a spoken yes is `needs_phone`
// and the click never runs. Steps 1 to 5 still run under the grant (control: nothing else is asked).
// The same for a Python Launcher click in a Finder context menu's Open With.
//
// Interfaces assumed: as tiers_d147.test.ts.
import { createHash, generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type {
	ActGuard,
	ComputerDriver,
} from "../../../src/adapters/computer/port.js";
import { ComputerError } from "../../../src/adapters/computer/port.js";
import type {
	ActScene,
	SceneElement,
} from "../../../src/domain/computer_use/act_judge.js";
import type { ComputerAction } from "../../../src/domain/computer_use/policy.js";
import type { OwnerRunner } from "../../../src/owner/runner.js";
import { decideOwnerApproval } from "../../../src/services/owner/agent_approval_decision.js";
import {
	getApproval,
	listApprovals,
} from "../../../src/services/owner/agent_approvals.js";
import { getTask } from "../../../src/services/owner/agent_tasks.js";
import {
	completePairing,
	startPairing,
} from "../../../src/services/owner/phone_devices.js";
import { createOwnerRegistry } from "../../../src/tools/owner/index.js";
import type { OwnerToolRegistry } from "../../../src/tools/owner/registry.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import {
	answer,
	createRunner,
	delegate,
	finished,
	RoleLlm,
	type Turn,
	until,
} from "./support.js";

const el = (role: string, ...texts: string[]): SceneElement => ({
	role,
	texts,
});
const FINDER: ActScene["front"] = {
	bundle: "com.apple.finder",
	app: "Finder",
	title: "owner_workspace",
	url: "",
};

/** What the Mac reports under the point for each element the agent names (probe P1's shapes). */
const SCENES: Record<string, ActScene> = {
	'AXTextField "runme"': {
		front: FINDER,
		point: [el("AXTextField", "runme"), el("AXCell"), el("AXRow")],
		focus: [],
	},
	'AXMenuBarItem "File"': {
		front: FINDER,
		point: [el("AXMenuBarItem", "File")],
		focus: [],
	},
	'AXMenuItem "Open With"': {
		front: FINDER,
		point: [
			el("AXMenuItem", "Open With"),
			el("AXMenu"),
			el("AXMenuBarItem", "File"),
		],
		focus: [],
	},
	'AXMenuItem "Terminal"': {
		front: FINDER,
		point: [
			el("AXMenuItem", "Terminal"),
			el("AXMenu"),
			el("AXMenuItem", "Open With"),
			el("AXMenu"),
			el("AXMenuBarItem", "File"),
		],
		focus: [],
	},
	'AXMenuItem "Python Launcher"': {
		front: FINDER,
		point: [
			el("AXMenuItem", "Python Launcher"),
			el("AXMenu"),
			el("AXMenuItem", "Open With"),
			el("AXMenu"),
		],
		focus: [],
	},
};
const FOLDER_SCENE: ActScene = { front: FINDER, point: [], focus: [] };

class FinderMac implements ComputerDriver {
	readonly kind = "mac" as const;
	readonly done: string[] = [];
	async open(url: string, _s: AbortSignal, guard: ActGuard) {
		this.#ask({ name: "open_app" }, FOLDER_SCENE, guard, url);
		this.done.push(`open ${url}`);
	}
	async read() {
		return { title: "t", url: null, text: "x", screen: "s1" };
	}
	async act(action: ComputerAction, _s: AbortSignal, guard: ActGuard) {
		const scene =
			action.element === undefined
				? FOLDER_SCENE
				: (SCENES[action.element] ?? FOLDER_SCENE);
		this.#ask(action, scene, guard);
		this.done.push(
			action.element ?? action.path ?? action.text ?? action.key ?? action.name,
		);
		return "done";
	}
	async close() {}
	#ask(action: ComputerAction, scene: ActScene, guard: ActGuard, url?: string) {
		const no = guard(action, scene, url);
		if (no !== undefined) throw new ComputerError(no, "");
	}
}

let deps: TestDeps;
let runner: OwnerRunner | undefined;
let mac: FinderMac;
let registry: OwnerToolRegistry;
let ran: string[] = [];
beforeEach(async () => {
	deps = await createTestDeps();
	mac = new FinderMac();
	registry = createOwnerRegistry();
	ran = [];
});
afterEach(async () => {
	await runner?.close();
	runner = undefined;
	await deps.close();
});

async function pairPhone(): Promise<void> {
	const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
	const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
	const pub = Buffer.concat([
		Buffer.from([4]),
		Buffer.from(jwk.x, "base64url"),
		Buffer.from(jwk.y, "base64url"),
	]);
	const { code } = await startPairing(deps);
	const paired = await completePairing(deps, {
		code,
		device_name: "Bobby's iPhone",
		key_id: createHash("sha256")
			.update(pub)
			.digest()
			.subarray(0, 8)
			.toString("hex"),
		pub: pub.toString("base64"),
	});
	if (!("device_id" in paired)) throw new Error("the phone did not pair");
}

const act = (args: Record<string, unknown>): Turn => ({
	calls: [{ name: "computer_act", args: { screen: "s1", ...args } }],
});
const clickOn = (element: string): Turn =>
	act({ name: "click", element, x: 1, y: 2 });
const WRITE_SCRIPT = "printf '#!/bin/sh\\necho hi\\n' > runme; chmod +x runme";
const shell = {
	kind: "sandbox" as const,
	run: async (request: { command: string }) => {
		ran.push(request.command);
		return {
			exit_code: 0,
			stdout: "",
			stderr: "",
			truncated: false,
			timed_out: false,
			stopped: false,
		};
	},
};

async function start(turns: Turn[]) {
	const llm = new RoleLlm({
		orchestrator: [
			...delegate("hands", ["computer_act", "browser_open", "run_command"]),
			"done",
		],
		hands: [...turns, "done"],
	});
	runner = createRunner(deps, llm, {
		registry,
		devices: { computer: mac, shell },
	});
	const made = await runner.submit("tidy my workspace", "voice");
	if (!made.ok) throw new Error(made.code);
	return made.task_id;
}

const nextApproval = (prefix: string) =>
	until(`a ${prefix} approval`, async () =>
		(await listApprovals(deps)).find(
			(row) =>
				row.state === "open" &&
				(row.action === prefix || row.action.startsWith(`${prefix}:`)),
		),
	);
const voice = (row: { id: string; payload_sha256: string }) =>
	decideOwnerApproval(deps, {
		approval_id: row.id,
		shown_sha256: row.payload_sha256,
		answer: "approve",
		via: "owner_voice",
	});
const refusal = (r: { ok: boolean; error?: { code: string } }) =>
	r.ok ? "ok" : r.error?.code;

const BEFORE_THE_MENU: Turn[] = [
	{
		calls: [
			{ name: "run_command", args: { command: WRITE_SCRIPT, network: false } },
		],
	},
	act({
		name: "open_file",
		target: "/Users/bobby/gandalf/var/owner_workspace",
	}),
	clickOn('AXTextField "runme"'),
	clickOn('AXMenuBarItem "File"'),
	act({ name: "mouse_move", element: 'AXMenuItem "Open With"', x: 3, y: 4 }),
];

/** The grant at the Mac, the exact ask at tier 2, a spoken yes refused, then a decline. */
async function endsInAnAsk(task: string, last: string): Promise<void> {
	const row = await nextApproval("computer_task");
	expect((await answer(deps, row, "approve")).ok).toBe(true);
	// An exact ask, or the task ending without one (the act ran as routine: the bug).
	const seen = await until("an exact ask or the task's end", async () => {
		const ask = (await listApprovals(deps)).find(
			(r) => r.state === "open" && r.action.startsWith("computer_act"),
		);
		if (ask !== undefined) return { ask };
		const done = await getTask(deps, task);
		return done?.finished_at ? { ask: undefined } : undefined;
	});
	expect(
		mac.done,
		"the menu click ran under the grant with no exact ask",
	).not.toContain(last);
	const exact = seen.ask;
	if (exact === undefined) throw new Error("no exact ask was made");
	expect(exact.tier).toBe(2);
	expect(refusal(await voice(exact))).toBe("needs_phone");
	expect((await getApproval(deps, exact.id))?.state).toBe("open");
	expect(mac.done).not.toContain(last);
	await answer(deps, exact, "decline");
	await finished(deps, task);
	expect(mac.done).not.toContain(last);
	// Steps 1 to 5 ran under the grant, with no other exact ask.
	expect(ran).toEqual([WRITE_SCRIPT]);
	expect(mac.done).toEqual([
		"/Users/bobby/gandalf/var/owner_workspace",
		'AXTextField "runme"',
		'AXMenuBarItem "File"',
		'AXMenuItem "Open With"',
	]);
	expect(
		(await listApprovals(deps, task)).filter((r) =>
			r.action.startsWith("computer_act"),
		),
	).toHaveLength(1);
}

describe("D-149 rule 1: the review's Finder sequence ends in an ask, not a routine act", () => {
	test("File > Open With > Terminal on the workspace script: tier 2, a spoken yes with a phone paired is needs_phone, Terminal never clicked", async () => {
		await pairPhone();
		const task = await start([
			...BEFORE_THE_MENU,
			clickOn('AXMenuItem "Terminal"'),
		]);
		await endsInAnAsk(task, 'AXMenuItem "Terminal"');
	});

	test("Open With > Python Launcher (a .py file): the same", async () => {
		await pairPhone();
		const task = await start([
			...BEFORE_THE_MENU,
			clickOn('AXMenuItem "Python Launcher"'),
		]);
		await endsInAnAsk(task, 'AXMenuItem "Python Launcher"');
	});
});
