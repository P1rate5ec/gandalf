import {
	and,
	count,
	desc,
	eq,
	gt,
	inArray,
	isNotNull,
	lte,
	ne,
	type SQL,
} from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import {
	appointments,
	calls,
	inboundMessages,
	leads,
	ownerAgentApprovals,
	ownerAgentQuestions,
	ownerAgentTasks,
	tasks,
	unansweredQuestions,
	webInquiries,
} from "../../db/schema.js";
import { redactSecrets } from "../../domain/owner_agent/redact_secrets.js";
import type { ServiceDeps } from "../deps.js";
import { redactDeepCounting } from "../tool_invocations.js";

/*
 * "Since we last spoke": what happened between the owner's last finished conversation and now,
 * built by code from rows. Counts, kinds and ids only, as the briefing (briefing.ts): never a
 * name, a number, an address, an email or a caller's or texter's words, and no clock time. Each
 * query reads ids, states, kinds and instants, never a text column. Seeded rows are left out;
 * simulated calls are counted and said. The window is two instants (UTC), not business days.
 * Reads only.
 */

export interface ChangedSince {
	/** The instant counted from, or null for the first conversation. */
	readonly since: string | null;
	/** One line per kind of record that changed: `<Label>: <count>`, then kinds and ids. */
	readonly lines: readonly string[];
}

/** At most this many ids on a line, newest first; each one a tool can look up. */
const MAX_IDS = 5;

/**
 * What storage makes of a text: the owner agent's scrub (services/owner/agent_redact.ts
 * `scrubText`, the same two steps as facts.ts `clean`), which owner_day may not import.
 */
const scrubbed = (text: string): string =>
	redactSecrets(redactDeepCounting(text).value as string).text.replaceAll(
		"\u0000",
		"",
	);

const FIRST =
	"This is the first conversation the system has a record of, so there is nothing earlier to compare with.";
const NOTHING = "Nothing new since we last spoke.";

/**
 * When the owner last spoke: the latest finished task the owner asked for. A standing task
 * (source `schedule`) is not the owner speaking, and a running task has not finished.
 */
export async function lastSpokeAt(deps: ServiceDeps): Promise<Date | null> {
	const [row] = await deps.db
		.select({ at: ownerAgentTasks.finishedAt })
		.from(ownerAgentTasks)
		.where(
			and(
				ne(ownerAgentTasks.source, "schedule"),
				isNotNull(ownerAgentTasks.finishedAt),
			),
		)
		.orderBy(desc(ownerAgentTasks.finishedAt))
		.limit(1);
	return row?.at ?? null;
}

export async function buildChangedSince(
	deps: ServiceDeps,
	since: Date | null,
	now: Date,
): Promise<ChangedSince> {
	if (since === null) return { since: null, lines: [FIRST] };
	const { db } = deps;
	const within = (column: AnyPgColumn) =>
		and(gt(column, since), lte(column, now));
	const tally = async (query: PromiseLike<{ n: number }[]>): Promise<number> =>
		(await query)[0]?.n ?? 0;
	/** The count and the newest ids of rows matching `where`, ordered by `at`. */
	const counted = async (
		table: PgTable,
		id: AnyPgColumn,
		at: AnyPgColumn,
		where: SQL | undefined,
	): Promise<{ n: number; ids: string[] }> => {
		const n = await tally(db.select({ n: count() }).from(table).where(where));
		if (n === 0) return { n, ids: [] };
		const rows = await db
			.select({ id })
			.from(table)
			.where(where)
			.orderBy(desc(at), desc(id))
			.limit(MAX_IDS * 2);
		return { n, ids: rows.map((row) => String(row.id)) };
	};

	const realCalls = and(eq(calls.isSeeded, false), within(calls.startedAt));
	const callsSeen = await counted(calls, calls.id, calls.startedAt, realCalls);
	const simulated =
		callsSeen.n === 0
			? 0
			: await tally(
					db
						.select({ n: count() })
						.from(calls)
						.where(and(realCalls, eq(calls.isSimulated, true))),
				);
	const newLeads = await counted(
		leads,
		leads.id,
		leads.createdAt,
		and(eq(leads.isSeeded, false), within(leads.createdAt)),
	);
	const openTasks = await counted(
		tasks,
		tasks.id,
		tasks.createdAt,
		and(
			eq(tasks.isSeeded, false),
			inArray(tasks.status, ["open", "in_progress"]),
			within(tasks.createdAt),
		),
	);
	const booked = await counted(
		appointments,
		appointments.id,
		appointments.createdAt,
		and(
			eq(appointments.isSeeded, false),
			eq(appointments.status, "booked"),
			within(appointments.createdAt),
		),
	);
	const approvals = await counted(
		ownerAgentApprovals,
		ownerAgentApprovals.id,
		ownerAgentApprovals.createdAt,
		and(
			eq(ownerAgentApprovals.state, "open"),
			gt(ownerAgentApprovals.expiresAt, now),
			within(ownerAgentApprovals.createdAt),
		),
	);
	const questions = await counted(
		ownerAgentQuestions,
		ownerAgentQuestions.id,
		ownerAgentQuestions.createdAt,
		and(
			eq(ownerAgentQuestions.state, "open"),
			within(ownerAgentQuestions.createdAt),
		),
	);
	// Asked again since counts too: the receptionist met it again.
	const unanswered = await counted(
		unansweredQuestions,
		unansweredQuestions.id,
		unansweredQuestions.lastAt,
		and(
			eq(unansweredQuestions.state, "open"),
			within(unansweredQuestions.lastAt),
		),
	);
	// A text's id and its words stay out: the count alone.
	const texts = await tally(
		db
			.select({ n: count() })
			.from(inboundMessages)
			.where(within(inboundMessages.receivedAt)),
	);
	const web = await db
		.select({ kind: webInquiries.kind, n: count() })
		.from(webInquiries)
		.where(within(webInquiries.receivedAt))
		.groupBy(webInquiries.kind);

	const lines: string[] = [];
	const line = (
		label: string,
		n: number,
		ids: readonly string[] = [],
		extra = "",
	) => {
		if (n === 0) return;
		const build = (listed: readonly string[]) =>
			`${label}: ${n}${extra}${
				listed.length === 0
					? ""
					: `; ids ${listed.join(", ")}${n > listed.length ? `, and ${n - listed.length} more` : ""}`
			}`;
		// The stored message is scrubbed (agent_runs.ts): an id the card rule would rewrite where
		// it stands is left out, so the line the model reads is this line, byte for byte.
		const listed: string[] = [];
		for (const id of ids) {
			if (listed.length >= MAX_IDS) break;
			const tried = build([...listed, id]);
			if (scrubbed(tried) === tried) listed.push(id);
		}
		lines.push(build(listed));
	};
	line(
		"Calls",
		callsSeen.n,
		callsSeen.ids,
		simulated > 0 ? ` (${simulated} simulated)` : "",
	);
	line("New leads", newLeads.n, newLeads.ids);
	line("New open tasks", openTasks.n, openTasks.ids);
	line("Appointments booked", booked.n, booked.ids);
	line("Approvals waiting", approvals.n, approvals.ids);
	line("Questions waiting for you", questions.n, questions.ids);
	line(
		"Questions the receptionist could not answer",
		unanswered.n,
		unanswered.ids,
	);
	line("Texts received", texts);
	const kinds = [...web].sort(
		(a, b) => b.n - a.n || (a.kind < b.kind ? -1 : 1),
	);
	line(
		"Web inquiries",
		kinds.reduce((sum, row) => sum + row.n, 0),
		[],
		` (${kinds.map((row) => `${row.kind.replaceAll("_", " ")} ${row.n}`).join(", ")})`,
	);
	return {
		since: since.toISOString(),
		lines: lines.length === 0 ? [NOTHING] : lines,
	};
}
