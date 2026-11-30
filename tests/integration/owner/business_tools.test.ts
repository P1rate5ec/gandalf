// The business by talking: the owner's follow-ups, jobs, money rules, alerts and record.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	calls,
	contacts,
	negotiationPolicies,
	ownerAlerts,
	tasks,
} from "../../../src/db/schema.js";
import { STARTER_TEMPLATES } from "../../../src/domain/automations/run/templates.js";
import { READY_MADE } from "../../../src/owner/ready_made.js";
import { functionsBoard } from "../../../src/services/follow_ups/board.js";
import {
	consoleOptOut,
	recordConsent,
} from "../../../src/services/follow_ups/owner_consent.js";
import {
	createOwnerRegistry,
	ORCHESTRATOR_TOOL_NAMES,
} from "../../../src/tools/owner/index.js";
import { OFFICE_TOOLS } from "../../../src/tools/owner/office_tools.js";
import { OUTBOX_TOOLS } from "../../../src/tools/owner/outbox_tools.js";
import {
	RESALE_PHOTO_TOOLS,
	RESALE_TOOLS,
} from "../../../src/tools/owner/resale_tools.js";
import { createTestDeps, type TestDeps } from "../services/support.js";
import { type Bench, toolBench } from "./tool_bench.js";

const CONFIG = {
	business: { name: "Example Build Co" },
	locale: { timezone: "America/Toronto", default_country: "CA" },
};
let deps: TestDeps;
let bench: Bench;
beforeEach(async () => {
	deps = await createTestDeps(CONFIG);
	bench = await toolBench(deps);
});
afterEach(() => deps.close());

async function contact(): Promise<string> {
	const [row] = await deps.db
		.insert(contacts)
		.values({
			fullName: "Pat Example",
			phoneE164: "+14165551234",
			phoneOwnership: "caller_id",
		})
		.returning({ id: contacts.id });
	return row?.id ?? "";
}
const asData = (r: { data?: Record<string, unknown> }, key: string) =>
	(r.data?.[key] ?? []) as Record<string, unknown>[];

describe("the 30 functions", () => {
	test("are listed, and one is switched on only after a yes to its own name", async () => {
		const shown = await bench.run("show_functions");
		const rows = asData(shown, "functions");
		expect(rows).toHaveLength(30);
		const one = rows[0] as { number: number; name: string };
		const args = {
			function_number: one.number,
			function_name: one.name,
			enabled: true,
		};
		expect(bench.gate("switch_function", args)).toBe("approve");
		expect(await bench.bare("switch_function", args)).toMatchObject({
			status: "refused",
			code: "needs_approval",
		});
		expect(await bench.run("switch_function", args)).toMatchObject({
			status: "ok",
		});
		const board = await functionsBoard(deps, { now: deps.clock.now() });
		expect(board.find((r) => r.number === one.number)?.switch_on).toBe(true);
	});

	test("a switch under another function's name is refused", async () => {
		const rows = asData(await bench.run("show_functions"), "functions");
		const [a, b] = rows as { number: number; name: string }[];
		expect(
			await bench.run("switch_function", {
				function_number: a?.number,
				function_name: b?.name,
				enabled: true,
			}),
		).toMatchObject({ status: "refused", code: "name_mismatch" });
	});

	test("trying one out is gated and its switch still has to be on", async () => {
		const args = { function_number: 2 };
		expect(bench.gate("try_function", args)).toBe("approve");
		expect(await bench.run("try_function", args)).toMatchObject({
			status: "refused",
			code: "not_allowed",
		});
	});
});

describe("wording, settings and campaigns", () => {
	test("a draft is free; using it needs a yes to the very words", async () => {
		const body = STARTER_TEMPLATES.missed_call;
		const made = await bench.run("draft_wording", {
			trigger_id: "missed_call",
			channel: "sms",
			body,
		});
		expect(made.status).toBe("ok");
		const template_id = made.data?.template_id as string;
		const use = { template_id, trigger_id: "missed_call", channel: "sms" };
		expect(bench.gate("use_wording", { ...use, body })).toBe("approve");
		expect(
			await bench.run("use_wording", { ...use, body: `${body} more` }),
		).toMatchObject({ status: "refused", code: "changed" });
		expect(await bench.run("use_wording", { ...use, body })).toMatchObject({
			status: "ok",
		});
		const list = await bench.run("list_wordings");
		expect(asData(list, "wordings")[0]).toMatchObject({ status: "approved" });
		// The words themselves are fenced, not code's.
		expect(JSON.stringify(list.data)).not.toContain("sorry we missed");
		expect(list.untrusted?.[0]?.text).toContain("sorry we missed");
	});

	test("a setting is gated and must be valid for its key", async () => {
		const args = { key: "review_wait_minutes", value_json: "60" };
		expect(bench.gate("set_follow_up_setting", args)).toBe("approve");
		expect(await bench.run("set_follow_up_setting", args)).toMatchObject({
			status: "ok",
		});
		const list = await bench.run("list_follow_up_settings");
		expect(
			asData(list, "settings").find((s) => s.key === "review_wait_minutes"),
		).toMatchObject({ value: "60" });
		expect(
			await bench.run("set_follow_up_setting", {
				key: "review_wait_minutes",
				value_json: "-1",
			}),
		).toMatchObject({ status: "refused", code: "invalid_input" });
	});

	test("an announcement with a price is refused; starting a run is gated", async () => {
		expect(
			await bench.run("add_announcement", { subject: "20% off decks" }),
		).toMatchObject({ status: "refused" });
		// m-2 (D-133): start_campaign carries the hash of the campaign Bobby was shown; without
		// one it is invalid_arguments (follow_up_hash.test.ts). Any well-formed hash reaches the gate.
		expect(
			bench.gate("start_campaign", {
				campaign_id: deps.ids.uuid(),
				trigger_id: "pre_season",
				audience_count: 3,
				content_sha256: "0".repeat(64),
			}),
		).toBe("approve");
	});
});

describe("jobs", () => {
	test("a job is created, started and finished, each after a yes", async () => {
		const contact_id = await contact();
		const make = { contact_id, lead_id: "", service_id: "" };
		expect(bench.gate("create_job", make)).toBe("approve");
		const made = await bench.run("create_job", make);
		expect(made.status).toBe("ok");
		const job_id = made.data?.job_id as string;
		for (const name of ["start_job", "finish_job"])
			expect(await bench.run(name, { job_id }), name).toMatchObject({
				status: "ok",
			});
		expect(await bench.run("start_job", { job_id })).toMatchObject({
			status: "refused",
		});
	});

	test("the job desk fences the customer's name", async () => {
		const contact_id = await contact();
		await bench.run("create_job", { contact_id, lead_id: "", service_id: "" });
		const desk = await bench.run("show_job_desk");
		expect(asData(desk, "jobs")).toHaveLength(1);
		expect(JSON.stringify(desk.data)).not.toContain("Pat Example");
		expect(JSON.stringify(desk.untrusted)).toContain("Pat Example");
	});
});

describe("money rules", () => {
	test("an offer is drafted free and used only with the amount shown", async () => {
		const offer = {
			kind: "referral_reward",
			amount_minor: 2500,
			currency: "CAD",
		};
		const made = await bench.run("draft_offer_policy", offer);
		const policy_id = made.data?.policy_id as string;
		expect(bench.gate("use_offer_policy", { policy_id, ...offer })).toBe(
			"approve",
		);
		expect(
			await bench.run("use_offer_policy", {
				policy_id,
				...offer,
				amount_minor: 9900,
			}),
		).toMatchObject({ status: "refused", code: "changed" });
		expect(
			await bench.run("use_offer_policy", { policy_id, ...offer }),
		).toMatchObject({ status: "ok" });
		const list = await bench.run("list_offer_policies");
		expect(asData(list, "policies")[0]).toMatchObject({
			status: "active",
			amount: "25.00 CAD",
		});
	});

	test("a negotiation version is turned on only with its exact rules", async () => {
		const rules = {
			version: 1,
			currency: "CAD",
			default_rule: { max_discount_bps: 500 },
			required_terms: { validity_days: 7 },
			approval: "owner_required",
		};
		const { parseNegotiationPolicy } = await import(
			"../../../src/domain/pricing/index.js"
		);
		const parsed = parseNegotiationPolicy(rules);
		if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
		const id = deps.ids.uuid();
		await deps.db.insert(negotiationPolicies).values({
			id,
			version: 1,
			status: "draft",
			rules: parsed.value,
			createdAt: deps.clock.now(),
		});
		const list = await bench.run("show_negotiation");
		const shown = asData(list, "versions")[0] as { rules_json: string };
		const args = { policy_id: id, version: 1, rules_json: shown.rules_json };
		expect(bench.gate("use_negotiation_policy", args)).toBe("approve");
		expect(
			await bench.run("use_negotiation_policy", {
				...args,
				rules_json: shown.rules_json.replace("500", "900"),
			}),
		).toMatchObject({ status: "refused", code: "changed" });
		expect(await bench.run("use_negotiation_policy", args)).toMatchObject({
			status: "ok",
		});
		expect(bench.gate("turn_off_negotiation", { version: 1 })).toBe("approve");
		expect(
			await bench.run("turn_off_negotiation", { version: 2 }),
		).toMatchObject({ status: "refused", code: "changed" });
		expect(
			await bench.run("turn_off_negotiation", { version: 1 }),
		).toMatchObject({ status: "ok" });
	});
});

describe("the front desk", () => {
	test("consent and opt-outs are read, with addresses masked, and nothing writes them", async () => {
		const contact_id = await contact();
		await recordConsent(deps, {
			contact_id,
			channel: "sms",
			purpose: "service",
			status: "given",
			source: "in_person",
			wording_version: "v1",
		});
		await consoleOptOut(deps, { contact_id, channel: "sms" });
		const seen = await bench.run("show_consent", { contact_id });
		expect(asData(seen, "consents")).toHaveLength(1);
		expect(asData(seen, "opt_outs")).toHaveLength(1);
		expect(JSON.stringify(seen)).not.toContain("4165551234");
		for (const name of createOwnerRegistry().names())
			expect(name).not.toMatch(/(record|revoke|clear|set)_(consent|opt)/);
	});

	test("an alert is acknowledged after a yes, and stays what it was", async () => {
		const call_id = deps.ids.uuid();
		await deps.db.insert(calls).values({
			id: call_id,
			direction: "inbound",
			provider: "simulator",
			providerCallId: "p1",
			startedAt: deps.clock.now(),
		});
		const task_id = deps.ids.uuid();
		await deps.db.insert(tasks).values({
			id: task_id,
			kind: "urgent",
			title: "t",
			callId: call_id,
		});
		const alert_id = deps.ids.uuid();
		await deps.db.insert(ownerAlerts).values({
			id: alert_id,
			kind: "emergency",
			callId: call_id,
			taskId: task_id,
		});
		expect(asData(await bench.run("list_owner_alerts"), "alerts")).toHaveLength(
			1,
		);
		expect(bench.gate("acknowledge_alert", { alert_id })).toBe("approve");
		expect(await bench.run("acknowledge_alert", { alert_id })).toMatchObject({
			status: "ok",
			data: { first: true },
		});
		expect(asData(await bench.run("list_owner_alerts"), "alerts")).toHaveLength(
			0,
		);
	});

	test("what the assistant did is read back from the audit trail", async () => {
		await bench.run("show_functions");
		const seen = await bench.run("show_history");
		expect(asData(seen, "entries")[0]).toMatchObject({
			action: "owner_tool_executed",
			tool: "show_functions",
		});
	});
});

describe("ready-made specialists", () => {
	const registry = createOwnerRegistry();
	test("hold only tools a specialist can be given, within the provider's limits", () => {
		expect(READY_MADE.map((s) => s.name)).toEqual(
			expect.arrayContaining([
				"follow-ups",
				"jobs-desk",
				"business-facts",
				"day-desk",
				"money-rules",
				"front-desk",
			]),
		);
		for (const one of READY_MADE) {
			expect(one.tools.length, one.name).toBeLessThanOrEqual(19);
			for (const tool of one.tools) {
				expect(registry.names(), `${one.name}: ${tool}`).toContain(tool);
				expect(ORCHESTRATOR_TOOL_NAMES).not.toContain(tool);
			}
		}
	});

	test("every new business tool is in the hands of a ready-made specialist", () => {
		const held = new Set(READY_MADE.flatMap((s) => s.tools));
		for (const name of registry.names())
			if (
				!ORCHESTRATOR_TOOL_NAMES.includes(name) &&
				!/^(read_file|write_file|list_files|edit_file|run_|browser|computer|open_|draft_message)/.test(
					name,
				)
			)
				if (
					/function|wording|campaign|job|offer|negotiation|alert|consent|history/.test(
						name,
					)
				)
					expect(held.has(name), name).toBe(true);
	});

	test("every office, outbox and resale tool is in one's hands, and what each says it does it has", () => {
		const held = new Set(READY_MADE.flatMap((s) => s.tools));
		for (const tool of [
			...OFFICE_TOOLS,
			...OUTBOX_TOOLS,
			...RESALE_TOOLS,
			...RESALE_PHOTO_TOOLS,
		])
			expect(held.has(tool.name), tool.name).toBe(true);
		const of = (name: string) => READY_MADE.find((s) => s.name === name);
		expect(of("office")?.tools).toEqual(
			expect.arrayContaining(["estimate_draft", "outgoing_release"]),
		);
		expect(of("resale")?.tools).toEqual(
			expect.arrayContaining(["inquiry_record", "outgoing_release"]),
		);
		/* Whoever puts a document in the outbox says that it waits, and who releases it. */
		for (const one of READY_MADE)
			if (one.tools.some((t) => /_send$|^invoice_issue$/.test(t)))
				expect(`${one.purpose} ${one.instructions}`, one.name).toMatch(
					/release/,
				);
		expect(of("jobs-desk")?.purpose).toContain("It writes no estimate");
	});

	test("the owner's yes is needed to give one more tools", async () => {
		const { seedReadyMade } = await import("../../../src/owner/ready_made.js");
		await seedReadyMade(deps);
		await seedReadyMade(deps);
		const { listSpecialists } = await import(
			"../../../src/services/owner/agent_specialists.js"
		);
		expect(await listSpecialists(deps)).toHaveLength(READY_MADE.length);
		const args = { specialist: "jobs-desk", add_tools: ["list_tasks"] };
		expect(bench.gate("extend_specialist", args)).toBe("approve");
		expect(await bench.run("extend_specialist", args)).toMatchObject({
			status: "ok",
		});
		expect(
			await bench.run("extend_specialist", {
				specialist: "jobs-desk",
				add_tools: ["no_such_tool"],
			}),
		).toMatchObject({ status: "refused", code: "tool_not_grantable" });
	});
});
