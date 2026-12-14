import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { RESTART_NOTE, readBusinessFile } from "../../config/business_file.js";
import { practiceQuestions } from "../../domain/onboarding/practice_questions.js";
import { setupStatus } from "../../services/onboarding/setup_status.js";
import {
	type FactForReview,
	IMPORT_FAILURE_WORDS,
	type ImportSummary,
	importFacts,
	importSummary,
	importWebsite,
	latestImport,
	websiteProposal,
} from "../../services/onboarding/website_import.js";
import { confirmFact, declineFact } from "../../services/owner/facts_apply.js";
import { type PhoneContext, send } from "./app.js";
import { isoOrNull } from "./shapes.js";

/*
 * The "onboard" section of docs/mobile/api-contract.md (D-164): the setup checklist, reading the
 * owner's website into proposed facts he accepts or rejects one by one, and a practice call he can
 * watch line by line. Nothing here reaches a carrier or a customer: the website is read through the
 * website adapter (public addresses only), a fact is written only on his yes to its exact bytes,
 * and a practice call is a scripted simulation in a child process.
 */

const importBody = z.strictObject({
	address: z.string().trim().min(3).max(300),
});
const acceptBody = z.strictObject({
	path: z.string().min(3).max(120),
	value_json: z.string().min(1).max(4000),
});
const practiceBody = z.strictObject({
	name: z.string().regex(/^[a-z][a-z0-9-]{0,40}$/),
});

/** Words said with every practice result: what it is and what it is not. */
export const PRACTICE_NOTE =
	"Practice only: a scripted caller and a scripted receptionist, using your business file as it is now. Nothing reached a phone line or a customer. It shows what your facts make the receptionist say, not how a model talks.";

const factShape = (f: FactForReview) => ({
	proposal_id: f.proposal_id,
	path: f.path,
	title: f.title,
	value_json: f.value_json,
	shown: f.shown,
	now: f.now,
	quote: f.quote,
	source_url: f.source_url,
	state: f.state,
	created_at: f.created_at.toISOString(),
});

const importShape = (s: ImportSummary) => ({
	import_id: s.import_id,
	address: s.address,
	state: s.state,
	outcome: s.outcome,
	failure_words: s.failure_words,
	pages: s.pages,
	facts: s.facts,
	used_model: s.used_model,
	finished_at: isoOrNull(s.finished_at),
});

const ACCEPT_REFUSALS: Readonly<Record<string, [number, string]>> = {
	not_found: [404, "There is no such fact."],
	not_open: [409, "This fact was already decided or replaced by a newer one."],
	changed: [409, "This fact changed since it was shown. Look again."],
	missing: [409, "The business file is not there."],
	client_file: [
		409,
		"This computer's business setting names the client's own file, which only pnpm onboard --client-file writes.",
	],
	invalid: [422, "The business file would not be valid with this fact."],
	busy: [409, "The business file is being written. Try again."],
};

export function registerOnboard(app: FastifyInstance, ctx: PhoneContext): void {
	const { services } = ctx;
	const file = ctx.business_file;
	let importing = false;
	let practising = false;

	app.get("/onboard/setup", async () => setupStatus(services, file));

	app.get("/onboard/import", async () => {
		const latest = await latestImport(services, file);
		return latest === null
			? { import: null, facts: [], on: ctx.website !== undefined }
			: {
					import: importShape(latest.summary),
					facts: latest.facts.map(factShape),
					on: ctx.website !== undefined,
				};
	});

	app.post("/onboard/import", async (req, reply) => {
		const body = importBody.safeParse(req.body);
		if (!body.success)
			return send(
				reply,
				400,
				"bad_request",
				'Send { address: "https://..." }.',
			);
		if (ctx.website === undefined || file === undefined)
			return send(
				reply,
				503,
				"import_off",
				"Reading a website is not set up on this computer.",
			);
		if (importing)
			return send(
				reply,
				409,
				"busy",
				"A website is being read already. Wait for it.",
			);
		importing = true;
		try {
			const done = await importWebsite(
				{ ...services, fetcher: ctx.website, pointer: ctx.fact_pointer },
				{ address: body.data.address, file },
			);
			if (!done.ok) {
				return send(
					reply,
					422,
					done.error.code,
					IMPORT_FAILURE_WORDS[done.error.code],
				);
			}
			const summary = await importSummary(services, done.value.import_id);
			return {
				import: summary === null ? null : importShape(summary),
				facts: (await importFacts(services, done.value.import_id, file)).map(
					factShape,
				),
				skipped: done.value.skipped,
			};
		} finally {
			importing = false;
		}
	});

	app.post<{ Params: { id: string } }>(
		"/onboard/facts/:id/accept",
		async (req, reply) => {
			const body = acceptBody.safeParse(req.body);
			if (!body.success)
				return send(
					reply,
					400,
					"bad_request",
					"Send { path, value_json } exactly as shown.",
				);
			if (file === undefined)
				return send(
					reply,
					503,
					"import_off",
					"There is no business file on this computer.",
				);
			const row = await websiteProposal(services, req.params.id);
			if (row === undefined)
				return send(reply, 404, "not_found", "There is no such fact.");
			const done = await confirmFact(services, {
				proposal_id: row.id,
				path: body.data.path,
				value_json: body.data.value_json,
				file,
			});
			if (!done.ok) {
				const [status, words] = ACCEPT_REFUSALS[done.error.code] ?? [
					409,
					"Not saved.",
				];
				return send(
					reply,
					status,
					done.error.code,
					done.error.code === "invalid" && done.error.message
						? `${words} ${done.error.message}`.slice(0, 400)
						: words,
				);
			}
			const fact = (await importFacts(services, row.importId ?? "", file)).find(
				(f) => f.proposal_id === row.id,
			);
			return {
				fact: fact === undefined ? null : factShape(fact),
				note: RESTART_NOTE,
			};
		},
	);

	app.post<{ Params: { id: string } }>(
		"/onboard/facts/:id/reject",
		async (req, reply) => {
			const row = await websiteProposal(services, req.params.id);
			if (row === undefined)
				return send(reply, 404, "not_found", "There is no such fact.");
			const done = await declineFact(services, row.id);
			if (!done.ok)
				return send(
					reply,
					409,
					"not_open",
					"This fact was already decided or replaced by a newer one.",
				);
			const fact = (await importFacts(services, row.importId ?? "", file)).find(
				(f) => f.proposal_id === row.id,
			);
			return { fact: fact === undefined ? null : factShape(fact) };
		},
	);

	app.get("/onboard/practice", async () => {
		let topics: string[] = [];
		try {
			const raw =
				file === undefined ? {} : readBusinessFile(file).config.topics;
			topics = Object.keys(raw);
		} catch {
			topics = [];
		}
		return {
			on: ctx.practice !== undefined && file !== undefined,
			questions: practiceQuestions(topics).map((q) => ({
				name: q.name,
				question: q.question,
			})),
			note: PRACTICE_NOTE,
		};
	});

	app.post("/onboard/practice", async (req, reply) => {
		const body = practiceBody.safeParse(req.body);
		if (!body.success)
			return send(
				reply,
				400,
				"bad_request",
				"Send { name } of a practice question.",
			);
		if (ctx.practice === undefined || file === undefined)
			return send(
				reply,
				503,
				"practice_off",
				"Practice calls are not set up on this computer.",
			);
		let topics: string[] = [];
		try {
			topics = Object.keys(readBusinessFile(file).config.topics);
		} catch {
			return send(
				reply,
				409,
				"file_unreadable",
				"The business file cannot be read.",
			);
		}
		if (!practiceQuestions(topics).some((q) => q.name === body.data.name))
			return send(
				reply,
				404,
				"not_found",
				"There is no such practice question.",
			);
		if (practising)
			return send(
				reply,
				409,
				"busy",
				"A practice call is running already. Wait for it.",
			);
		practising = true;
		try {
			const result = await ctx.practice.run(
				{ only: [body.data.name], real_model: false, max_usd: 0 },
				AbortSignal.timeout(120_000),
			);
			const call = result.transcripts?.find((t) => t.name === body.data.name);
			if (!result.ok || call === undefined)
				return send(
					reply,
					502,
					"practice_failed",
					result.code === "timed_out"
						? "The practice call took too long and was stopped."
						: "The practice call could not be run. Check the business file on the computer.",
				);
			return {
				practice: true,
				name: call.name,
				question: call.question,
				lines: call.lines.filter((l) => l.who !== "event"),
				wrong: result.wrong,
				note: PRACTICE_NOTE,
			};
		} finally {
			practising = false;
		}
	});
}
