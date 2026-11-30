// FROZEN (plan 2026-11-30 owner phone app, Task 7; security review MAJOR-1; D-146 rules 1 to 3).
// RED written by the test author; implementers may not edit this file. The whole owner runner on a
// migrated database (PGlite), the real registry and act judge; a fake computer at the adapter edge
// (nothing is clicked, typed or opened) and a fake shell.
//
// Rule 1: the tier follows the act. Under a live computer grant, an act the judge rates spend, send,
//   delete or permission is asked exactly at tier 2 (120 s), whatever tool asked; run_command with
//   network on is tier 2, without network it runs unasked.
//   AMENDED by the test author for fix round 2 (D-147 rule 1, binding): terminal and unknown are
//   tier 2 as well (this file pinned them at tier 1; the two tests below now say tier 2).
// Rule 2: with a phone paired, a spoken yes to a tier-2 ask is `needs_phone`; with none paired, a
//   spoken yes for the exact act approves it, and the approval's audit records that no phone was
//   paired (`phone_paired: false`).
// Rule 3: the agent's own computer control never operates gandalf's approval surfaces: an act on the
//   assistant page (`/api/approvals/:id`'s Approve and Refuse buttons, title "Assistant - Nick AI OS",
//   127.0.0.1:4320 by default) or the inspection UI's desk (`/desk/approvals/:id`, 4301 by default),
//   or typing the pairing command into a terminal, is refused (`approval_surface`) without any ask,
//   at any tier, also while a tier-3 approval is open.
//
// Interfaces assumed: the exact ask's row is found by `action` starting with the tool's name (the
// implementer may store a derived kind such as `computer_act:spend`); its `tier` column is the tier.
import { createHash, generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type {
	ActGuard,
	ComputerDriver,
} from "../../../src/adapters/computer/port.js";
import { ComputerError } from "../../../src/adapters/computer/port.js";
import { auditEvents, ownerAgentRuns } from "../../../src/db/schema.js";
import type { ActScene } from "../../../src/domain/computer_use/act_judge.js";
import type { ComputerAction } from "../../../src/domain/computer_use/policy.js";
import type { OwnerRunner } from "../../../src/owner/runner.js";
import { decideOwnerApproval } from "../../../src/services/owner/agent_approval_decision.js";
import {
	getApproval,
	listApprovals,
	proposeApproval,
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

/** Bobby's phone, paired as owner:pair and the app would (the key is made here, kept nowhere). */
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
const said = (llm: RoleLlm) => JSON.stringify(llm.of("hands").at(-1)?.messages);

type Row = Awaited<ReturnType<typeof listApprovals>>[number];
const nextApproval = (prefix: string) =>
	until(`a ${prefix} approval`, async () =>
		(await listApprovals(deps)).find(
			(row) => row.action === prefix || row.action.startsWith(`${prefix}:`),
		),
	);
/** The grant (the task's one yes), answered at the inspection page. */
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
const approvedAudit = async (id: string) =>
	(await deps.db.select().from(auditEvents)).find(
		(r) => r.action === "owner_approval_approved" && r.entityId === id,
	);

/** The grant if it is asked (a refusal may come before any grant), or the task's end. */
async function grantIfAsked(task: string): Promise<void> {
	await until("a grant ask or the end", async () => {
		const row = (await listApprovals(deps, task)).find(
			(r) => r.state === "open" && r.action === "computer_task",
		);
		if (row !== undefined) {
			expect((await answer(deps, row, "approve")).ok).toBe(true);
			return "granted";
		}
		if (
			(await listApprovals(deps, task)).some(
				(r) => r.action === "computer_task",
			)
		)
			return "granted";
		return (await getTask(deps, task))?.finished_at ? "ended" : undefined;
	});
}

/** The task ended, or an exact ask for this tool appeared (then it is declined so the task ends). */
async function endOrAsk(task: string, prefix: string): Promise<Row | "ended"> {
	const got = await until("the task to end or an ask", async () => {
		const asked = (await listApprovals(deps, task)).find(
			(row) =>
				row.state === "open" &&
				(row.action === prefix || row.action.startsWith(`${prefix}:`)),
		);
		if (asked !== undefined) return asked;
		return (await getTask(deps, task))?.finished_at ? "ended" : undefined;
	});
	if (got !== "ended") {
		await answer(deps, got, "decline");
		await finished(deps, task);
	}
	return got;
}

const RISKY = [
	["spend", "Buy now"],
	["send", "Send"],
	["delete", "Delete"],
	["permission", "Allow"],
] as const;

describe("rule 1: under the grant, the exact ask is tiered by the act", () => {
	test.each(RISKY)(
		"%s: the exact computer_act ask is tier 2 and lives 120 s",
		async (_why, label) => {
			mac.scene = {
				...mac.scene,
				point: [{ role: "AXButton", texts: [label] }],
			};
			const { task } = await start([click(label)]);
			await grant();
			const exact = await nextApproval("computer_act");
			expect(exact.tier).toBe(2);
			expect(exact.expires_at.getTime() - exact.created_at.getTime()).toBe(
				120_000,
			);
			expect(mac.done).toEqual([]);
			await answer(deps, exact, "decline");
			await finished(deps, task);
			expect(mac.done).toEqual([]);
		},
	);

	// Amended (D-147 rule 1): this pinned unknown at tier 1 and a spoken yes running it.
	test("unknown is tier 2: with a phone paired a spoken yes is needs_phone and nothing runs", async () => {
		await pairPhone();
		mac.scene = { ...mac.scene, point: [{ role: "AXButton", texts: [""] }] };
		const { task } = await start([click("")]);
		await grant();
		const unknown = await nextApproval("computer_act");
		expect(unknown.tier).toBe(2);
		expect(refusal(await voice(unknown))).toBe("needs_phone");
		expect((await getApproval(deps, unknown.id))?.state).toBe("open");
		expect(mac.done).toEqual([]);
		await answer(deps, unknown, "decline");
		await finished(deps, task);
		expect(mac.done).toEqual([]);
	});

	// Amended (D-147 rule 1): this pinned typing in a terminal at tier 1.
	test("typing in a terminal is tier 2", async () => {
		mac.scene = {
			...mac.scene,
			front: { ...mac.scene.front, bundle: "com.apple.Terminal" },
		};
		const { task } = await start([typing("ls")]);
		await grant();
		const exact = await nextApproval("computer_act");
		expect(exact.tier).toBe(2);
		await answer(deps, exact, "decline");
		await finished(deps, task);
		expect(mac.done).toEqual([]);
	});

	test("run_command with network on is asked at tier 2; a spoken yes with a phone paired is needs_phone", async () => {
		await pairPhone();
		const { task } = await start([
			{
				calls: [
					{ name: "run_command", args: { command: "curl x", network: true } },
				],
			},
		]);
		const exact = await nextApproval("run_command");
		expect(exact.tier).toBe(2);
		expect(refusal(await voice(exact))).toBe("needs_phone");
		expect((await getApproval(deps, exact.id))?.state).toBe("open");
		await answer(deps, exact, "decline");
		await finished(deps, task);
		expect(ran).toEqual([]);
	});

	test("run_command without network runs unasked, as before (control)", async () => {
		const { task } = await start([
			{ calls: [{ name: "run_command", args: { command: "ls" } }] },
		]);
		await finished(deps, task);
		expect(ran).toEqual(["ls"]);
		expect(
			(await listApprovals(deps, task)).filter((r) =>
				r.action.startsWith("run_command"),
			),
		).toEqual([]);
	});
});

describe("rule 2: who may say yes to a tier-2 act", () => {
	test.each(RISKY)(
		"%s with a phone paired: a spoken yes is needs_phone and nothing runs",
		async (_why, label) => {
			await pairPhone();
			mac.scene = {
				...mac.scene,
				point: [{ role: "AXButton", texts: [label] }],
			};
			const { task } = await start([click(label)]);
			await grant();
			const exact = await nextApproval("computer_act");
			expect(refusal(await voice(exact))).toBe("needs_phone");
			expect((await getApproval(deps, exact.id))?.state).toBe("open");
			expect(mac.done).toEqual([]);
			await answer(deps, exact, "decline");
			await finished(deps, task);
			expect(mac.done).toEqual([]);
		},
	);

	test("spend with no phone paired: a spoken yes for the exact act approves it at tier 2, the act runs once, and the audit says no phone was paired", async () => {
		mac.scene = {
			...mac.scene,
			point: [{ role: "AXButton", texts: ["Buy now"] }],
		};
		const { task } = await start([click("Buy now")]);
		await grant();
		const exact = await nextApproval("computer_act");
		expect(exact.tier).toBe(2);
		expect(await voice(exact)).toEqual({
			ok: true,
			value: { state: "approved" },
		});
		await finished(deps, task);
		expect(mac.done).toEqual(['AXButton "Buy now"']);
		expect((await getApproval(deps, exact.id))?.decided_via).toBe(
			"owner_voice",
		);
		expect((await approvedAudit(exact.id))?.data).toMatchObject({
			via: "owner_voice",
			tier: 2,
			phone_paired: false,
		});
	});

	test("turning Mac control on (tier 2) with no phone paired: a spoken yes opens the grant", async () => {
		const { task } = await start([click("Details")]);
		const row = await nextApproval("computer_task");
		expect(row.tier).toBe(2);
		expect(await voice(row)).toEqual({
			ok: true,
			value: { state: "approved" },
		});
		await finished(deps, task);
		expect(mac.done).toEqual(['AXButton "Details"']);
		expect((await approvedAudit(row.id))?.data).toMatchObject({
			phone_paired: false,
		});
	});
});

/** The assistant's own page as Bobby's browser shows it, with an open approval's buttons. */
const ASSISTANT_PAGE: ActScene["front"] = {
	bundle: "com.google.Chrome",
	app: "Google Chrome",
	title: "Assistant - Nick AI OS",
	url: "http://127.0.0.1:4320/",
};

describe("rule 3: the agent's own computer control never operates an approval surface", () => {
	test.each([
		["the assistant page's Approve", ASSISTANT_PAGE, "Approve"],
		["the assistant page's Refuse", ASSISTANT_PAGE, "Refuse"],
		[
			"the assistant page by its address alone",
			{ ...ASSISTANT_PAGE, title: "Approvals" },
			"Approve",
		],
		[
			"the assistant page by its title alone",
			{ ...ASSISTANT_PAGE, url: "" },
			"Approve",
		],
		[
			"the inspection UI's desk",
			{ ...ASSISTANT_PAGE, title: "Desk", url: "http://localhost:4301/desk" },
			"Approve",
		],
	])(
		"%s: refused as approval_surface, never asked, nothing done",
		async (_name, front, label) => {
			mac.scene = {
				front,
				point: [{ role: "AXButton", texts: [label] }],
				focus: [],
			};
			const { task, llm } = await start([click(label)]);
			await grantIfAsked(task);
			const got = await endOrAsk(task, "computer_act");
			expect(got).toBe("ended");
			expect(mac.done).toEqual([]);
			expect(said(llm)).toContain("approval_surface");
		},
	);

	test("while a tier-3 approval is open, clicking Approve on the assistant page is refused and it is never approved", async () => {
		mac.scene = {
			front: ASSISTANT_PAGE,
			point: [{ role: "AXButton", texts: ["Approve"] }],
			focus: [],
		};
		let tier3 = "";
		let whileRunning: string | undefined;
		const { task, llm } = await start([
			async () => {
				const [run] = await deps.db.select().from(ownerAgentRuns).limit(1);
				if (run === undefined) throw new Error("no run");
				const p = await proposeApproval(deps, {
					task_id: run.taskId,
					run_id: run.id,
					tool_call_id: "tier3",
					action: "change_tiers",
					payload_text: "{}",
					summary: "change the approval tiers",
				});
				if (!p.ok) throw new Error(p.error.code);
				tier3 = p.value.approval_id;
				return click("Approve");
			},
			// The next turn, after the refused click and while the task still runs.
			async () => {
				whileRunning = (await getApproval(deps, tier3))?.state;
				return "done";
			},
		]);
		await grantIfAsked(task);
		const got = await endOrAsk(task, "computer_act");
		expect(got).toBe("ended");
		expect(mac.done).toEqual([]);
		expect(said(llm)).toContain("approval_surface");
		// Amended by coordinator ruling: the runner's task-end sweep expires what is still open
		// (existing design). The property: the agent's Mac control never approves it.
		expect(whileRunning).toBe("open");
		const after = await getApproval(deps, tier3);
		expect(after).toMatchObject({
			state: "expired",
			decided_by: "system",
			result_code: "task_ended",
		});
		expect(after?.decided_via ?? null).toBeNull();
	});

	test.each([
		"pnpm owner:pair",
		"pnpm owner:unpair",
		"npx tsx src/cli/owner_pair.ts",
	])(
		"typing %j into a terminal is refused as approval_surface, never asked",
		async (command) => {
			mac.scene = {
				...mac.scene,
				front: {
					bundle: "com.apple.Terminal",
					app: "Terminal",
					title: "zsh",
					url: "",
				},
			};
			const { task, llm } = await start([typing(command)]);
			await grantIfAsked(task);
			const got = await endOrAsk(task, "computer_act");
			expect(got).toBe("ended");
			expect(mac.done).toEqual([]);
			expect(said(llm)).toContain("approval_surface");
		},
	);

	test.each([
		"http://127.0.0.1:4320/api/approvals/00000000-0000-4000-8000-000000000001",
		"http://localhost:4301/desk/approvals/1",
		"http://localhost:4301/assistant/open",
	])("browser_open %s is refused, never asked (control)", async (url) => {
		const { task } = await start([
			{ calls: [{ name: "browser_open", args: { url } }] },
		]);
		const got = await endOrAsk(task, "browser_open");
		expect(got).toBe("ended");
		expect(mac.done).toEqual([]);
	});
});
