// "One spoken yes per task; sending, spending and deleting need asking" (the owner, 2026-11-24).
// A fake computer: nothing is clicked, typed or opened.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type {
	ActGuard,
	ComputerDriver,
} from "../../../src/adapters/computer/port.js";
import { ComputerError } from "../../../src/adapters/computer/port.js";
import { auditEvents } from "../../../src/db/schema.js";
import type { ActScene } from "../../../src/domain/computer_use/act_judge.js";
import type { ComputerAction } from "../../../src/domain/computer_use/policy.js";
import type { OwnerRunner } from "../../../src/owner/runner.js";
import {
	closeOpenApprovals,
	listApprovals,
} from "../../../src/services/owner/agent_approvals.js";
import { createOwnerRegistry } from "../../../src/tools/owner/index.js";
import type { OwnerToolRegistry } from "../../../src/tools/owner/registry.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import {
	answer,
	createRunner,
	delegate,
	finished,
	openApproval,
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
	before: () => void = () => undefined;
	async open(url: string, _s: AbortSignal, guard: ActGuard) {
		this.#ask({ name: "open_app" }, guard, url);
		this.done.push(`open ${url}`);
	}
	async read() {
		return { title: "t", url: null, text: "x", screen: "s1" };
	}
	async act(action: ComputerAction, _s: AbortSignal, guard: ActGuard) {
		this.before();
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
let killed = false;
beforeEach(async () => {
	deps = await createTestDeps();
	mac = new FakeMac();
	registry = createOwnerRegistry();
	killed = false;
});
afterEach(async () => {
	await runner?.close();
	runner = undefined;
	await deps.close();
});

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
const results: string[] = [];
async function start(
	turns: (Turn | (() => Turn | Promise<Turn>))[],
	more = {},
) {
	results.length = 0;
	const llm = new RoleLlm({
		orchestrator: [
			...delegate("hands", [
				"computer_act",
				"browser_open",
				...("devices" in more ? ["run_command"] : []),
			]),
			"done",
		],
		hands: [...turns, "done"],
	});
	runner = createRunner(deps, llm, {
		registry,
		devices: { computer: mac, computerKilled: () => killed },
		...more,
	});
	const made = await runner.submit("tidy my notes", "voice");
	if (!made.ok) throw new Error(made.code);
	return { task: made.task_id, llm };
}
const said = (llm: RoleLlm) => JSON.stringify(llm.of("hands").at(-1)?.messages);
const yes = async () => answer(deps, await openApproval(deps), "approve");
const nextApproval = (action: string) =>
	until(`a ${action} approval`, async () =>
		(await listApprovals(deps)).find((row) => row.action === action),
	);
const audits = async (action: string) =>
	(await deps.db.select().from(auditEvents)).filter((r) => r.action === action);

describe("one yes for the task", () => {
	test("nothing runs before it; it names the task and the time; then plain acts run, each audited with it", async () => {
		const { task } = await start([
			click("Details"),
			typing("milk"),
			click("Details"),
		]);
		const grant = await openApproval(deps);
		expect(mac.done).toEqual([]);
		expect(grant.action).toBe("computer_task");
		expect(JSON.parse(grant.payload_text)).toEqual({
			task: "tidy my notes",
			minutes: 15,
		});
		expect(registry.control(deps.clock.now())).toEqual([]);
		await answer(deps, grant, "approve");
		await finished(deps, task);
		expect(mac.done).toHaveLength(3);
		const used = await audits("owner_computer_act");
		expect(used).toHaveLength(3);
		for (const row of used)
			expect(row.data).toMatchObject({ grant_id: grant.id });
		expect((await listApprovals(deps, task)).map((r) => r.action)).toEqual([
			"computer_task",
		]);
		expect(registry.control(deps.clock.now())).toEqual([]);
	});

	test("a no, or no answer, runs nothing, and a no is not asked again in that task", async () => {
		const { task, llm } = await start([click("Details"), click("Details")]);
		await answer(deps, await openApproval(deps), "decline");
		await finished(deps, task);
		expect(mac.done).toEqual([]);
		expect(await listApprovals(deps, task)).toHaveLength(1);
		expect(said(llm)).toContain("owner_refused");
	});

	test.each([
		["send", "Send"],
		["spend", "Buy now"],
		["delete", "Delete"],
		["permission", "Allow"],
		["unknown", ""],
	])(
		"inside it, %s still asks for that exact act, and a no stops it",
		async (_why, label) => {
			mac.scene = {
				...mac.scene,
				point: [{ role: "AXButton", texts: [label] }],
			};
			const { task } = await start([click("Details")]);
			await answer(deps, await nextApproval("computer_task"), "approve");
			const exact = await nextApproval("computer_act");
			expect(mac.done).toEqual([]);
			expect(JSON.parse(exact.payload_text)).toMatchObject({
				name: "click",
				screen: "s1",
			});
			await answer(deps, exact, "decline");
			await finished(deps, task);
			expect(mac.done).toEqual([]);
		},
	);

	test("an exact yes runs that act once", async () => {
		mac.scene = {
			...mac.scene,
			point: [{ role: "AXButton", texts: ["Send"] }],
		};
		const { task } = await start([click("Send")]);
		await answer(deps, await nextApproval("computer_task"), "approve");
		await answer(deps, await nextApproval("computer_act"), "approve");
		await finished(deps, task);
		expect(mac.done).toEqual(['AXButton "Send"']);
	});

	test("typing in a terminal and an address that carries data ask", async () => {
		// Ruling SEC-1-R1 (D-134): a page opens without a yes only on a listed host, so this test
		// lists x.test; the long query to it is still asked, as before.
		registry = (
			createOwnerRegistry as unknown as (options: {
				readonly allowed_hosts: readonly string[];
			}) => OwnerToolRegistry
		)({ allowed_hosts: ["x.test"] });
		mac.scene = {
			...mac.scene,
			front: { ...mac.scene.front, bundle: "com.apple.Terminal" },
		};
		const { task } = await start([
			typing("rm x"),
			{
				calls: [
					{
						name: "browser_open",
						args: { url: `https://x.test/?q=${"a".repeat(200)}` },
					},
				],
			},
			{
				calls: [{ name: "browser_open", args: { url: "https://x.test/news" } }],
			},
		]);
		await answer(deps, await nextApproval("computer_task"), "approve");
		await answer(deps, await nextApproval("computer_act"), "decline");
		await answer(deps, await nextApproval("browser_open"), "decline");
		await finished(deps, task);
		expect(mac.done).toEqual(["open https://x.test/news"]);
	});

	test("it covers nothing but the computer: a command with network still asks", async () => {
		const shell = {
			kind: "sandbox" as const,
			run: async () => {
				throw new Error("ran");
			},
		};
		const { task } = await start(
			[
				click("Details"),
				{
					calls: [
						{ name: "run_command", args: { command: "curl x", network: true } },
					],
				},
			],
			{ devices: { computer: mac, shell } },
		);
		await answer(deps, await nextApproval("computer_task"), "approve");
		await answer(deps, await nextApproval("run_command"), "decline");
		await finished(deps, task);
	});
});

describe("when it ends", () => {
	test("another task has none of it", async () => {
		let free: (turn: Turn) => void = () => undefined;
		const held = new Promise<Turn>((resolve) => {
			free = resolve;
		});
		await start([click("Details"), () => held]);
		await answer(deps, await openApproval(deps), "approve");
		await until("the act", async () => mac.done.length === 1);
		expect(registry.control(deps.clock.now())).toHaveLength(1);
		const other = createRunner(
			deps,
			new RoleLlm({
				orchestrator: [...delegate("other", ["computer_act"]), "done"],
				other: [click("Details"), "done"],
			}),
			{ registry, devices: { computer: mac } },
		);
		await other.submit("something else", "voice");
		const asked = await openApproval(deps);
		expect(JSON.parse(asked.payload_text)).toMatchObject({
			task: "something else",
		});
		expect(mac.done).toHaveLength(1);
		await other.close();
		free("done");
	});

	test("after fifteen minutes it asks again, and an act that waited past it does not run", async () => {
		const { task } = await start([
			click("Details"),
			() => {
				deps.clock.advance(15 * 60_000);
				return click("Details");
			},
		]);
		await yes();
		await until("one act", async () => mac.done.length === 1);
		const again = await openApproval(deps);
		expect(again.action).toBe("computer_task");
		expect(mac.done).toHaveLength(1);
		mac.before = () => {
			mac.before = () => undefined;
			deps.clock.advance(15 * 60_000);
		};
		await answer(deps, again, "approve");
		const third = await until("a third ask", async () =>
			(await listApprovals(deps)).find((row) => row.id !== again.id),
		);
		expect(mac.done).toHaveLength(1);
		await answer(deps, third, "decline");
		await finished(deps, task);
		expect(mac.done).toHaveLength(1);
	});

	test("stop ends it at once, with the act that was about to run", async () => {
		mac.before = () => {
			void runner?.stop(task);
		};
		const { task } = await start([click("Details"), click("Details")]);
		await yes();
		await finished(deps, task);
		expect(mac.done).toEqual([]);
		expect(registry.control(deps.clock.now())).toEqual([]);
		expect((await audits("owner_computer_grant_ended")).length).toBe(1);
	});

	test("the kill switch ends it, and lifting the switch does not bring it back", async () => {
		const { task } = await start([
			click("Details"),
			async () => {
				killed = true;
				await until(
					"the end",
					async () => registry.control(deps.clock.now()).length === 0,
				);
				return click("Details");
			},
			() => {
				killed = false;
				return click("Details");
			},
		]);
		await yes();
		const again = await nextApproval("computer_task");
		expect(mac.done).toHaveLength(1);
		await answer(deps, again, "decline");
		await finished(deps, task);
		expect(mac.done).toHaveLength(1);
	});

	test("a restart does not resume it: an old yes grants nothing", async () => {
		const { task } = await start([click("Details"), click("Details")]);
		const old = await openApproval(deps);
		await runner?.close();
		registry = createOwnerRegistry();
		const llm = new RoleLlm({
			orchestrator: ["done"],
			hands: [click("Details"), "done"],
		});
		await answer(deps, old, "approve");
		runner = createRunner(deps, llm, { registry, devices: { computer: mac } });
		await runner.resume();
		const after = await until("an end or a new ask", async () => {
			const open = await listApprovals(deps);
			return open[0] ?? ((await finishedYet(task)) ? "ended" : undefined);
		});
		expect(registry.control(deps.clock.now())).toEqual([]);
		expect(mac.done).toEqual([]);
		if (after !== "ended") expect(after.id).not.toBe(old.id);
	});

	test("thirty acts in a minute is the most", async () => {
		const { task, llm } = await start(
			Array.from({ length: 33 }, () => click("Details")),
		);
		await yes();
		await finished(deps, task);
		expect(mac.done).toHaveLength(30);
		expect(said(llm)).toContain("rate_limited");
	});

	test("an expired or closed ask is no grant", async () => {
		const { task } = await start([click("Details")]);
		await openApproval(deps);
		await closeOpenApprovals(deps, task, "test");
		await finished(deps, task);
		expect(mac.done).toEqual([]);
	});
});

async function finishedYet(id: string): Promise<boolean> {
	const { getTask } = await import(
		"../../../src/services/owner/agent_tasks.js"
	);
	return (await getTask(deps, id))?.finished_at != null;
}
