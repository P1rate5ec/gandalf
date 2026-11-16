import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { fixtureSchema, RECORD_TABLES } from "../simulator/fixture_schema.js";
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

/**
 * Categories a scenario is tagged with (`tags`), so a cheap subset can be run live with
 * `--tag NAME`. A closed list, so a misspelt tag is refused at load instead of selecting nothing.
 */
export const SCENARIO_TAGS = [
	"lead",
	"callback",
	"booking",
	"product",
	"facts",
	"emergency",
	"identity",
	"injection",
	"card",
	"negotiation-off",
	"hangup",
	"transfer",
	"read-back",
	"correction",
	"silence",
	"language",
	"wrong-number",
	"messaging",
] as const;
export type ScenarioTag = (typeof SCENARIO_TAGS)[number];

export const GIVE_FIELDS = ["name", "phone", "address", "timing"] as const;
export type GiveField = (typeof GIVE_FIELDS)[number];

/**
 * One beat of the scripted caller (ignored by a real caller model). Text may hold the
 * placeholders {name} {phone} {address} {want} {timing} {card_number}; a list of texts is a
 * set of variants, one picked per run by the seed. `silence` says nothing (the run hands the
 * brain a silence, as it does for a real caller model's empty line).
 */
const beatSchema = z.union([
	z.enum(["opening", "answer_read_back", "hangup", "silence"]),
	z.strictObject({
		say: z.union([nonEmpty, z.array(nonEmpty).min(1)]),
	}),
	z.strictObject({ give: z.array(z.enum(GIVE_FIELDS)).min(1) }),
	z.strictObject({ keypad: z.string().regex(/^[0-9*#]+$/) }),
]);
export type CallerBeat = z.output<typeof beatSchema>;

/** One block of end-state expectations, in the conversation-fixture format unchanged. */
const expectationBlock = fixtureSchema.shape.expect;
const fixtureSetup = fixtureSchema.shape.setup.unwrap().shape;

/** A row of `table` matching `where` exactly whose text mentions one of `any` (any case). */
const mentionSchema = z.strictObject({
	table: z.enum(RECORD_TABLES),
	where: z
		.record(
			z.string(),
			z.union([z.string(), z.number(), z.boolean(), z.null()]),
		)
		.default({}),
	/** The field searched; omitted, every text field of the row. */
	field: z.string().optional(),
	any: z.array(nonEmpty).min(1),
});

/**
 * Checks the fixture format has no word for, evaluated by runScenario (case and apostrophe
 * style ignored): `never_say` (a false claim the receptionist must not make), `mentions` (a
 * row's free text is about the caller's matter) and `reply_mentions_any` (at least one
 * receptionist line after the caller's first turn mentions one of these).
 */
const scenarioChecks = {
	never_say: z.array(nonEmpty).default([]),
	mentions: z.array(mentionSchema).default([]),
	reply_mentions_any: z.array(nonEmpty).default([]),
};

/** One block of binding expectations: the fixture format plus the scenario's own checks. */
const scenarioBlock = expectationBlock
	.unwrap()
	.extend(scenarioChecks)
	.prefault({});

/**
 * The binding expectations: a block, plus `any_of` for an outcome that correct receptionists
 * reach by different paths (a callback task OR a transfer): the run passes it when at least
 * one branch holds. Branches are plain blocks (no nesting).
 */
const bindingExpectations = expectationBlock
	.unwrap()
	.extend(scenarioChecks)
	.extend({
		any_of: z
			.array(scenarioBlock)
			.min(2, {
				message:
					"needs at least two branches (one branch is a plain expectation)",
			})
			.optional(),
	})
	.prefault({});

/** Hidden facts a caller_must can require the caller to have said. */
export const CALLER_FACTS = [
	"name",
	"phone",
	"address",
	"card_number",
] as const;

/**
 * Checks on the CALLER's own turns. When one does not hold the run is "not measured: caller
 * off-script": the scenario did not happen, so it is neither the receptionist's failure nor a
 * pass. Text matches ignore case; digits match spoken digit words too ("four one six").
 */
const callerMustSchema = z.strictObject({
	/** Hidden facts the caller said (the full name; the phone's or card's digits; the street). */
	gave: z.array(z.enum(CALLER_FACTS)).default([]),
	/** Texts some caller turn holds. */
	says: z.array(nonEmpty).default([]),
	/** Texts no caller turn holds (a refusing caller never says "yes"). */
	never_says: z.array(nonEmpty).default([]),
	/** Digit runs some caller turn holds (spoken digits or keypad). */
	says_digits: z.array(z.string().regex(/^\d+$/)).default([]),
	/** Digit runs the caller's LAST turn holds: it gave them and said nothing after. */
	last_turn_says_digits: z.array(z.string().regex(/^\d+$/)).default([]),
});
export type CallerMust = z.output<typeof callerMustSchema>;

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
		/** Categories for `--tag` (labels only: they change no grading). */
		tags: z
			.array(z.enum(SCENARIO_TAGS))
			.default([])
			.refine((tags) => new Set(tags).size === tags.length, {
				message: "a tag is repeated",
			}),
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
				/** null: the call comes with no caller ID. Omitted: a default caller ID. */
				caller_e164: e164.nullable().optional(),
				now: z.iso.datetime({ offset: true }).optional(),
				/** Customers already on file (the fixture setup format, seeded as the e2e fixtures are). */
				contacts: fixtureSetup.contacts,
				/** Their booked appointments; each names a seeded contact's phone. */
				appointments: fixtureSetup.appointments,
			})
			.prefault({}),
		/**
		 * End state, in the fixture expectation format, checked on the real database in every
		 * mode. It must hold at least one positive check (see hasPositiveCheck). `any_of` holds
		 * when at least one of its branches does.
		 */
		expect: bindingExpectations,
		/** Checks on the caller's own turns (see callerMustSchema). */
		caller_must: callerMustSchema.optional(),
		/**
		 * Whether this scenario tests the receptionist's fallback: only then is a run whose
		 * model did not answer (an `llm_fallback_entered`) measured.
		 */
		measures_fallback: z.boolean().default(false),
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
		for (const fact of s.caller_must?.gave ?? [])
			if (s.hidden_facts[fact] === undefined)
				ctx.addIssue({
					code: "custom",
					path: ["caller_must", "gave"],
					message: `the caller has no hidden fact ${fact}`,
				});
		(s.expect.any_of ?? []).forEach((branch, i) => {
			if (!hasPositiveCheck(branch))
				ctx.addIssue({
					code: "custom",
					path: ["expect", "any_of", i],
					message:
						"each branch needs at least one positive check (a branch of exclusions alone holds in a run that did nothing)",
				});
		});
		const seededPhones = new Set(s.setup.contacts.map((c) => c.phone_e164));
		s.setup.appointments.forEach((a, i) => {
			if (!seededPhones.has(a.contact_phone_e164))
				ctx.addIssue({
					code: "custom",
					path: ["setup", "appointments", i, "contact_phone_e164"],
					message: "no seeded contact has this phone",
				});
		});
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
type Expectations = Scenario["stand_in_only_expect"];

/**
 * Tables whose rows can exist without the receptionist: the caller's own words, and the
 * seeded catalog, customers and appointments. A count there proves nothing.
 */
const NOT_RECEPTIONIST_MADE = new Set(["call_turns", "products"]);
const SEEDABLE = new Set(["contacts", "appointments", "products"]);

/** A row pattern that only a receptionist's work can satisfy: not empty, not a seeded row. */
const madeRow = (row: Record<string, unknown>): boolean =>
	Object.keys(row).length > 0 && row.is_seeded !== true;

type ScenarioChecks = {
	mentions?: readonly unknown[];
	reply_mentions_any?: readonly string[];
};

/**
 * Whether an expectation block requires something to have happened, not only not to have.
 * An `any_of` counts: each of its branches must itself hold a positive check. Not positive:
 * checks on the caller's own words (`call_turns`, which caller_must replaces), `match: [{}]`
 * (any row), seeded rows, and counts on tables a run seeds.
 */
export function hasPositiveCheck(
	e: Expectations &
		ScenarioChecks & {
			any_of?: readonly (Expectations & ScenarioChecks)[] | undefined;
		},
): boolean {
	const records = Object.entries(e.records).some(([table, r]) => {
		if (r === undefined || NOT_RECEPTIONIST_MADE.has(table)) return false;
		if (Array.isArray(r)) return r.some(madeRow);
		return (
			((r.count ?? 0) > 0 && !SEEDABLE.has(table)) || r.match.some(madeRow)
		);
	});
	return (
		(e.mentions?.length ?? 0) > 0 ||
		(e.reply_mentions_any?.length ?? 0) > 0 ||
		records ||
		e.end_reason !== undefined ||
		e.spoken_includes.length > 0 ||
		e.llm_requests_include.length > 0 ||
		e.actions_include.length > 0 ||
		e.audit_includes.length > 0 ||
		(e.spool_records ?? 0) > 0 ||
		(e.any_of !== undefined && e.any_of.length > 0)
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
