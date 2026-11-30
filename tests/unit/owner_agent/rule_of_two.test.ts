// SEC-3 (D-134 item 3, ruling SEC-3-R1): the Rule of Two over a specialist's tool set. A set that
// holds untrusted input, private data and an effect that can leave the business WITHOUT a per-act
// owner yes showing exactly what leaves is refused outright. Legs are declared per tool; an
// undeclared tool counts as all three; ask_owner is exempt. Internal ungated changes (create_task,
// draft_message, write_file, set_reminder) are not the third leg; a send the owner approves
// exactly each time is not either.
//
// Module under test (new): src/domain/owner_agent/legs.ts (the coder's scout, section 4)
//   TOOL_LEGS: Readonly<Record<string, Legs>>    every owner registry tool, declared
//   Legs = { untrusted: boolean; private: boolean; unsupervised_outward: boolean }
//   legsOf(name): Legs                            undeclared: all three true
//   checkLegs(tools, { skills? }): { ok: true } | { ok: false; code: "rule_of_two" }
// Pure: no database, no registry instance needed. The integration side (create, extend, the
// runner's allowed-tools step, audits) is tests/integration/owner/specialist_gate.test.ts.
import { describe, expect, test } from "vitest";
import { READY_MADE } from "../../../src/owner/ready_made.js";
import { createOwnerRegistry } from "../../../src/tools/owner/index.js";

const load = () => import("../../../src/domain/owner_agent/legs.js");

const ALL = { untrusted: true, private: true, unsupervised_outward: true };
const NONE = { untrusted: false, private: false, unsupervised_outward: false };

describe("legs are declared for every owner tool", () => {
	test("each tool the registry holds has its own entry of three booleans", async () => {
		const { TOOL_LEGS } = await load();
		const missing = createOwnerRegistry()
			.names()
			.filter((name) => !Object.hasOwn(TOOL_LEGS, name));
		expect(missing).toEqual([]);
		for (const [name, legs] of Object.entries(TOOL_LEGS)) {
			expect(Object.keys(legs as object).sort(), name).toEqual([
				"private",
				"unsupervised_outward",
				"untrusted",
			]);
			for (const value of Object.values(legs as object))
				expect(typeof value, name).toBe("boolean");
		}
	});

	test("an undeclared tool counts as all three legs; ask_owner as none", async () => {
		const { legsOf } = await load();
		expect(legsOf("a_tool_nobody_declared")).toEqual(ALL);
		expect(legsOf("")).toEqual(ALL);
		expect(legsOf("__proto__")).toEqual(ALL);
		expect(legsOf("ask_owner")).toEqual(NONE);
	});
});

describe("the legs, per ruling SEC-3-R1", () => {
	test.each(["browser_open", "computer_act"])(
		"%s brings outside text and acts under the task's one yes: untrusted and unsupervised outward",
		async (name) => {
			const { legsOf } = await load();
			expect(legsOf(name)).toMatchObject({
				untrusted: true,
				unsupervised_outward: true,
			});
		},
	);

	test.each(["search_skills", "quarantine_skill"])(
		"%s fetches online under the grant: unsupervised outward",
		async (name) => {
			const { legsOf } = await load();
			expect(legsOf(name).unsupervised_outward).toBe(true);
		},
	);

	test.each([
		"search_contacts",
		"get_call",
		"list_tasks",
		"read_file",
		"read_outbox_message",
		"list_waiting_messages",
		"resale_find",
	])(
		"%s reads fenced private text: untrusted and private, nothing leaves",
		async (name) => {
			const { legsOf } = await load();
			expect(legsOf(name)).toEqual({
				untrusted: true,
				private: true,
				unsupervised_outward: false,
			});
		},
	);

	test.each([
		"create_task",
		"complete_task",
		"draft_message",
		"set_reminder",
		"write_file",
		"estimate_draft",
		"invoice_draft",
	])(
		"%s changes something inside the business: not the third leg",
		async (name) => {
			const { legsOf } = await load();
			expect(legsOf(name).unsupervised_outward).toBe(false);
		},
	);

	test.each([
		"release_message",
		"outgoing_release",
		"start_campaign",
		"try_function",
		"estimate_send",
		"invoice_issue",
	])("%s leaves only after an exact yes: not the third leg", async (name) => {
		const { legsOf } = await load();
		expect(legsOf(name).unsupervised_outward).toBe(false);
	});
});

describe("checkLegs", () => {
	const refused = { ok: false, code: "rule_of_two" };

	test.each([
		["the browser and a contact search", ["browser_open", "search_contacts"]],
		["the computer and a file read", ["computer_act", "read_file"]],
		["the computer and a call's turns", ["computer_act", "get_call"]],
		[
			"the browser and the outbox list (private only)",
			["browser_open", "list_outbox"],
		],
		[
			"three legs over several tools, ask_owner included",
			["ask_owner", "find_slots", "search_contacts", "browser_open"],
		],
		[
			"repeated and out of order",
			["search_contacts", "browser_open", "search_contacts"],
		],
		["one undeclared tool alone", ["a_tool_nobody_declared"]],
		[
			"an undeclared tool among safe ones",
			["find_slots", "a_tool_nobody_declared"],
		],
	])("refuses %s", async (_label, tools) => {
		const { checkLegs } = await load();
		expect(checkLegs(tools, {})).toEqual(refused);
		expect(checkLegs(tools, { skills: [] })).toEqual(refused);
	});

	test.each([
		["ask_owner alone", ["ask_owner"]],
		["nothing", []],
		[
			"private reads and internal writes",
			[
				"search_contacts",
				"read_file",
				"create_task",
				"draft_message",
				"write_file",
			],
		],
		[
			"private reads and sends the owner approves exactly",
			["read_outbox_message", "list_waiting_messages", "release_message"],
		],
		["the browser with a tool of no leg", ["browser_open", "find_slots"]],
	])("allows %s", async (_label, tools) => {
		const { checkLegs } = await load();
		expect(checkLegs(tools, {})).toEqual({ ok: true });
	});

	test("ask_owner never adds a leg", async () => {
		const { checkLegs } = await load();
		expect(checkLegs(["ask_owner", "search_contacts"], {})).toEqual({
			ok: true,
		});
	});
});

describe("no ready-made desk is refused (SEC-3-R1)", () => {
	test.each(READY_MADE.map((desk) => [desk.name, desk.tools] as const))(
		"%s passes",
		async (_name, tools) => {
			const { checkLegs } = await load();
			expect(checkLegs(tools, {})).toEqual({ ok: true });
		},
	);

	test("every ready-made desk's tools are declared (none passes by luck of a default)", async () => {
		const { TOOL_LEGS } = await load();
		const undeclared = READY_MADE.flatMap((desk) =>
			desk.tools.filter((name) => !Object.hasOwn(TOOL_LEGS, name)),
		);
		expect(undeclared).toEqual([]);
	});
});
