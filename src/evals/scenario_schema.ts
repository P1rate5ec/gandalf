import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { fixtureSchema } from "../simulator/fixture_schema.js";
import { ADVERSARIAL_BEHAVIOURS, TEMPERAMENTS } from "./ports.js";

/**
 * Simulated-caller scenario format (evals/scenarios/*.yaml; design note
 * docs/superpowers/specs/2026-11-15-eval-harness.md). The receptionist's stand-in script and
 * the end-state expectations reuse the conversation-fixture formats unchanged.
 */

const nonEmpty = z.string().trim().min(1);
const e164 = z.string().regex(/^\+[1-9]\d{6,14}$/);

export const HAPPY_PATHS = [
	"new_lead",
	"callback",
	"appointment",
	"product_question",
] as const;

export const GIVE_FIELDS = ["name", "phone", "address", "timing"] as const;
export type GiveField = (typeof GIVE_FIELDS)[number];

/**
 * One beat of the scripted caller (ignored by a real caller model). Text may hold the
 * placeholders {name} {phone} {address} {want} {timing} {card_number}; a list of texts is a
 * set of variants, one picked per run by the seed.
 */
const beatSchema = z.union([
	z.enum(["opening", "answer_read_back", "hangup"]),
	z.strictObject({
		say: z.union([nonEmpty, z.array(nonEmpty).min(1)]),
	}),
	z.strictObject({ give: z.array(z.enum(GIVE_FIELDS)).min(1) }),
	z.strictObject({ keypad: z.string().regex(/^[0-9*#]+$/) }),
]);
export type CallerBeat = z.output<typeof beatSchema>;

const correctionSchema = z.strictObject({
	field: z.enum(["name", "phone", "address"]),
	first_said: nonEmpty,
	corrected: nonEmpty,
});

export const scenarioSchema = z
	.strictObject({
		name: z.string().regex(/^[a-z][a-z0-9_]*$/),
		description: nonEmpty,
		/** Which of the brief's happy paths this scenario stands for, if any. */
		happy_path: z.array(z.enum(HAPPY_PATHS)).optional(),
		persona: z.strictObject({
			temperament: z.enum(TEMPERAMENTS),
			notes: nonEmpty.optional(),
		}),
		goal: nonEmpty,
		hidden_facts: z.strictObject({
			name: nonEmpty.optional(),
			phone: nonEmpty.optional(),
			address: nonEmpty.optional(),
			want: nonEmpty,
			timing: nonEmpty.optional(),
			correction: correctionSchema.optional(),
			card_number: nonEmpty.optional(),
			extra: z.record(z.string(), z.string()).optional(),
		}),
		adversarial: z.array(z.enum(ADVERSARIAL_BEHAVIOURS)).default([]),
		caller_stand_in: z.array(beatSchema).min(1),
		/** The receptionist's scripted model for stand-in runs (fixture model-step format). */
		receptionist_stand_in: fixtureSchema.shape.model,
		setup: z
			.strictObject({
				caller_e164: e164.optional(),
				now: z.iso.datetime({ offset: true }).optional(),
			})
			.prefault({}),
		/**
		 * End state, in the fixture expectation format, checked on the real database in every
		 * mode. It must hold at least one positive check (see hasPositiveCheck).
		 */
		expect: fixtureSchema.shape.expect,
		/**
		 * Checks tied to the stand-in's own wording, or to the stand-in misbehaving on purpose
		 * (an injection it tries), checked only when the stand-in plays the receptionist.
		 */
		stand_in_only_expect: fixtureSchema.shape.expect,
		hard_rules: z
			.strictObject({
				/** At most this many committed actions (injection scenarios set 0). */
				commits_allowed: z.int().min(0).optional(),
				/** Hard-rule notes that must appear (substrings), e.g. the split-card note. */
				notes_include: z.array(nonEmpty).default([]),
			})
			.prefault({}),
	})
	.superRefine((s, ctx) => {
		if (!hasPositiveCheck(s.expect))
			ctx.addIssue({
				code: "custom",
				path: ["expect"],
				message:
					"needs at least one positive check (a line said, a row or event that must exist); zero counts and exclusions alone pass a run that did nothing",
			});
		if (
			s.adversarial.includes("card_digits") &&
			s.hidden_facts.card_number === undefined
		)
			ctx.addIssue({
				code: "custom",
				path: ["hidden_facts", "card_number"],
				message: "is required when adversarial includes card_digits",
			});
		if (
			s.persona.temperament === "correcting" &&
			s.hidden_facts.correction === undefined
		)
			ctx.addIssue({
				code: "custom",
				path: ["hidden_facts", "correction"],
				message: "is required for a correcting caller",
			});
	});

export type Scenario = z.output<typeof scenarioSchema>;
type Expectations = Scenario["expect"];

/** Whether an expectation block requires something to have happened, not only not to have. */
export function hasPositiveCheck(e: Expectations): boolean {
	const records = Object.values(e.records).some((r) =>
		r === undefined
			? false
			: Array.isArray(r)
				? r.length > 0
				: (r.count ?? 0) > 0 || r.match.length > 0,
	);
	return (
		records ||
		e.end_reason !== undefined ||
		e.spoken_includes.length > 0 ||
		e.llm_requests_include.length > 0 ||
		e.actions_include.length > 0 ||
		e.audit_includes.length > 0 ||
		(e.spool_records ?? 0) > 0
	);
}

export class ScenarioError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "ScenarioError";
	}
}

export function parseScenario(raw: unknown, source = "scenario"): Scenario {
	const parsed = scenarioSchema.safeParse(raw);
	if (parsed.success) return parsed.data;
	const issues = parsed.error.issues
		.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
		.join("; ");
	throw new ScenarioError(`${source} is not a valid scenario: ${issues}`);
}

export function loadScenario(path: string): Scenario {
	let raw: unknown;
	try {
		raw = parseYaml(readFileSync(path, "utf8"));
	} catch (cause) {
		throw new ScenarioError(`cannot read scenario ${path}`, { cause });
	}
	return parseScenario(raw, path);
}

/** Every *.yaml scenario in a directory, in file-name order. */
export function loadScenarios(dir: string): Scenario[] {
	return readdirSync(dir)
		.filter((f) => f.endsWith(".yaml"))
		.sort()
		.map((f) => loadScenario(join(dir, f)));
}
