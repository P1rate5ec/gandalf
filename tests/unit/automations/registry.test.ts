import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { businessConfigSchema } from "../../../src/config/business.js";
import * as schema from "../../../src/db/schema.js";
import {
	AUTOMATION_FUNCTIONS,
	type AutomationFunction,
	automationFunctionSchema,
	BUILDS,
	EXTRA_ITEMS,
	type ExtraItem,
	extraItemSchema,
	type Need,
	PHASES,
} from "../../../src/domain/automations/index.js";

/*
 * Council 2026-11-15 (D-050), step 3: "all 30 automation functions are present and
 * refined" as a checked fact. The registry is data; this file is what checks it.
 */

const root = (path: string): string =>
	fileURLToPath(new URL(`../../../${path}`, import.meta.url));

const PLAN = "docs/superpowers/plans/2026-11-14-automation-functions-plan.md";
const OPEN_QUESTIONS = "docs/decisions/open_questions.md";
const plan = readFileSync(root(PLAN), "utf8");

const fn = (n: number): AutomationFunction => {
	const found = AUTOMATION_FUNCTIONS.find((f) => f.number === n);
	if (found === undefined) throw new Error(`no function ${n}`);
	return found;
};
const everyEntry = (): Array<AutomationFunction | ExtraItem> => [
	...AUTOMATION_FUNCTIONS,
	...EXTRA_ITEMS,
];
const labelOf = (e: AutomationFunction | ExtraItem): string =>
	"number" in e ? `function ${e.number}` : e.id;

/** The text of one numbered section of the plan ("## 2. ..." up to the next "## "). */
function planSection(number: number): string {
	const start = plan.indexOf(`\n## ${number}. `);
	if (start === -1) throw new Error(`plan has no section ${number}`);
	const end = plan.indexOf("\n## ", start + 1);
	return plan.slice(start, end === -1 ? undefined : end);
}

/** Number to "As listed" name, from the tables of plan section 2. */
function planNames(): Map<number, string> {
	const names = new Map<number, string>();
	for (const line of planSection(2).split("\n")) {
		const row = /^\| (\d+) \| ([^|]+?) \|/.exec(line);
		if (row !== null) names.set(Number(row[1]), (row[2] ?? "").trim());
	}
	return names;
}

/** The merge groups of plan section 5 ("3, 9, 20 and 28 are one; ..."). */
function planMergeGroups(): number[][] {
	const groups: number[][] = [];
	for (const match of planSection(5)
		.replace(/\s+/g, " ")
		.matchAll(/((?:\d+, )*\d+ and \d+) are one/g)) {
		groups.push(
			[...(match[1] ?? "").matchAll(/\d+/g)]
				.map((m) => Number(m[0]))
				.sort((a, b) => a - b),
		);
	}
	return groups;
}

/** Every table.column of src/db/schema.ts (SQL names), with enum labels where the column has them. */
function schemaColumns(): Map<string, readonly string[] | undefined> {
	const columns = new Map<string, readonly string[] | undefined>();
	for (const value of Object.values(schema)) {
		if (!is(value, PgTable)) continue;
		const config = getTableConfig(value);
		for (const column of config.columns) {
			const labels = (column as { enumValues?: readonly string[] }).enumValues;
			columns.set(`${config.name}.${column.name}`, labels);
		}
	}
	return columns;
}

interface ZodLike {
	def?: { innerType?: ZodLike; type?: string };
	shape?: Record<string, ZodLike>;
}

/** True when `path` (dot-separated) names a key of the business configuration schema. */
function configPathExists(path: string): boolean {
	let node: ZodLike | undefined = businessConfigSchema as unknown as ZodLike;
	for (const key of path.split(".")) {
		while (node?.def?.innerType !== undefined) node = node.def.innerType;
		node = node?.shape?.[key];
		if (node === undefined) return false;
	}
	return true;
}

const WORD_NUMBERS: Record<string, number> = {
	fifteen: 15,
	sixteen: 16,
	seventeen: 17,
	eighteen: 18,
	nineteen: 19,
	twenty: 20,
	"twenty-one": 21,
	"twenty-two": 22,
};

const distinctBuildsOfThe30 = (): string[] =>
	[...new Set(AUTOMATION_FUNCTIONS.map((f) => f.build))].sort();

/** Trigger id to the sorted numbers of the functions that list it. */
function triggerOwners(): Map<string, number[]> {
	const owners = new Map<string, number[]>();
	for (const f of AUTOMATION_FUNCTIONS)
		for (const t of f.triggers)
			owners.set(t.id, [...(owners.get(t.id) ?? []), f.number]);
	for (const list of owners.values()) list.sort((a, b) => a - b);
	return owners;
}

describe("automation registry: the 30 are present", () => {
	it("has exactly 30 entries, numbered 1 to 30, each once", () => {
		expect(AUTOMATION_FUNCTIONS).toHaveLength(30);
		const numbers = AUTOMATION_FUNCTIONS.map((f) => f.number).sort(
			(a, b) => a - b,
		);
		expect(numbers).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
	});

	it("validates every entry under the schema", () => {
		for (const entry of AUTOMATION_FUNCTIONS) {
			const parsed = automationFunctionSchema.safeParse(entry);
			expect(
				parsed.success,
				`function ${entry.number}: ${parsed.error?.message}`,
			).toBe(true);
		}
	});

	it("pins every number to the owner's name exactly as the plan lists it", () => {
		const fromPlan = planNames();
		expect(fromPlan.size).toBe(30);
		const fromRegistry = new Map(
			AUTOMATION_FUNCTIONS.map((f) => [f.number, f.owner_name]),
		);
		expect(new Map([...fromRegistry].sort(([a], [b]) => a - b))).toEqual(
			new Map([...fromPlan].sort(([a], [b]) => a - b)),
		);
	});

	it("ships every switch off by default", () => {
		for (const entry of everyEntry()) {
			expect(entry.switch.default, entry.switch.key).toBe(false);
		}
		const keys = everyEntry().map((f) => f.switch.key);
		expect(new Set(keys).size).toBe(keys.length);
	});

	it("gives every entry a trigger, a stop condition, a proof and exactly one owner of done", () => {
		for (const entry of AUTOMATION_FUNCTIONS) {
			const label = `function ${entry.number}`;
			expect(entry.triggers.length, label).toBeGreaterThan(0);
			for (const t of entry.triggers) {
				expect(t.entity.trim(), label).not.toBe("");
				expect(t.condition.trim().length, label).toBeGreaterThan(20);
				expect(t.stop_conditions.length, `${label} ${t.id}`).toBeGreaterThan(0);
			}
			expect(entry.proofs.length, label).toBeGreaterThan(0);
			for (const proof of entry.proofs)
				expect(proof.scenario.trim(), label).not.toBe("");
			expect(PHASES, label).toContain(entry.owner_of_done);
			expect(entry.also_touches, label).not.toContain(entry.owner_of_done);
			expect(new Set(entry.also_touches).size, label).toBe(
				entry.also_touches.length,
			);
		}
	});
});

describe("automation registry: tiers (ruling for Bobby to check)", () => {
	it("applies one rule to every outbound trigger: tier 1 on an approved template, tier 4 when it offers or states money beyond an approved quote", () => {
		for (const entry of everyEntry()) {
			for (const t of entry.triggers) {
				const label = `${labelOf(entry)} ${t.id}`;
				if (t.owner_approval === "inbound_tool_tiers_apply") continue;
				const money =
					t.offer !== "none" || t.states_money === "beyond_approved_quote";
				expect(t.tier, label).toBe(money ? 4 : 1);
			}
		}
	});

	it("needs the owner's approval of each send for every tier-4 trigger", () => {
		for (const entry of everyEntry())
			for (const t of entry.triggers)
				if (t.tier === 4)
					expect(t.owner_approval, `${labelOf(entry)} ${t.id}`).toBe(
						"each_send",
					);
	});

	it("states each entry's tier as the highest of its triggers", () => {
		for (const entry of everyEntry())
			expect(entry.tier, labelOf(entry)).toBe(
				Math.max(...entry.triggers.map((t) => t.tier)),
			);
	});

	it("turns any reply asking to move or cancel into an owner task", () => {
		for (const entry of everyEntry())
			if (entry.reply_tier !== null && entry.reply_tier >= 3)
				expect(entry.channels, labelOf(entry)).toContain("owner_task");
	});

	it("gives 2, 13 and 24 the same send tier, and 2 and 13 a tier-3 reply", () => {
		for (const n of [2, 13, 24]) expect(fn(n).tier, `function ${n}`).toBe(1);
		for (const n of [2, 13]) expect(fn(n).reply_tier, `function ${n}`).toBe(3);
	});

	it("never lets a cancellation be more than an owner task (14 is tier 3)", () => {
		expect(fn(14).tier).toBe(3);
		expect(fn(14).channels).toContain("owner_task");
	});

	it("puts every campaign (4c) behind the owner's approval of each run", () => {
		for (const entry of AUTOMATION_FUNCTIONS.filter((f) => f.phase === "4c"))
			for (const t of entry.triggers)
				expect(["each_run", "each_send"], `function ${entry.number}`).toContain(
					t.owner_approval,
				);
	});

	it("uses the marketing consent basis for anything that can carry an offer, and for all of 4b and 4c", () => {
		for (const entry of everyEntry()) {
			const offers = entry.triggers.some((t) => t.offer !== "none");
			if (offers || entry.phase === "4b" || entry.phase === "4c")
				expect(entry.consent.basis, labelOf(entry)).toBe("marketing");
		}
	});
});

describe("automation registry: triggers and switches", () => {
	/** The ruling: only these functions have identical triggers and share a key per build. */
	const IDENTICAL_TRIGGER_GROUPS = [
		[1, 26],
		[2, 24],
		[3, 9, 20, 28],
		[7, 29],
	];

	it("gives every trigger a unique id unless its functions have an identical trigger", () => {
		const shared = [...triggerOwners().values()].filter((o) => o.length > 1);
		const key = (g: number[]) => g.join(",");
		expect(shared.map(key).sort()).toEqual(
			IDENTICAL_TRIGGER_GROUPS.map(key).sort(),
		);
	});

	it("keeps a shared trigger identical in every function that lists it, within one build", () => {
		const byId = new Map<string, Array<{ build: string; trigger: unknown }>>();
		for (const f of AUTOMATION_FUNCTIONS)
			for (const t of f.triggers)
				byId.set(t.id, [
					...(byId.get(t.id) ?? []),
					{ build: f.build, trigger: t },
				]);
		for (const [id, copies] of byId) {
			for (const copy of copies) {
				expect(copy.build, id).toBe(copies[0]?.build);
				expect(copy.trigger, id).toEqual(copies[0]?.trigger);
			}
		}
	});

	it("lets no trigger run without a switch except the emergency screen", () => {
		const unswitched = everyEntry().flatMap((e) =>
			e.triggers
				.filter((t) => t.runs_without_switch !== undefined)
				.map((t) => `${labelOf(e)}:${t.id}`),
		);
		expect(unswitched).toEqual(["function 10:emergency_screen"]);
	});

	it("gives 12 only its own two hold triggers, and records the plan's 'that is 8 and 27' as covered_by without running them", () => {
		const owners = triggerOwners();
		const ids = fn(12)
			.triggers.map((t) => t.id)
			.sort();
		expect(ids).toEqual(["hold_about_to_lapse", "hold_not_gone_ahead"]);
		for (const id of ids) expect(owners.get(id), id).toEqual([12]);
		expect(fn(12).covered_by).toEqual([8, 27]);
		for (const n of [8, 27])
			for (const t of fn(n).triggers)
				expect(owners.get(t.id), `function ${n} ${t.id}`).toEqual([n]);
	});

	it("points covered_by only at other existing functions, and only 12 uses it", () => {
		const users = AUTOMATION_FUNCTIONS.filter(
			(f) => f.covered_by !== undefined,
		).map((f) => f.number);
		expect(users).toEqual([12]);
		for (const n of fn(12).covered_by ?? []) {
			expect(n).not.toBe(12);
			expect(AUTOMATION_FUNCTIONS.some((f) => f.number === n)).toBe(true);
		}
	});

	it("gives a shared trigger one set of stops and caps", () => {
		const seen = new Map<string, string>();
		for (const f of AUTOMATION_FUNCTIONS)
			for (const t of f.triggers) {
				const set = JSON.stringify([t.stop_conditions, t.caps]);
				const before = seen.get(t.id);
				if (before !== undefined) expect(set, t.id).toBe(before);
				seen.set(t.id, set);
			}
	});

	it("stops every trigger that messages a customer about a lead, quote, hold, job, invoice or campaign when a complaint is open", () => {
		const ABOUT = new Set([
			"lead",
			"product request",
			"job",
			"job event",
			"contact",
			"campaign run",
			"invoice",
		]);
		let checked = 0;
		for (const entry of everyEntry()) {
			if (entry.consent.basis === "owner_internal") continue;
			for (const t of entry.triggers) {
				if (t.owner_approval === "inbound_tool_tiers_apply") continue;
				if (!ABOUT.has(t.entity)) continue;
				checked++;
				expect(t.stop_conditions, `${labelOf(entry)} ${t.id}`).toContain(
					"complaint_open",
				);
			}
		}
		expect(checked).toBeGreaterThan(20);
		expect(fn(8).triggers[0]?.stop_conditions).toContain("complaint_open");
		expect(fn(24).triggers[0]?.stop_conditions).toContain("complaint_open");
	});

	it("marks the shared no-show rebook of 2 and 24 for Bobby on both", () => {
		for (const n of [2, 24])
			expect(
				fn(n).refinements.some((r) => /24 off/.test(r.change)),
				`function ${n}`,
			).toBe(true);
	});

	it("lets no switch set a business fact (9's platform comes from configuration)", () => {
		expect(fn(9).switch.note ?? "").not.toMatch(/platform/);
	});

	it("restores 22's warranty check and second phase beside the check-in and yearly reminder", () => {
		expect(
			fn(22)
				.triggers.map((t) => t.id)
				.sort(),
		).toEqual(
			[
				"check_in_after_completion",
				"second_phase_mentioned",
				"warranty_check",
				"yearly_maintenance",
			].sort(),
		);
	});

	it("keeps both halves of 23: the anniversary with no offer, and a repeat-customer offer only from a policy", () => {
		const [plain, offer] = [
			fn(23).triggers.find((t) => t.id === "job_anniversary"),
			fn(23).triggers.find((t) => t.id === "repeat_customer_offer"),
		];
		expect(plain?.offer).toBe("none");
		expect(plain?.tier).toBe(1);
		expect(offer?.offer).toBe("only_from_owner_policy");
		expect(offer?.tier).toBe(4);
	});

	it("gives the emergency alert (10) to the first live slice, not the owner-agent phase", () => {
		expect(fn(10).owner_of_done).toBe("K2");
	});

	it("caps 1 and 26 at one text per number per day and stops them on a reply or STOP", () => {
		for (const n of [1, 26])
			for (const t of fn(n).triggers) {
				expect(t.caps.per_contact_per_day, `function ${n}`).toBe(1);
				expect(t.stop_conditions, `function ${n}`).toEqual(
					expect.arrayContaining(["reply", "stop_keyword"]),
				);
			}
	});

	it("makes 4's number of sends an owner setting with default 1", () => {
		expect(fn(4).triggers[0]?.caps.max_sends_per_trigger).toBe(1);
		/* REG-C2: the owner sets it in follow_up_settings (lead_follow_up_max_sends; unset is 1). */
		expect(
			fn(4).needs.some(
				(n) =>
					n.state === "exists" &&
					n.source === "db" &&
					n.at === "follow_up_settings.key" &&
					n.value === "lead_follow_up_max_sends",
			),
		).toBe(true);
	});

	it("keeps 11 off any contact with another follow-up active", () => {
		const exclusions = fn(11)
			.triggers.flatMap((t) => t.exclusions)
			.join(" ");
		expect(exclusions).toMatch(/another follow-up/);
	});

	it("restores the owner alert of 14", () => {
		expect(fn(14).description).toMatch(/alert/);
		expect(
			fn(14).needs.some((n) => n.state === "exists" && n.at === "tasks.kind"),
		).toBe(true);
	});

	it("keeps 19's 'residential or commercial' and 'how big' as missing fields", () => {
		expect(fn(19).description).toMatch(/residential or commercial/);
		expect(fn(19).description).toMatch(/how big/);
		const missingIn = fn(19)
			.needs.filter((n) => n.state === "missing")
			.map((n) => (n.state === "missing" ? n.would_live_in : ""));
		expect(missingIn).toEqual(
			expect.arrayContaining(["leads.customer_type", "leads.job_size"]),
		);
		expect(fn(19).status).toBe("partly_built");
	});

	it("calls nothing built that still has a missing database field", () => {
		for (const entry of everyEntry())
			if (entry.status === "built")
				expect(
					entry.needs.filter((n) => n.state === "missing" && n.source === "db"),
					labelOf(entry),
				).toEqual([]);
	});
});

describe("automation registry: channels and quiet hours", () => {
	it("gives 16 one proof per channel, chat included, and names its owner of done", () => {
		const proofs = fn(16).proofs;
		const channels = proofs.map((p) => p.channel);
		expect(channels.every((c) => c !== undefined)).toBe(true);
		expect(new Set(channels).size).toBe(channels.length);
		expect([...channels].sort()).toEqual(
			["call", "chat", "email", "text", "web_form"].sort(),
		);
		expect(proofs.find((p) => p.channel === "chat")?.phase).toBe("6");
	});

	it("gives the direct-reply exception to quiet hours to 16 alone", () => {
		const excepted = everyEntry().flatMap((e) =>
			e.triggers
				.filter(
					(t) => t.caps.quiet_hours === "recipient_local_except_direct_reply",
				)
				.map((t) => `${labelOf(e)}:${t.id}`),
		);
		expect(excepted).toEqual(["function 16:first_reply_written"]);
	});

	it("never marks an outbound trigger to a customer as outside quiet hours", () => {
		for (const entry of everyEntry())
			for (const t of entry.triggers) {
				if (t.caps.quiet_hours !== "not_applicable") continue;
				if (t.owner_approval === "inbound_tool_tiers_apply") continue;
				expect(entry.consent.basis, `${labelOf(entry)} ${t.id}`).toBe(
					"owner_internal",
				);
			}
	});
});

describe("automation registry: refinements are marked", () => {
	it("marks each refinement of the owner's wording for Bobby to check", () => {
		for (const n of [1, 2, 4, 8, 10, 11, 12, 13, 14, 15, 16, 22, 23, 24, 26])
			expect(fn(n).refinements.length, `function ${n}`).toBeGreaterThan(0);
		for (const entry of AUTOMATION_FUNCTIONS)
			for (const r of entry.refinements)
				expect(r.for_bobby_to_check, `function ${entry.number}`).toBe(true);
	});
});

describe("automation registry: builds", () => {
	it("declares every build it uses and uses every build it declares", () => {
		const used = distinctBuildsOfThe30();
		const declaredForThe30 = Object.keys(BUILDS)
			.filter((id) => !EXTRA_ITEMS.some((x) => x.build === id))
			.sort();
		expect(used).toEqual(declaredForThe30);
	});

	it("groups functions into builds exactly as the plan's merge list does", () => {
		const expected = planMergeGroups();
		expect(expected).toHaveLength(7);
		const byBuild = new Map<string, number[]>();
		for (const f of AUTOMATION_FUNCTIONS)
			byBuild.set(f.build, [...(byBuild.get(f.build) ?? []), f.number]);
		const merged = [...byBuild.values()]
			.filter((g) => g.length > 1)
			.map((g) => [...g].sort((a, b) => a - b));
		const key = (g: number[]) => g.join(",");
		expect(merged.map(key).sort()).toEqual(expected.map(key).sort());
	});

	it("computes the number of distinct builds serving the 30, and the plan states that number", () => {
		const count = distinctBuildsOfThe30().length;
		const stated = /\b([A-Za-z-]+) distinct builds serve them\b/.exec(plan);
		expect(stated, "the plan's count sentence").not.toBeNull();
		const word = (stated?.[1] ?? "").toLowerCase();
		expect(WORD_NUMBERS[word], `"${stated?.[1]}" in the plan`).toBe(count);
	});
});

describe("automation registry: data it reads", () => {
	const columns = schemaColumns();
	const allNeeds = (): Array<{ owner: string; need: Need }> =>
		everyEntry().flatMap((e) =>
			e.needs.map((need) => ({ owner: labelOf(e), need })),
		);

	it("reads the schema and configuration it checks against (sanity of the checks below)", () => {
		expect(columns.size).toBeGreaterThan(100);
		expect(columns.get("consent_records.kind")).toEqual([
			"ai_disclosure",
			"recording",
			"sms",
			"email",
		]);
		/* Migration 0008: the job record exists since the follow-up engine runs. */
		expect(columns.has("jobs.status")).toBe(true);
		expect(configPathExists("locale.timezone")).toBe(true);
		expect(configPathExists("hours.weekly")).toBe(true);
		expect(configPathExists("locale.no_such_key")).toBe(false);
		expect(configPathExists("automations")).toBe(false);
	});

	it("names every missing field and where it would live", () => {
		for (const { owner, need } of allNeeds()) {
			if (need.state !== "missing") continue;
			expect(need.entity.trim(), owner).not.toBe("");
			expect(need.field.trim(), owner).not.toBe("");
			expect(need.would_live_in.trim(), owner).not.toBe("");
		}
		for (const entry of AUTOMATION_FUNCTIONS)
			expect(entry.needs.length, `function ${entry.number}`).toBeGreaterThan(0);
	});

	it("points every existing database field at a real table.column (and enum label)", () => {
		for (const { owner, need } of allNeeds()) {
			if (need.state !== "exists" || need.source !== "db") continue;
			expect(columns.has(need.at), `${owner}: ${need.at}`).toBe(true);
			if (need.value !== undefined) {
				const labels = columns.get(need.at);
				if (labels !== undefined)
					expect(labels, `${owner}: ${need.at}`).toContain(need.value);
			}
		}
	});

	it("points every existing configuration field at a real key of the business configuration", () => {
		for (const { owner, need } of allNeeds()) {
			if (need.state !== "exists" || need.source !== "config") continue;
			expect(configPathExists(need.at), `${owner}: config ${need.at}`).toBe(
				true,
			);
		}
	});

	it("never claims a missing field that the schema or configuration already has", () => {
		for (const { owner, need } of allNeeds()) {
			if (need.state !== "missing") continue;
			if (need.source === "config") {
				expect(
					configPathExists(need.would_live_in),
					`${owner}: config ${need.would_live_in}`,
				).toBe(false);
				continue;
			}
			if (need.source !== "db") continue;
			if (need.value !== undefined) {
				const labels = columns.get(need.would_live_in);
				if (labels !== undefined)
					expect(labels, `${owner}: ${need.would_live_in}`).not.toContain(
						need.value,
					);
			} else {
				expect(
					columns.has(need.would_live_in),
					`${owner}: ${need.would_live_in}`,
				).toBe(false);
			}
		}
	});
});

describe("automation registry: claims about code and proofs", () => {
	it("points every built or partly built entry at code that exists", () => {
		for (const entry of everyEntry()) {
			const label = labelOf(entry);
			if (entry.status !== "not_built")
				expect(entry.code.length, label).toBeGreaterThan(0);
			for (const path of entry.code)
				expect(existsSync(root(path)), `${label}: ${path}`).toBe(true);
		}
	});

	it("marks a proof as existing exactly when its fixture is on disk", () => {
		for (const entry of everyEntry()) {
			for (const proof of entry.proofs) {
				const onDisk = existsSync(
					root(`tests/e2e/fixtures/${proof.scenario}.yaml`),
				);
				expect(onDisk, `${labelOf(entry)}: ${proof.scenario}`).toBe(
					proof.exists,
				);
			}
		}
		const ids = everyEntry().flatMap((e) =>
			e.proofs.filter((p) => !p.exists).map((p) => p.scenario),
		);
		expect(new Set(ids).size).toBe(ids.length);
	});

	it("says the logic of every function is provable without the owner and live delivery is not", () => {
		for (const entry of everyEntry()) {
			expect(entry.provable_without_owner.logic).toBe(true);
			expect(entry.provable_without_owner.live).toBe(false);
		}
	});

	it("references only open questions that exist in the register", () => {
		const register = readFileSync(root(OPEN_QUESTIONS), "utf8");
		for (const entry of everyEntry()) {
			for (const q of entry.open_for_owner) {
				if (q.ref === undefined) continue;
				expect(register, q.ref).toMatch(new RegExp(`\\| ${q.ref} \\|`));
			}
		}
	});
});

describe("automation registry: outside the 30", () => {
	it("lists invoice reminders as an extra item, not among the 30", () => {
		expect(EXTRA_ITEMS.map((x) => x.id)).toContain("invoice_reminders");
		for (const extra of EXTRA_ITEMS) {
			expect(extraItemSchema.safeParse(extra).success, extra.id).toBe(true);
			expect(extra.outside_the_30).toBe(true);
			expect(AUTOMATION_FUNCTIONS.some((f) => f.build === extra.build)).toBe(
				false,
			);
		}
		const invoice = EXTRA_ITEMS.find((x) => x.id === "invoice_reminders");
		expect(invoice?.phase).toBe("4a");
	});
});
