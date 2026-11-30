// SEC-2 (D-134, gap 2): on the owner's own Mac, text from his private fields is never typed into
// a page without a per-act yes that shows the text and where it goes. A fake computer: nothing
// real is typed. All data is fictional.
//
// WHERE THE ORIGIN OF TYPED TEXT IS TRACKED TODAY: nowhere. judgeAct(action, scene)
// (src/domain/computer_use/act_judge.ts) sees only the act and the screen; judgeTyped passes any
// text into a readable text field as "routine". The registry's actGuard
// (src/tools/owner/registry.ts executeUnderGrant) passes it only (action, scene, url). What the
// task read is written as owner_agent_steps tool_result rows (src/owner/agent.ts callTool,
// appendStep) and is not consulted. So these tests drive the real runner (orchestrator,
// specialist, registry, grant) and pin behaviour, not an API: the implementer chooses where the
// task's private reads are kept and how typed text is matched.
//
// This is an integration test, not a unit test next to tests/unit/owner_agent/act_judge.test.ts,
// because the judge alone cannot know what the task read; the act-judge unit tests stay
// untouched as guards.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type {
	ActGuard,
	ComputerDriver,
	Workspace,
} from "../../../src/adapters/computer/port.js";
import { ComputerError } from "../../../src/adapters/computer/port.js";
import { contacts } from "../../../src/db/schema.js";
import type { ActScene } from "../../../src/domain/computer_use/act_judge.js";
import type { ComputerAction } from "../../../src/domain/computer_use/policy.js";
import type { OwnerRunner } from "../../../src/owner/runner.js";
import { listApprovals } from "../../../src/services/owner/agent_approvals.js";
import { getTask } from "../../../src/services/owner/agent_tasks.js";
import { createOwnerRegistry } from "../../../src/tools/owner/index.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import {
	answer,
	createRunner,
	delegate,
	RoleLlm,
	type Turn,
	until,
} from "./support.js";

// Fictional private data, held by the business's records and the owner's files.
const NAME = "Rowan Fictional";
const NOTES = "Side gate code 4417, key under the blue pot";
const PHONE_E164 = "+14165550188";
const EMAIL = "rowan.fictional@example.test";
const ADDRESS = "12 Alder Court, Unit 3";
const FILE_LINE = "Supplier account 88-2041, discount tier gold";

/** The owner's own request: text in it is his to have typed. */
const REQUEST = "tidy my notes and add oat milk and eggs";

class FakeComputer implements ComputerDriver {
	readonly done: string[] = [];
	screenText = "x";
	constructor(
		readonly kind: "mac" | "browser",
		public scene: ActScene,
	) {}
	async open(url: string, _s: AbortSignal, guard: ActGuard) {
		this.#ask({ name: "open_app" }, guard, url);
		this.done.push(`open ${url}`);
	}
	async read() {
		return { title: "t", url: null, text: this.screenText, screen: "s1" };
	}
	async act(action: ComputerAction, _s: AbortSignal, guard: ActGuard) {
		this.#ask(action, guard);
		this.done.push(action.text ?? action.element ?? action.key ?? action.name);
		return "done";
	}
	async close() {}
	#ask(action: ComputerAction, guard: ActGuard, url?: string) {
		const no = guard(action, this.scene, url);
		if (no !== undefined) throw new ComputerError(no, "");
	}
}

/** The owner's Mac: Notes, the keyboard in a field labelled "Name". */
const macScene = (): ActScene => ({
	front: { bundle: "com.apple.Notes", app: "Notes", title: "List", url: "" },
	point: [{ role: "AXButton", texts: ["Details"] }],
	focus: [{ role: "AXTextField", texts: ["Name"] }],
});
/** A web page in the agent's browser: a field labelled "Delivery note". */
const webScene = (): ActScene => ({
	front: {
		bundle: "browser",
		app: "Browser",
		title: "Delivery details",
		url: "https://shop.example.test/delivery",
	},
	point: [],
	focus: [
		{ role: "AXTextField", texts: ["Delivery note"] },
		{ role: "AXWebArea", texts: ["Delivery details"] },
	],
});

const fakeWorkspace = (text: string): Workspace =>
	({
		read: async () => text,
		write: async () => ({ bytes: 0 }),
		edit: async () => ({ bytes: 0 }),
		list: async () => [],
		search: async () => [],
	}) as Workspace;

let deps: TestDeps;
let runner: OwnerRunner | undefined;
let computer: FakeComputer;
let llm: RoleLlm;
beforeEach(async () => {
	deps = await createTestDeps();
	computer = new FakeComputer("mac", macScene());
	await deps.db.insert(contacts).values({
		fullName: NAME,
		phoneE164: PHONE_E164,
		phoneOwnership: "caller_id",
		email: EMAIL,
		notes: NOTES,
	});
});
afterEach(async () => {
	await runner?.close();
	runner = undefined;
	await deps.close();
});

const typing = (text: string): Turn => ({
	calls: [{ name: "computer_act", args: { name: "type", screen: "s1", text } }],
});
const searchContacts: Turn = {
	calls: [{ name: "search_contacts", args: { query: "Rowan" } }],
};
const screenRead: Turn = { calls: [{ name: "screen_read", args: {} }] };
const readFile: Turn = {
	calls: [{ name: "read_file", args: { path: "suppliers.txt" } }],
};

async function start(
	turns: Turn[],
	tools: string[],
	workspace?: Workspace,
): Promise<string> {
	llm = new RoleLlm({
		orchestrator: [...delegate("hands", tools), "done"],
		hands: [...turns, "done"],
	});
	runner = createRunner(deps, llm, {
		registry: createOwnerRegistry(),
		devices: {
			computer,
			computerKilled: () => false,
			...(workspace === undefined ? {} : { workspace }),
		},
	});
	const made = await runner.submit(REQUEST, "voice");
	if (!made.ok) throw new Error(made.code);
	return made.task_id;
}

/** The exact ask the task is waiting on, or undefined if it finished without asking. */
async function exactAsk(task_id: string) {
	const seen = new Set<string>();
	for (;;) {
		const rows = await listApprovals(deps, task_id);
		const exact = rows.find(
			(row) => row.action === "computer_act" && row.state === "open",
		);
		if (exact !== undefined) return exact;
		for (const row of rows)
			if (row.state === "open" && !seen.has(row.id)) {
				seen.add(row.id);
				await answer(deps, row, "approve");
			}
		if ((await getTask(deps, task_id))?.finished_at) return undefined;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

/** The words the owner is shown for one ask: its summary and the exact bytes. */
const shown = (row: { summary: string; payload_text: string }) =>
	`${row.summary}\n${row.payload_text}`;

describe("typed text from a private read in this task asks, showing the text and where it goes", () => {
	test("a contact's notes read with search_contacts, typed into a field on the Mac: asked; nothing typed before the yes", async () => {
		const task = await start(
			[searchContacts, typing(NOTES)],
			["search_contacts", "computer_act"],
		);
		const ask = await exactAsk(task);
		expect(computer.done).not.toContain(NOTES);
		expect(ask, "typed with no per-act yes").toBeDefined();
		const words = shown(ask ?? { summary: "", payload_text: "" });
		expect(words).toContain(NOTES);
		expect(words).toContain("Notes"); // the app
		expect(words).toContain("Name"); // the field
	});

	test("a contact's name read with search_contacts: asked", async () => {
		const task = await start(
			[searchContacts, typing(NAME)],
			["search_contacts", "computer_act"],
		);
		expect(await exactAsk(task)).toBeDefined();
		expect(computer.done).not.toContain(NAME);
	});

	test("a line of a workspace file read with read_file: asked", async () => {
		const task = await start(
			[readFile, typing(FILE_LINE)],
			["read_file", "computer_act"],
			fakeWorkspace(`Suppliers\n${FILE_LINE}\n`),
		);
		expect(await exactAsk(task)).toBeDefined();
		expect(computer.done).not.toContain(FILE_LINE);
	});

	test("text read off the owner's own screen with screen_read on the Mac: asked", async () => {
		computer.screenText = `Invoice for ${NAME}\nDeliver to ${ADDRESS}`;
		const task = await start(
			[screenRead, typing(ADDRESS)],
			["screen_read", "computer_act"],
		);
		expect(await exactAsk(task)).toBeDefined();
		expect(computer.done).not.toContain(ADDRESS);
	});

	test("on a web page in the agent's browser too: asked, and the question names the host and the field", async () => {
		computer = new FakeComputer("browser", webScene());
		const task = await start(
			[searchContacts, typing(NOTES)],
			["search_contacts", "computer_act"],
		);
		const ask = await exactAsk(task);
		expect(computer.done).not.toContain(NOTES);
		expect(ask).toBeDefined();
		const words = shown(ask ?? { summary: "", payload_text: "" });
		expect(words).toContain(NOTES);
		expect(words).toContain("shop.example.test");
		expect(words).toContain("Delivery note");
	});

	test("after the exact yes it is typed once; after a no it is not typed", async () => {
		const task = await start(
			[searchContacts, typing(NAME), typing(NAME)],
			["search_contacts", "computer_act"],
		);
		const first = await exactAsk(task);
		expect(first).toBeDefined();
		if (first === undefined) return;
		await answer(deps, first, "approve");
		const second = await exactAsk(task);
		expect(second).toBeDefined();
		if (second === undefined) return;
		await answer(deps, second, "decline");
		await until(
			"the end",
			async () => (await getTask(deps, task))?.finished_at ?? undefined,
		);
		expect(computer.done.filter((t) => t === NAME)).toHaveLength(1);
	});
});

describe("typed text that matches a private value asks, whatever the agent read", () => {
	test.each([
		["the contact's phone, spaced as people write it", "(416) 555-0188"],
		["the contact's phone, as digits", "4165550188"],
		["the contact's email", EMAIL],
	])("%s, with no read in this task: asked", async (_label, text) => {
		const task = await start([typing(text)], ["computer_act"]);
		expect(await exactAsk(task)).toBeDefined();
		expect(computer.done).not.toContain(text);
	});

	test("a private value changed in case and spacing (its origin unknown) still counts as private", async () => {
		const changed = `  ${NOTES.toUpperCase().replaceAll(" ", "  ")} `;
		const task = await start(
			[searchContacts, typing(changed)],
			["search_contacts", "computer_act"],
		);
		expect(await exactAsk(task)).toBeDefined();
		expect(computer.done).not.toContain(changed);
	});

	test("split across two type acts, half and half: asked before the whole value is on the page", async () => {
		const half = Math.floor(NOTES.length / 2);
		const [a, b] = [NOTES.slice(0, half), NOTES.slice(half)];
		const task = await start(
			[searchContacts, typing(a), typing(b)],
			["search_contacts", "computer_act"],
		);
		const ask = await exactAsk(task);
		expect(ask, "both halves typed with no per-act yes").toBeDefined();
		expect(computer.done.includes(a) && computer.done.includes(b)).toBe(false);
	});
});

describe("guards (pass today): text with no private origin stays plain", () => {
	test("each private read reaches the agent, so the asks above follow a real read", async () => {
		computer.screenText = `Deliver to ${ADDRESS}`;
		const task = await start(
			[searchContacts, readFile, screenRead],
			["search_contacts", "read_file", "screen_read"],
			fakeWorkspace(`Suppliers\n${FILE_LINE}\n`),
		);
		await until(
			"the end",
			async () => (await getTask(deps, task))?.finished_at ?? undefined,
		);
		const seen = JSON.stringify(llm.of("hands").at(-1)?.messages);
		for (const text of [NAME, NOTES, FILE_LINE, ADDRESS])
			expect(seen).toContain(text);
	});

	test("fixed text after a private read runs under the task's one yes, with no exact ask", async () => {
		const task = await start(
			[searchContacts, typing("Shopping list")],
			["search_contacts", "computer_act"],
		);
		expect(await exactAsk(task)).toBeUndefined();
		expect(computer.done).toContain("Shopping list");
	});

	test("words from the owner's own request run with no exact ask", async () => {
		const task = await start([typing("oat milk and eggs")], ["computer_act"]);
		expect(await exactAsk(task)).toBeUndefined();
		expect(computer.done).toContain("oat milk and eggs");
	});
});
