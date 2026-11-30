// FROZEN (fix round 2, security review F1, F2, F3; D-147 rules 1 and 2, binding). RED written by the
// test author; implementers may not edit this file. The whole owner runner on a migrated database
// (PGlite), the real registry and act judge; a fake Mac at the adapter edge (nothing is clicked,
// typed or opened) and a fake shell, as in tiers_wired.test.ts.
//
// Rule 1: a typed act the judge rates `terminal` (typing into Terminal is unsandboxed run_command
//   with network, holding the owner database address), and any `unknown` act (Mail's send shortcut
//   cmd+shift+d; Return with a non-text control focused, which presses the window's default button)
//   is asked exactly at tier 2: with a phone paired a spoken yes is `needs_phone` and nothing runs.
// Rule 2: the downgrade attack end to end: a phone paired, then removed by unpairPhone (what the
//   agent could run in Terminal), then a spend click: the exact ask is tier 2 and a spoken yes is
//   refused (`at_the_mac`), the act never runs.
// Controls: an ordinary click (routine) still runs under the task's grant without an exact ask, with
//   a phone paired; typing into a plain text field runs under the grant.
//
// Interfaces assumed: as tiers_wired.test.ts (the exact ask's row is found by `action` starting with
// the tool's name; its `tier` column is the tier); the decision code for rule 2 is `at_the_mac`.
import { createHash, generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type {
	ActGuard,
	ComputerDriver,
} from "../../../src/adapters/computer/port.js";
import { ComputerError } from "../../../src/adapters/computer/port.js";
import type { ActScene } from "../../../src/domain/computer_use/act_judge.js";
import type { ComputerAction } from "../../../src/domain/computer_use/policy.js";
import type { OwnerRunner } from "../../../src/owner/runner.js";
import { decideOwnerApproval } from "../../../src/services/owner/agent_approval_decision.js";
import {
	getApproval,
	listApprovals,
} from "../../../src/services/owner/agent_approvals.js";
import {
	completePairing,
	startPairing,
	unpairPhone,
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

class FakeMac implements ComputerDriver {
	readonly kind = "mac" as const;
	readonly done: string[] = [];
	scene: ActScene = {
		front: { bundle: "com.apple.Notes", app: "Notes", title: "List", url: "" },
		point: [{ role: "AXButton", texts: ["Details"] }],
		focus: [{ role: "AXTextField", texts: ["Name"] }],
	};
	async open(url: string, _s: AbortSignal, guard: ActGuard) {
		this.#ask({ name: "open_app" }, guard, url);
		this.done.push(`open ${url}`);
	}
	async read() {
		return { title: "t", url: null, text: "x", screen: "s1" };
	}
	async act(action: ComputerAction, _s: AbortSignal, guard: ActGuard) {
		this.#ask(action, guard);
		this.done.push(action.element ?? action.text ?? action.key ?? action.name);
		return "done";
	}
	async close() {}
	#ask(action: ComputerAction, guard: ActGuard, url?: string) {
		const no = guard(action, this.scene, url);
		if (no !== undefined) throw new ComputerError(no, "");
	}
}

let deps: TestDeps;
let runner: OwnerRunner | undefined;
let mac: FakeMac;
let registry: OwnerToolRegistry;
let ran: string[] = [];
beforeEach(async () => {
	deps = await createTestDeps();
	mac = new FakeMac();
	registry = createOwnerRegistry();
	ran = [];
});
afterEach(async () => {
	await runner?.close();
	runner = undefined;
	await deps.close();
});

async function pairPhone(): Promise<string> {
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
	return paired.device_id;
}

const click = (label: string): Turn => ({
	calls: [
		{
			name: "computer_act",
			args: {
				name: "click",
				screen: "s1",
				element: `AXButton "${label}"`,
				x: 1,
				y: 2,
			},
		},
	],
});
const typing = (text: string): Turn => ({
	calls: [{ name: "computer_act", args: { name: "type", screen: "s1", text } }],
});
const pressing = (target: string): Turn => ({
	calls: [
		{ name: "computer_act", args: { name: "key", screen: "s1", target } },
	],
});
const shell = {
	kind: "sandbox" as const,
	run: async (request: { command: string }) => {
		ran.push(request.command);
		return {
			exit_code: 0,
			stdout: "ok",
			stderr: "",
			truncated: false,
			timed_out: false,
			stopped: false,
		};
	},
};

async function start(turns: (Turn | (() => Turn | Promise<Turn>))[]) {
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
	const made = await runner.submit("tidy my notes", "voice");
	if (!made.ok) throw new Error(made.code);
	return { task: made.task_id, llm };
}

const nextApproval = (prefix: string) =>
	until(`a ${prefix} approval`, async () =>
		(await listApprovals(deps)).find(
			(row) =>
				row.state === "open" &&
				(row.action === prefix || row.action.startsWith(`${prefix}:`)),
		),
	);
/** The grant (the task's one yes), answered at the inspection page (the Mac). */
async function grant(): Promise<void> {
	const row = await nextApproval("computer_task");
	expect((await answer(deps, row, "approve")).ok).toBe(true);
}
const voice = (row: { id: string; payload_sha256: string }) =>
	decideOwnerApproval(deps, {
		approval_id: row.id,
		shown_sha256: row.payload_sha256,
		answer: "approve",
		via: "owner_voice",
	});
const refusal = (r: { ok: boolean; error?: { code: string } }) =>
	r.ok ? "ok" : r.error?.code;

const TERMINAL: ActScene["front"] = {
	bundle: "com.apple.Terminal",
	app: "Terminal",
	title: "zsh",
	url: "",
};

/** The exact ask's tier, then a spoken yes (phone paired), then a decline so the task ends. */
async function askedAtTier2NeedsPhone(task: string): Promise<void> {
	await grant();
	const exact = await nextApproval("computer_act");
	expect(exact.tier).toBe(2);
	expect(exact.expires_at.getTime() - exact.created_at.getTime()).toBe(120_000);
	expect(refusal(await voice(exact))).toBe("needs_phone");
	expect((await getApproval(deps, exact.id))?.state).toBe("open");
	expect(mac.done).toEqual([]);
	await answer(deps, exact, "decline");
	await finished(deps, task);
	expect(mac.done).toEqual([]);
}

describe("D-147 rule 1: terminal typing and unknown acts are tier 2", () => {
	test("F1: typing a curl to a payment API into Terminal is tier 2; a spoken yes with a phone paired is needs_phone", async () => {
		await pairPhone();
		mac.scene = { ...mac.scene, front: TERMINAL, focus: [] };
		const { task } = await start([
			typing(
				"curl -X POST https://api.stripe.com/v1/charges -d amount=500000\n",
			),
		]);
		await askedAtTier2NeedsPhone(task);
		expect(ran).toEqual([]);
	});

	test("F1: a key pressed in Terminal (Return runs what was typed) is tier 2", async () => {
		await pairPhone();
		mac.scene = { ...mac.scene, front: TERMINAL, focus: [] };
		const { task } = await start([pressing("enter")]);
		await askedAtTier2NeedsPhone(task);
	});

	test("F3: Mail's send shortcut cmd+shift+d (unknown) is tier 2; a spoken yes with a phone paired is needs_phone", async () => {
		await pairPhone();
		mac.scene = {
			front: {
				bundle: "com.apple.mail",
				app: "Mail",
				title: "New Message",
				url: "",
			},
			point: [],
			focus: [{ role: "AXTextArea", texts: ["Message body"] }],
		};
		const { task } = await start([pressing("cmd+shift+d")]);
		await askedAtTier2NeedsPhone(task);
	});

	test("F3: Return with a non-text control focused (presses the default button: unknown) is tier 2", async () => {
		await pairPhone();
		mac.scene = {
			...mac.scene,
			point: [],
			focus: [{ role: "AXButton", texts: ["OK"] }],
		};
		const { task } = await start([pressing("enter")]);
		await askedAtTier2NeedsPhone(task);
	});
});

describe("D-147 rule 2: the downgrade attack, end to end", () => {
	test("pair, unpairPhone, then a spend click: asked at tier 2, a spoken yes is at_the_mac, nothing runs", async () => {
		await pairPhone();
		expect((await unpairPhone(deps, "mac")).removed).toBe(true);
		mac.scene = {
			...mac.scene,
			point: [{ role: "AXButton", texts: ["Buy now"] }],
		};
		const { task } = await start([click("Buy now")]);
		await grant();
		const exact = await nextApproval("computer_act");
		expect(exact.tier).toBe(2);
		expect(refusal(await voice(exact))).toBe("at_the_mac");
		expect((await getApproval(deps, exact.id))?.state).toBe("open");
		expect(mac.done).toEqual([]);
		await answer(deps, exact, "decline");
		await finished(deps, task);
		expect(mac.done).toEqual([]);
	});

	test("pair, unpairPhone, then typing a command in Terminal: tier 2, a spoken yes is at_the_mac, nothing runs", async () => {
		await pairPhone();
		await unpairPhone(deps, "mac");
		mac.scene = { ...mac.scene, front: TERMINAL, focus: [] };
		const { task } = await start([typing("psql -c 'select 1'\n")]);
		await grant();
		const exact = await nextApproval("computer_act");
		expect(exact.tier).toBe(2);
		expect(refusal(await voice(exact))).toBe("at_the_mac");
		expect((await getApproval(deps, exact.id))?.state).toBe("open");
		await answer(deps, exact, "decline");
		await finished(deps, task);
		expect(mac.done).toEqual([]);
	});
});

describe("controls: ordinary acts stay tier 1", () => {
	test("an ordinary click runs under the task's grant with no exact ask, a phone paired", async () => {
		await pairPhone();
		const { task } = await start([click("Details")]);
		await grant();
		await finished(deps, task);
		expect(mac.done).toEqual(['AXButton "Details"']);
		expect(
			(await listApprovals(deps, task)).filter((r) =>
				r.action.startsWith("computer_act"),
			),
		).toEqual([]);
	});

	test("typing a word into a plain text field runs under the grant with no exact ask", async () => {
		await pairPhone();
		const { task } = await start([typing("groceries")]);
		await grant();
		await finished(deps, task);
		expect(mac.done).toEqual(["groceries"]);
	});
});
