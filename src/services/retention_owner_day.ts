import {
	and,
	eq,
	inArray,
	isNull,
	lt,
	ne,
	notInArray,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
	factProposals,
	ownerAgentEvents,
	ownerAgentSchedules,
	ownerRoutineRuns,
	ownerRoutines,
	unansweredHits,
	unansweredQuestions,
} from "../db/schema.js";
import type { Tx } from "./deps.js";
import { DELETED, EXPIRED } from "./retention_markers.js";
import { numberPattern } from "./retention_numbers.js";

/*
 * The owner's day holds his own words (reminders, routines and their answers, proposed facts,
 * spoken lines) and the short
 * labels of unanswered questions. Erasing a contact blanks the labels that came from that
 * contact's calls alone, and every text that names the contact: the whole name, number or email,
 * never a part of a longer word. A name of one word ("Will", "Mark") names nobody by itself and
 * is not looked for: the owner's other records would go with it. Each
 * UPDATE names rows found first, so a run with nothing to blank needs no write privilege on the
 * owner agent's tables (runtime_role.ts, statement 8).
 */

interface Person {
	readonly id: string;
	readonly fullName: string | null;
	readonly phoneE164: string | null;
	readonly phoneRaw: string | null;
	readonly email: string | null;
}

const literal = (text: string): string =>
	text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A contact's identifiers as regular expressions that match nothing but the whole of one. */
function identifiers(contact: Person): string[] {
	const out: string[] = [];
	const exact = (value: string | null): void => {
		if (value !== null && value.trim().length >= 5)
			out.push(
				`(?<![[:alnum:]])(?<![[:alnum:]][._@+-])${literal(value.trim())}(?![[:alnum:]])(?![._@+-][[:alnum:]])`,
			);
	};
	exact(contact.id);
	exact(contact.email);
	for (const phone of [contact.phoneE164, contact.phoneRaw]) {
		if (phone === null || phone.replace(/\D/g, "").length < 7) continue;
		out.push(
			numberPattern(phone) ?? `(?<![0-9])${literal(phone.trim())}(?![0-9])`,
		);
	}
	const words = (contact.fullName ?? "").trim().split(/\s+/);
	if (words.length >= 2)
		out.push(
			`(?<![[:alnum:]])(?<![[:alnum:]]-)${words.map(literal).join("[[:space:]]+")}(?![[:alnum:]])(?!-[[:alnum:]])`,
		);
	return out;
}

async function blank(
	tx: Tx,
	what:
		| "schedules"
		| "proposals"
		| "events"
		| "questions"
		| "routines"
		| "routine_runs",
	where: SQL | undefined,
	marker: string,
): Promise<number> {
	if (where === undefined) return 0;
	switch (what) {
		case "schedules": {
			const rows = await tx
				.select({ id: ownerAgentSchedules.id })
				.from(ownerAgentSchedules)
				.where(and(where, ne(ownerAgentSchedules.text, marker)));
			if (rows.length > 0)
				await tx
					.update(ownerAgentSchedules)
					.set({
						text: marker,
						state: "cancelled",
						nextAt: null,
						endedAt: sql`coalesce(${ownerAgentSchedules.endedAt}, ${ownerAgentSchedules.createdAt})`,
					})
					.where(
						inArray(
							ownerAgentSchedules.id,
							rows.map((r) => r.id),
						),
					);
			return rows.length;
		}
		case "routines": {
			// A blanked routine can no longer be what the owner confirmed: it stops for good.
			const rows = await tx
				.select({ id: ownerRoutines.id })
				.from(ownerRoutines)
				.where(and(where, ne(ownerRoutines.instruction, marker)));
			if (rows.length > 0) {
				const ids = rows.map((r) => r.id);
				await tx
					.update(ownerRoutines)
					.set({
						instruction: marker,
						readBack: marker,
						state: "deleted",
						nextRunAt: null,
						deletedAt: sql`coalesce(${ownerRoutines.deletedAt}, ${ownerRoutines.updatedAt})`,
					})
					.where(inArray(ownerRoutines.id, ids));
				await tx
					.update(ownerRoutineRuns)
					.set({ state: "cancelled" })
					.where(
						and(
							inArray(ownerRoutineRuns.routineId, ids),
							eq(ownerRoutineRuns.state, "due"),
						),
					);
			}
			return rows.length;
		}
		case "routine_runs": {
			const rows = await tx
				.select({ id: ownerRoutineRuns.id })
				.from(ownerRoutineRuns)
				.where(and(where, ne(ownerRoutineRuns.result, marker)));
			if (rows.length > 0)
				await tx
					.update(ownerRoutineRuns)
					.set({ result: marker })
					.where(
						inArray(
							ownerRoutineRuns.id,
							rows.map((r) => r.id),
						),
					);
			return rows.length;
		}
		case "proposals": {
			const rows = await tx
				.select({ id: factProposals.id })
				.from(factProposals)
				.where(and(where, ne(factProposals.words, marker)));
			if (rows.length > 0) {
				const ids = rows.map((r) => r.id);
				await tx
					.update(factProposals)
					.set({ words: marker, valueJson: '""' })
					.where(inArray(factProposals.id, ids));
				// One that was still open can no longer be what the owner saw.
				await tx
					.update(factProposals)
					.set({ state: "declined" })
					.where(
						and(
							inArray(factProposals.id, ids),
							eq(factProposals.state, "proposed"),
						),
					);
			}
			return rows.length;
		}
		case "events": {
			const rows = await tx
				.select({ id: ownerAgentEvents.id })
				.from(ownerAgentEvents)
				.where(and(where, ne(ownerAgentEvents.speak, marker)));
			if (rows.length > 0)
				await tx
					.update(ownerAgentEvents)
					.set({ speak: marker })
					.where(
						inArray(
							ownerAgentEvents.id,
							rows.map((r) => r.id),
						),
					);
			return rows.length;
		}
		case "questions": {
			const rows = await tx
				.select({ id: unansweredQuestions.id })
				.from(unansweredQuestions)
				.where(
					and(where, notInArray(unansweredQuestions.label, [DELETED, EXPIRED])),
				);
			if (rows.length > 0)
				await tx
					.update(unansweredQuestions)
					.set({
						label: marker,
						dedupeKey: sql`'blank:' || ${unansweredQuestions.id}::text`,
					})
					.where(
						inArray(
							unansweredQuestions.id,
							rows.map((r) => r.id),
						),
					);
			return rows.length;
		}
	}
}

/** Call before the contact row itself is blanked: its name and numbers are what is looked for. */
export async function eraseOwnerDay(
	tx: Tx,
	contact: Person,
	call_ids: readonly string[],
	/** The age erase: the owner's newer words about someone stay. */
	before: Date | undefined,
): Promise<number> {
	let n = 0;
	const older = (column: AnyPgColumn): SQL | undefined =>
		before === undefined ? undefined : lt(column, before);
	// In JSON text a new line is two characters, which would be read as part of the word.
	const names = identifiers(contact);
	const holds = (column: AnyPgColumn): SQL | undefined =>
		or(
			...names.map(
				(name) =>
					sql`regexp_replace(${column}, '\\\\[nrt]', ' ', 'g') ~* ${name}`,
			),
		);
	n += await blank(
		tx,
		"schedules",
		and(holds(ownerAgentSchedules.text), older(ownerAgentSchedules.createdAt)),
		DELETED,
	);
	n += await blank(
		tx,
		"proposals",
		and(
			or(holds(factProposals.words), holds(factProposals.valueJson)),
			older(factProposals.createdAt),
		),
		DELETED,
	);
	n += await blank(
		tx,
		"events",
		and(
			isNull(ownerAgentEvents.taskId),
			holds(ownerAgentEvents.speak),
			older(ownerAgentEvents.createdAt),
		),
		DELETED,
	);
	n += await blank(tx, "questions", holds(unansweredQuestions.label), DELETED);
	n += await blank(
		tx,
		"routines",
		and(
			or(holds(ownerRoutines.instruction), holds(ownerRoutines.readBack)),
			older(ownerRoutines.createdAt),
		),
		DELETED,
	);
	n += await blank(
		tx,
		"routine_runs",
		and(holds(ownerRoutineRuns.result), older(ownerRoutineRuns.createdAt)),
		DELETED,
	);
	if (call_ids.length > 0) {
		const calls = [...call_ids];
		const only = sql`exists (select 1 from ${unansweredHits} where ${unansweredHits.questionId} = ${unansweredQuestions.id})
			and not exists (select 1 from ${unansweredHits} where ${unansweredHits.questionId} = ${unansweredQuestions.id}
				and (${unansweredHits.callId} is null or ${notInArray(unansweredHits.callId, calls)}))`;
		n += await blank(
			tx,
			"questions",
			and(ne(unansweredQuestions.kind, "fact"), only),
			DELETED,
		);
	}
	return n;
}

/** What is older than call data may get: caller labels, and words no longer in use. */
export async function expireOwnerDay(tx: Tx, cutoff: Date): Promise<number> {
	let n = await blank(
		tx,
		"questions",
		and(
			ne(unansweredQuestions.kind, "fact"),
			lt(unansweredQuestions.lastAt, cutoff),
		),
		EXPIRED,
	);
	n += await blank(
		tx,
		"schedules",
		lt(ownerAgentSchedules.endedAt, cutoff),
		EXPIRED,
	);
	n += await blank(
		tx,
		"proposals",
		lt(factProposals.decidedAt, cutoff),
		EXPIRED,
	);
	n += await blank(
		tx,
		"events",
		and(
			isNull(ownerAgentEvents.taskId),
			lt(ownerAgentEvents.createdAt, cutoff),
		),
		EXPIRED,
	);
	n += await blank(
		tx,
		"routines",
		lt(ownerRoutines.deletedAt, cutoff),
		EXPIRED,
	);
	n += await blank(
		tx,
		"routine_runs",
		lt(ownerRoutineRuns.finishedAt, cutoff),
		EXPIRED,
	);
	return n;
}
