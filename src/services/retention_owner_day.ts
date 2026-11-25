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
	unansweredHits,
	unansweredQuestions,
} from "../db/schema.js";
import type { Tx } from "./deps.js";
import { DELETED, EXPIRED } from "./retention_markers.js";

/*
 * The owner's day holds his own words (reminders, proposed facts, spoken lines) and the short
 * labels of unanswered questions. Erasing a contact blanks the labels that came from that
 * contact's calls alone, and every text that holds the contact's name, number or email. Each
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

async function blank(
	tx: Tx,
	what: "schedules" | "proposals" | "events" | "questions",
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
	const names = [
		contact.id,
		contact.fullName,
		contact.phoneE164,
		contact.phoneRaw,
		contact.email,
	].filter((v): v is string => v !== null && v.trim().length >= 3);
	const holds = (column: AnyPgColumn): SQL | undefined =>
		or(
			...names.map(
				(name) => sql`strpos(lower(${column}), lower(${name.trim()})) > 0`,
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
	return n;
}
