import { z } from "zod";
import {
	factAt,
	factKeys,
	previewFacts,
	RESTART_NOTE,
	readBusinessFile,
} from "../../config/business_file.js";
import { INTERVIEW, parseAnswer } from "../../domain/onboarding/interview.js";
import { canonicalJson } from "../../domain/owner_agent/canonical.js";
import {
	confirmFact,
	declineFact,
	dismissUnanswered,
} from "../../services/owner/facts_apply.js";
import { listProposals, proposeFact } from "../../services/owner_day/facts.js";
import {
	harvestUnanswered,
	listUnanswered,
} from "../../services/owner_day/unanswered.js";
import {
	type UnknownReportRow,
	weeklyUnknownReport,
} from "../../services/owner_day/unknown_report.js";
import { found, outside, settle, uuid, uuidOrNone } from "./results.js";
import {
	type AnyOwnerTool,
	defineOwnerTool,
	type OwnerToolContext,
	type OwnerToolResult,
} from "./types.js";

/**
 * Onboarding and the questions callers asked that nobody has answered. Proposing is free and
 * changes nothing; the business file changes only through confirm_fact, on the owner's yes to
 * the exact path and value. The client's own file is never written from here.
 */

const path = z
	.string()
	.max(170)
	.refine((value) => factKeys(value) !== undefined, "not a business fact");
const valueJson = z.string().min(1).max(4000);
const NO_FILE: OwnerToolResult = { status: "refused", code: "not_available" };
const parsed = (json: string): unknown => {
	try {
		return JSON.parse(json) as unknown;
	} catch {
		return undefined;
	}
};
const file = (ctx: OwnerToolContext) =>
	ctx.business_file === undefined
		? undefined
		: readBusinessFile(ctx.business_file);
const today = (ctx: OwnerToolContext): string =>
	ctx.deps.clock.now().toISOString().slice(0, 10);

const interview = defineOwnerTool({
	name: "next_business_question",
	scope: "owner",
	description:
		"The onboarding interview: the next questions the business file has no answer to, in order, and how many are left. Ask the owner one at a time, in these words.",
	args: z.strictObject({}),
	effects: () => ["read"],
	summary: () => "look for the next question to ask",
	async execute(ctx) {
		const now = file(ctx);
		if (now === undefined) return NO_FILE;
		const open = INTERVIEW.filter((q) => factAt(now.raw, q.path) === undefined);
		return {
			status: "ok",
			data: {
				answered: INTERVIEW.length - open.length,
				left: open.length,
				next: open.slice(0, 3).map((q) => ({
					path: q.path,
					open_question: q.open_question,
					ask: q.ask,
					form: q.form,
				})),
			},
		};
	},
});

const facts = defineOwnerTool({
	name: "show_business_facts",
	scope: "owner",
	description:
		"The business file as it is now: every confirmed fact. A fact that is not there is unknown.",
	args: z.strictObject({}),
	effects: () => ["read"],
	summary: () => "look at the business facts",
	async execute(ctx) {
		const now = file(ctx);
		if (now === undefined) return NO_FILE;
		return {
			status: "ok",
			data: { file_sha256: now.sha256, facts: now.raw ?? {} },
		};
	},
});

const propose = defineOwnerTool({
	name: "propose_fact",
	scope: "owner",
	description:
		"Write down an answer the owner gave as a proposal: the path, the owner's own words, and the value as JSON. For a path of the interview give an empty value_json and the value is read from the words. unanswered_id is the question it answers, or an empty string. Nothing changes until the owner confirms the exact value.",
	args: z.strictObject({
		path,
		words: z.string().min(1).max(2000),
		value_json: z.string().max(4000),
		unanswered_id: uuidOrNone,
	}),
	effects: () => ["draft"],
	summary: (a) => `propose a value for ${a.path}`,
	async execute(ctx, a) {
		const now = file(ctx);
		if (now === undefined) return NO_FILE;
		const question = INTERVIEW.find((q) => q.path === a.path);
		let value: unknown;
		if (a.value_json === "") {
			if (question === undefined)
				return { status: "refused", code: "value_needed" };
			const read = parseAnswer(question.kind, a.words, today(ctx));
			if (!read.ok)
				return {
					status: "refused",
					code: "not_understood",
					data: { message: read.message, form: question.form },
				};
			value = read.value;
		} else {
			value = parsed(a.value_json);
			if (value === undefined)
				return { status: "refused", code: "value_not_json" };
		}
		const preview = previewFacts(now, [{ path: a.path, value }]);
		if (!preview.ok)
			return {
				status: "refused",
				code: "not_valid",
				data: { message: preview.message },
			};
		const made = await proposeFact(ctx.deps, {
			path: a.path,
			value,
			words: a.words,
			source: "assistant",
			...(question === undefined
				? {}
				: { open_question: question.open_question }),
			...(a.unanswered_id === "" ? {} : { unanswered_id: a.unanswered_id }),
		});
		if (!made.ok) return settle(made);
		return {
			status: "ok",
			data: {
				...made.value,
				path: a.path,
				now: canonicalJson(factAt(now.raw, a.path) ?? null),
				next_step: "Call confirm_fact with exactly this path and value_json.",
			},
		};
	},
});

const proposals = defineOwnerTool({
	name: "list_fact_proposals",
	scope: "owner",
	description: "The proposed facts that wait for the owner.",
	args: z.strictObject({}),
	effects: () => ["read"],
	summary: () => "look at the proposed facts",
	async execute(ctx) {
		const rows = await listProposals(ctx.deps);
		return found(
			{
				proposals: rows.map((r) => ({
					proposal_id: r.id,
					path: r.path,
					value_json: r.valueJson,
					source: r.source,
				})),
			},
			rows.map((r) => outside("proposal.words", r.id, { words: r.words })),
		);
	},
});

const confirm = defineOwnerTool({
	name: "confirm_fact",
	scope: "owner",
	description:
		"Save one proposed fact in the business file, with its exact path and value. The owner is asked to approve exactly that value.",
	args: z.strictObject({ proposal_id: uuid, path, value_json: valueJson }),
	effects: () => ["owner_rule"],
	summary: (a) => `save ${a.path} as ${a.value_json.slice(0, 120)}`,
	async execute(ctx, a) {
		if (ctx.business_file === undefined) return NO_FILE;
		const done = await confirmFact(ctx.deps, {
			proposal_id: a.proposal_id,
			path: a.path,
			value_json: a.value_json,
			file: ctx.business_file,
		});
		if (!done.ok) return settle(done);
		return {
			status: "ok",
			data: {
				path: done.value.path,
				previous_version_kept: done.value.previous !== null,
				note: RESTART_NOTE,
			},
		};
	},
});

const decline = defineOwnerTool({
	name: "drop_fact",
	scope: "owner",
	description: "Throw a proposed fact away. The business file does not change.",
	args: z.strictObject({ proposal_id: uuid }),
	effects: () => ["draft"],
	summary: () => "drop a proposed fact",
	execute: (ctx, a) => settle(declineFact(ctx.deps, a.proposal_id)),
});

const unanswered = defineOwnerTool({
	name: "list_unanswered",
	scope: "owner",
	description:
		"What callers asked that the receptionist could not answer, most asked first: the kind, how often, and an example call.",
	args: z.strictObject({}),
	// It first writes down what the newest calls asked.
	effects: () => ["read", "crm_note"],
	summary: () => "look at the unanswered questions",
	async execute(ctx) {
		await harvestUnanswered(ctx.deps);
		const rows = await listUnanswered(ctx.deps);
		return found(
			{
				questions: rows.map((r) => ({
					unanswered_id: r.id,
					kind: r.kind,
					// A topic id is the tool's own argument; what a caller named is fenced below.
					suggested_path: r.kind === "fact" ? `topics.${r.label}` : null,
					count: r.count,
					example_call_id: r.example_call_id,
					last_at: r.last_at.toISOString(),
					proposal_id: r.proposal_id,
				})),
			},
			rows
				.filter((r) => r.kind !== "fact")
				.map((r) => outside("unanswered.label", r.id, { asked_for: r.label })),
		);
	},
});

const dismiss = defineOwnerTool({
	name: "dismiss_unanswered",
	scope: "owner",
	description:
		"Take a question off the list because the owner does not want it answered.",
	args: z.strictObject({ unanswered_id: uuid }),
	effects: () => ["draft"],
	summary: () => "take a question off the list",
	execute: (ctx, a) => settle(dismissUnanswered(ctx.deps, a.unanswered_id)),
});

const DAY_MS = 86_400_000;

/**
 * A topic id or code's own task title. A product, service or area label is what a caller named:
 * it goes out fenced as untrusted, never in the row or the summary.
 */
const safeLabel = (row: UnknownReportRow): boolean =>
	row.kind === "fact" || row.kind === "passed_to_team";

/** One line in code's words, naming only a safe label. */
function reportLine(rows: readonly UnknownReportRow[], days: number): string {
	const [top] = rows;
	if (top === undefined)
		return `Nothing unanswered or passed to the team in the last ${days} day(s).`;
	const name = safeLabel(top)
		? `"${top.label.replace(/\s+/g, " ").slice(0, 80)}"`
		: `a ${top.kind} question`;
	return `Last ${days} day(s): ${rows.length} item(s) not answered or passed to the team; most often ${name}, ${top.hits} time(s).`;
}

const unknownReport = defineOwnerTool({
	name: "unknown_report",
	scope: "owner",
	description:
		"The week's gaps, ranked: what callers asked that had no answer and what was passed to the team, with how often and one next step each. Counts only.",
	args: z.strictObject({ days: z.int().min(1).max(90).default(7) }),
	effects: () => ["read"],
	summary: () => "look at the report of unanswered questions",
	async execute(ctx, a) {
		const now = ctx.deps.clock.now();
		const rows = await weeklyUnknownReport(ctx.deps, { now, days: a.days });
		return found(
			{
				// Text, not a date: a result is rebuilt from its entries before the model sees it.
				rows: rows.map((row) => ({
					...row,
					label: safeLabel(row) ? row.label : null,
					last_at: row.last_at.toISOString(),
				})),
				window: {
					from: new Date(now.getTime() - a.days * DAY_MS).toISOString(),
					to: now.toISOString(),
				},
				summary: reportLine(rows, a.days),
			},
			rows
				.filter((row) => !safeLabel(row))
				.map((row) =>
					outside("unknown_report.label", row.id, { asked_for: row.label }),
				),
		);
	},
});

export const FACT_TOOLS: readonly AnyOwnerTool[] = [
	unknownReport,
	interview,
	facts,
	propose,
	proposals,
	confirm,
	decline,
	unanswered,
	dismiss,
];
/** Need the business file; listing proposals and questions does not. */
export const FACT_FILE_TOOLS: readonly AnyOwnerTool[] = [
	interview,
	facts,
	propose,
	confirm,
];
