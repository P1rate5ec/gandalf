/**
 * `pnpm policy:activate | policy:deactivate | policy:show`: the owner's local switch for
 * negotiation. It is off until the owner activates a version that parses and passes the
 * catalog check; a dry run changes nothing; and a whole simulated call negotiates inside the
 * policy the command activated, then not at all once it is deactivated.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { stringify } from "yaml";
import { runNegotiationPolicy } from "../../../src/cli/negotiation_policy.js";
import {
	negotiationPolicies,
	productRequests,
	products,
} from "../../../src/db/schema.js";
import type { ServiceDeps } from "../../../src/services/deps.js";
import { parseFixture } from "../../../src/simulator/fixture_schema.js";
import { runFixture } from "../../../src/simulator/runner.js";
import {
	auditRows,
	createTestDeps,
	START,
	type TestDeps,
} from "../services/support.js";
import { capture } from "./support.js";

const rules = (over: Record<string, unknown> = {}) => ({
	version: 1,
	currency: "CAD",
	default_rule: { target_price_cents: 4600, minimum_price_cents: 4125 },
	required_terms: { validity_days: 7 },
	approval: "owner_required",
	max_counter_rounds: 2,
	...over,
});

let dir: string;
let deps: TestDeps;
beforeEach(async () => {
	dir = mkdtempSync(join(tmpdir(), "policy-"));
	deps = await createTestDeps();
	await deps.db.insert(products).values({
		sku: "DEMO-BOARD",
		name: "Demo Deck Board",
		category: "decking",
		listPriceCents: 5000,
		currency: "CAD",
	});
});
afterEach(async () => {
	rmSync(dir, { recursive: true, force: true });
	await deps.close();
});

function file(content: unknown, name = "policy.yaml"): string {
	const path = join(dir, name);
	writeFileSync(
		path,
		typeof content === "string" ? content : stringify(content),
	);
	return path;
}
async function run(argv: string[], on: ServiceDeps = deps) {
	const captured = capture();
	const code = await runNegotiationPolicy(argv, {
		deps: on,
		...captured.io,
	});
	return { code, out: captured.out.join(""), err: captured.err.join("") };
}
const rows = () => deps.db.select().from(negotiationPolicies);

describe("activate", () => {
	test("a dry run checks the file and changes nothing", async () => {
		const result = await run(["activate", file(rules()), "--by", "Nick"]);
		expect(result.code).toBe(0);
		expect(result.out).toContain("dry run, nothing changed");
		expect(result.out).toContain("version 1");
		expect(await rows()).toEqual([]);
	});

	test("with --confirm the version is active, approved by name, and audited", async () => {
		const result = await run([
			"activate",
			file(rules()),
			"--by",
			"Nick",
			"--confirm",
		]);
		expect(result.code).toBe(0);
		expect(await rows()).toMatchObject([
			{ version: 1, status: "active", approvedBy: "Nick", approvedAt: START },
		]);
		const drafted = await auditRows(deps.db, "negotiation_policy_drafted");
		expect(drafted.map((a) => a.data)).toEqual([{ version: 1 }]);
		expect(
			await auditRows(deps.db, "negotiation_policy_activated"),
		).toHaveLength(1);
	});

	test("a new version retires the old one; an old version is never reused", async () => {
		const go = (content: unknown) =>
			run(["activate", file(content), "--by", "Nick", "--confirm"]);
		await go(rules());
		expect((await go(rules({ version: 2 }))).code).toBe(0);
		expect((await rows()).map((r) => [r.version, r.status]).sort()).toEqual([
			[1, "retired"],
			[2, "active"],
		]);
		const again = await go(rules({ max_counter_rounds: 1 }));
		expect(again.code).toBe(1);
		expect(again.err).toContain("version 1 was already used");
		const same = await go(rules({ version: 2 }));
		expect(same.code).toBe(1);
	});

	test("a policy the catalog check refuses stays off, and the corrected file can be retried", async () => {
		const bad = rules({ default_rule: { minimum_price_cents: 20_000 } });
		const dry = await run(["activate", file(bad), "--by", "Nick"]);
		expect(dry.code).toBe(1);
		expect(dry.err).toContain("floor_above_list_price DEMO-BOARD");
		const refused = await run([
			"activate",
			file(bad),
			"--by",
			"Nick",
			"--confirm",
		]);
		expect(refused.code).toBe(1);
		expect((await rows()).map((r) => r.status)).not.toContain("active");
		const fixed = await run([
			"activate",
			file(rules()),
			"--by",
			"Nick",
			"--confirm",
		]);
		expect(fixed.code).toBe(0);
		expect((await rows()).map((r) => r.status)).toEqual(["active"]);
	});

	test("an unusable file or bad usage is refused and writes nothing", async () => {
		const cases: [string[], number][] = [
			[["activate", file(rules())], 2],
			[["activate", "--by", "Nick"], 2],
			[["activate", file(rules()), "--by", " "], 2],
			[["frobnicate"], 2],
			[[], 2],
			[["activate", join(dir, "missing.yaml"), "--by", "Nick"], 1],
			[["activate", file("a: [1", "bad.yaml"), "--by", "Nick"], 1],
			[["activate", file({ version: 1 }, "x.yaml"), "--by", "Nick"], 1],
			[["activate", file({ ...rules(), extra: 1 }, "y.yaml"), "--by", "N"], 1],
		];
		for (const [argv, code] of cases)
			expect((await run(argv)).code, argv.join(" ")).toBe(code);
		expect(await rows()).toEqual([]);
	});
});

describe("show and deactivate", () => {
	test("off is said plainly; on shows the version and who approved it, not the prices", async () => {
		expect((await run(["show"])).out).toContain("Negotiation is OFF");
		await run(["activate", file(rules()), "--by", "Nick", "--confirm"]);
		const shown = await run(["show"]);
		expect(shown.out).toContain("Negotiation is ON: version 1");
		expect(shown.out).toContain("Nick");
		expect(shown.out).not.toContain("4125");
		expect((await run(["show", "--rules"])).out).toContain("4125");
	});

	test("deactivate retires the active version once, with a name, and audits it", async () => {
		expect((await run(["deactivate", "--by", "Nick"])).out).toContain(
			"already off",
		);
		await run(["activate", file(rules()), "--by", "Nick", "--confirm"]);
		expect((await run(["deactivate"])).code).toBe(2);
		expect((await rows())[0]?.status).toBe("active");
		expect((await run(["deactivate", "--by", "Nick"])).code).toBe(0);
		expect((await rows())[0]?.status).toBe("retired");
		const audits = await auditRows(deps.db, "negotiation_policy_deactivated");
		expect(audits.map((a) => a.data)).toEqual([{ version: 1 }]);
		expect((await run(["show"])).out).toContain("Negotiation is OFF");
	});
});

describe("the whole call, in the simulator", () => {
	const call = (expect_: Record<string, unknown>) =>
		parseFixture({
			name: "policy_cli_call",
			description: "A caller makes two offers.",
			covers: ["R-10"],
			setup: {
				business: { locale: { default_country: "CA", currency: "CAD" } },
				products: [
					{
						sku: "DEMO-BOARD",
						name: "Demo Deck Board",
						category: "decking",
						list_price_cents: 5000,
						currency: "CAD",
					},
				],
			},
			script: [
				{ caller: "I'd take ten deck boards at thirty dollars each." },
				{ caller: "How about forty-eight each then?" },
				{ hangup: true },
			],
			model: ["30", "48"].flatMap((price) => [
				{
					tools: [
						{
							name: "evaluate_offer",
							args: {
								sku: "DEMO-BOARD",
								quantity: 10,
								offered_unit_price: price,
							},
						},
					],
				},
				{ say: "" },
			]),
			expect: expect_,
		});

	// D-145 (2026-11-30, test-day F-7): the command activates an owner_required policy, so the
	// below-target offer gets no counter price (was "The best I can offer is $48.00 each"); it is
	// an owner decision with one offer_review task. The at-target offer is still only a proposal.
	test("activated by the command: an owner decision with no counter, then a proposed agreement waiting for the owner; the floor never appears", async () => {
		let seen: unknown[] = [];
		const result = await runFixture(
			call({
				spoken_includes: [
					"I can't change the price myself; the owner decides on any price change.",
					"I've passed your offer of $30.00 each for 10 to the owner",
					"the owner needs to confirm it before it's final",
				],
				spoken_excludes: ["41.25", "best I can offer"],
				llm_requests_exclude: ["4125", "41.25"],
				records: {
					negotiation_events: {
						count: 2,
						match: [
							{ decision: "escalate", policy_version: 1 },
							{ decision: "accept", policy_version: 1 },
						],
						none: [{ decision: "counter" }],
					},
					tasks: { count: 1, match: [{ kind: "offer_review" }] },
				},
			}),
			{
				prepare: async ({ deps: on }) => {
					const done = await run(
						["activate", file(rules()), "--by", "Nick", "--confirm"],
						on,
					);
					expect(done.code, done.err).toBe(0);
				},
				inspect: async ({ db }) => {
					seen = (await db.select().from(productRequests)).map((r) => [
						r.kind,
						r.status,
						r.policyVersion,
					]);
				},
			},
		);
		expect(result.failures).toEqual([]);
		expect(seen).toEqual([["proposed_agreement", "pending_owner_approval", 1]]);
	});

	test("never activated, or deactivated again: every offer goes to the owner", async () => {
		for (const commands of [
			[],
			[
				["activate", "FILE", "--by", "Nick", "--confirm"],
				["deactivate", "--by", "Nick"],
			],
		]) {
			const result = await runFixture(
				call({
					spoken_includes: [
						"I'm not able to agree a different price myself, but I can pass your offer to the owner to review.",
					],
					records: {
						negotiation_events: {
							count: 2,
							match: [{ decision: "disabled" }],
							none: [{ decision: "counter" }, { decision: "accept" }],
						},
						product_requests: { count: 0 },
					},
				}),
				{
					prepare: async ({ deps: on }) => {
						for (const argv of commands)
							expect(
								(
									await run(
										argv.map((a) => (a === "FILE" ? file(rules()) : a)),
										on,
									)
								).code,
							).toBe(0);
					},
				},
			);
			expect(result.failures).toEqual([]);
		}
	});
});
