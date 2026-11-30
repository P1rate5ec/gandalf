// FROZEN (fix round 2, security review F4, mutant M2). Written by the test author; implementers may
// not edit this file. The real registry on a migrated database (PGlite), a fake Mac at the adapter
// edge (nothing is clicked).
//
// A computer act approved exactly at one tier is judged again when the driver is about to do it
// (registry.ts #approvedGuard). If the screen changed between the yes and the act so that the act is
// now of a higher tier (a plain button became "Buy now"), the act is refused with
// `needs_its_own_approval` before the driver acts. If the re-judge itself throws, the act does not
// happen either (fail closed). M2 (`return false` in place of the tier comparison) and a guard that
// swallows the re-judge's error must both fail here.
//
// Interfaces: tool_bench.ts (proposes at the action's own tier, computer_act = 1, approves at the
// inspection page, then `between`, then registry.execute with the approval); the computer_act tool
// returns a ComputerError's code as `refused`.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type {
	ActGuard,
	ComputerDriver,
} from "../../../src/adapters/computer/port.js";
import { ComputerError } from "../../../src/adapters/computer/port.js";
import type { ActScene } from "../../../src/domain/computer_use/act_judge.js";
import type { ComputerAction } from "../../../src/domain/computer_use/policy.js";
import { listApprovals } from "../../../src/services/owner/agent_approvals.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { toolBench } from "./tool_bench.js";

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
let mac: FakeMac;
beforeEach(async () => {
	deps = await createTestDeps();
	mac = new FakeMac();
});
afterEach(() => deps.close());

const CLICK = {
	name: "click",
	screen: "s1",
	element: 'AXButton "Details"',
	x: 1,
	y: 2,
};

describe("the driver-time re-judge (kills M2)", () => {
	test("approved at tier 1, then the screen turns into Buy now: refused needs_its_own_approval, the driver never acts", async () => {
		const bench = await toolBench(deps, { computer: mac });
		const result = await bench.run("computer_act", CLICK, async () => {
			mac.scene = {
				...mac.scene,
				point: [{ role: "AXButton", texts: ["Buy now"] }],
			};
		});
		const [row] = await listApprovals(deps, bench.task_id);
		expect(row?.tier).toBe(1);
		expect(result).toMatchObject({
			status: "refused",
			code: "needs_its_own_approval",
		});
		expect(mac.done).toEqual([]);
	});

	test("approved at tier 1, then the click lands in Terminal: refused needs_its_own_approval (terminal is tier 2, D-147)", async () => {
		const bench = await toolBench(deps, { computer: mac });
		const result = await bench.run("computer_act", CLICK, async () => {
			mac.scene = {
				...mac.scene,
				front: {
					bundle: "com.apple.Terminal",
					app: "Terminal",
					title: "zsh",
					url: "",
				},
			};
		});
		expect(result).toMatchObject({
			status: "refused",
			code: "needs_its_own_approval",
		});
		expect(mac.done).toEqual([]);
	});

	test("a re-judge that throws stops the act: nothing is done and the call is not ok", async () => {
		const bench = await toolBench(deps, { computer: mac });
		const result = await bench
			.run("computer_act", CLICK, async () => {
				const front = mac.scene.front;
				const focus = mac.scene.focus;
				mac.scene = {
					front,
					focus,
					get point(): ActScene["point"] {
						throw new Error("the screen could not be read");
					},
				};
			})
			.catch((error: unknown) => ({
				status: "threw",
				code: error instanceof Error ? error.message : "",
			}));
		expect(result.status).not.toBe("ok");
		expect(mac.done).toEqual([]);
	});

	test("approved at tier 1 and the screen is unchanged: the act runs once (control)", async () => {
		const bench = await toolBench(deps, { computer: mac });
		const result = await bench.run("computer_act", CLICK);
		expect(result.status).toBe("ok");
		expect(mac.done).toEqual(['AXButton "Details"']);
	});
});
