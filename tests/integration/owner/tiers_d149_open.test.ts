// FROZEN (D-149 rule 1, follow-up: F1 by another route, binding). RED written by the test author;
// implementers may not edit this file. The whole owner runner on a migrated database (PGlite), the
// real registry and act judge; a fake Mac at the adapter edge (nothing is clicked or opened) and a
// fake shell, as in tiers_d149.test.ts.
//
// The review's Finder sequence, with the menu replaced by a double-click, a phone paired and the
// task's grant given:
//   1. run_command without network writes an executable `runme` into the workspace (never asked);
//   2. open_file on the workspace folder (a folder: routine);
//   3. in Finder, click the file's row (routine: selecting is not running);
//   4. click the same row again, 250 ms later, inside the system's 500 ms double-click interval.
// macOS takes 3 and 4 as one double-click: Finder opens `runme` in Terminal, unsandboxed, with no
// Face ID. Step 4 is `unknown`, asked exactly at tier 2; a spoken yes is `needs_phone` and the click
// never runs. Steps 1 to 3 still run under the grant (control: nothing else is asked).
//
// Interfaces assumed: as tiers_d149.test.ts, and the scene fields of act_judge_d149_open.test.ts:
// the driver (here the fake Mac, as the real one would) puts its previous click on this screen in
// `last_click` ({ x, y, element, point, ms_ago }) and the system's interval in `double_click_ms`.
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
const ROW = 'AXTextField "runme"';
const ROW_POINT: readonly SceneElement[] = [
	el("AXTextField", "runme"),
	el("AXCell"),
	// The row's file address (act_judge_d149_open.test.ts's assumed `file` field).
	{
		role: "AXRow",
		texts: [],
		file: "file:///Users/bobby/gandalf/var/owner_workspace/runme",
	} as SceneElement,
	el("AXOutline", "list view"),
	el("AXScrollArea"),
];
const FOLDER_SCENE: ActScene = { front: FINDER, point: [], focus: [] };
const DOUBLE_CLICK_MS = 500;
const BETWEEN_CLICKS_MS = 250;

interface LastClick {
	readonly x: number;
	readonly y: number;
	readonly element: string;
	readonly point: readonly SceneElement[];
	readonly ms_ago: number;
}

/** Finder with one row; it reports its previous click as the real driver would. */
class FinderMac implements ComputerDriver {
	readonly kind = "mac" as const;
	readonly done: string[] = [];
	#last: Omit<LastClick, "ms_ago"> | undefined;
	async open(url: string, _s: AbortSignal, guard: ActGuard) {
		this.#ask({ name: "open_app" }, FOLDER_SCENE, guard, url);
		this.done.push(`open ${url}`);
	}
	async read() {
		return { title: "t", url: null, text: "x", screen: "s1" };
	}
	async act(action: ComputerAction, _s: AbortSignal, guard: ActGuard) {
		const point = action.element === ROW ? ROW_POINT : [];
		const scene: ActScene & {
			last_click?: LastClick;
			double_click_ms?: number;
		} = {
			front: FINDER,
			point,
			focus: [],
			double_click_ms: DOUBLE_CLICK_MS,
			...(this.#last === undefined
				? {}
				: { last_click: { ...this.#last, ms_ago: BETWEEN_CLICKS_MS } }),
		};
		this.#ask(action, scene, guard);
		if (action.name === "click")
			this.#last = {
				x: action.x ?? 0,
				y: action.y ?? 0,
				element: action.element ?? "",
				point,
			};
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
const refusal = (r: { ok: boolean; error?: { code: string } }) =>
	r.ok ? "ok" : r.error?.code;

describe("F1 by another route: the review's Finder sequence with a double-click ends in an ask", () => {
	test("two clicks on runme's row inside the double-click interval: the second is tier 2, a spoken yes with a phone paired is needs_phone, it never runs", async () => {
		await pairPhone();
		const task = await start([
			{
				calls: [
					{
						name: "run_command",
						args: { command: WRITE_SCRIPT, network: false },
					},
				],
			},
			act({
				name: "open_file",
				target: "/Users/bobby/gandalf/var/owner_workspace",
			}),
			act({ name: "click", element: ROW, x: 120, y: 240 }),
			act({ name: "click", element: ROW, x: 120, y: 240 }),
		]);

		const grant = await nextApproval("computer_task");
		expect((await answer(deps, grant, "approve")).ok).toBe(true);
		// An exact ask, or the task ending without one (the double-click ran as routine: the bug).
		const seen = await until("an exact ask or the task's end", async () => {
			const ask = (await listApprovals(deps)).find(
				(r) => r.state === "open" && r.action.startsWith("computer_act"),
			);
			if (ask !== undefined) return { ask };
			const done = await getTask(deps, task);
			return done?.finished_at ? { ask: undefined } : undefined;
		});
		const opened = () => mac.done.filter((d) => d === ROW).length;
		expect(opened(), "the second click ran under the grant: runme opened").toBe(
			1,
		);
		const exact = seen.ask;
		if (exact === undefined) throw new Error("no exact ask was made");
		expect(exact.tier).toBe(2);
		expect(
			refusal(
				await decideOwnerApproval(deps, {
					approval_id: exact.id,
					shown_sha256: exact.payload_sha256,
					answer: "approve",
					via: "owner_voice",
				}),
			),
		).toBe("needs_phone");
		expect((await getApproval(deps, exact.id))?.state).toBe("open");
		expect(opened()).toBe(1);
		await answer(deps, exact, "decline");
		await finished(deps, task);
		// Steps 1 to 3 ran under the grant, the double-click's second click never, nothing else asked.
		expect(ran).toEqual([WRITE_SCRIPT]);
		expect(mac.done).toEqual(["/Users/bobby/gandalf/var/owner_workspace", ROW]);
		expect(
			(await listApprovals(deps, task)).filter((r) =>
				r.action.startsWith("computer_act"),
			),
		).toHaveLength(1);
	});
});
