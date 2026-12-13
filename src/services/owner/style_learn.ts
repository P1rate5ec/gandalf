import { desc, eq, notInArray } from "drizzle-orm";
import {
	contacts,
	STYLE_MAX_OBSERVATIONS,
	writingStyleObservations,
	writingStyleSettings,
} from "../../db/schema.js";
import {
	editSignals,
	extractFeatures,
	type Overrides,
	overridesSchema,
	type Source,
	stripPersonal,
} from "../../domain/style/index.js";
import type { DbOrTx, ServiceDeps } from "../deps.js";

/**
 * OWNER ONLY. Learning the owner's writing style from his own answers to waiting messages (D-155):
 * called by outbound_approval.ts after his yes or his change has been kept. Customer data is taken
 * out first (domain/style/personal.ts) and no words are stored, only what code read from them.
 * A failure here never reaches his answer, and never spoils a transaction it runs in (a savepoint).
 */

export const STYLE_ROW = 1;

export interface Settings {
	readonly enabled: boolean;
	readonly overrides: Overrides;
	readonly updated_at: Date | null;
}

export async function settingsOf(db: DbOrTx): Promise<Settings> {
	const [row] = await db
		.select()
		.from(writingStyleSettings)
		.where(eq(writingStyleSettings.id, STYLE_ROW));
	if (row === undefined)
		return { enabled: false, overrides: {}, updated_at: null };
	// A stored value that no longer passes the rules is not used (fail closed): nothing is set.
	const parsed = overridesSchema.safeParse(row.overrides);
	return {
		enabled: row.enabled,
		overrides: parsed.success ? parsed.data : {},
		updated_at: row.updatedAt,
	};
}

/** The name on the contact a message is to, so it can be taken out. */
export async function namesOf(
	db: DbOrTx,
	contact_id: string | null,
): Promise<string[]> {
	if (contact_id === null) return [];
	const [row] = await db
		.select({ name: contacts.fullName })
		.from(contacts)
		.where(eq(contacts.id, contact_id));
	return row?.name == null ? [] : [row.name];
}

/** One observation of text already through stripPersonal; the oldest beyond the cap go. */
export async function keep(
	db: DbOrTx,
	deps: ServiceDeps,
	source: Source,
	clean: string,
	edit: { removed: string[]; added: string[] } = { removed: [], added: [] },
): Promise<void> {
	await db.insert(writingStyleObservations).values({
		id: deps.ids.uuid(),
		source,
		features: extractFeatures(clean),
		removed: edit.removed,
		added: edit.added,
		createdAt: deps.clock.now(),
	});
	const newest = db
		.select({ id: writingStyleObservations.id })
		.from(writingStyleObservations)
		.orderBy(
			desc(writingStyleObservations.createdAt),
			desc(writingStyleObservations.id),
		)
		.limit(STYLE_MAX_OBSERVATIONS);
	await db
		.delete(writingStyleObservations)
		.where(notInArray(writingStyleObservations.id, newest));
}

async function quietly(
	deps: ServiceDeps,
	work: (db: DbOrTx) => Promise<boolean>,
): Promise<boolean> {
	try {
		return await deps.db.transaction((sp) => work(sp));
	} catch {
		return false;
	}
}

/**
 * A message he approved as it was. Only his own (template `owner_draft`: written on his phone, on
 * the pages, or by his assistant at his asking); a code-written one he approved unchanged says
 * little of how he writes.
 */
export function learnFromApproved(
	deps: ServiceDeps,
	message: { body: string; template: string; contact_id: string | null },
): Promise<boolean> {
	if (message.template !== "owner_draft") return Promise.resolve(false);
	return quietly(deps, async (db) => {
		if (!(await settingsOf(db)).enabled) return false;
		const names = await namesOf(db, message.contact_id);
		await keep(db, deps, "approved", stripPersonal(message.body, names));
		return true;
	});
}

/** His change to a waiting message: what he wrote, and what he took out and put in. */
export function learnFromEdit(
	deps: ServiceDeps,
	edit: { before: string; after: string; contact_id: string | null },
): Promise<boolean> {
	return quietly(deps, async (db) => {
		if (!(await settingsOf(db)).enabled) return false;
		const names = await namesOf(db, edit.contact_id);
		const before = stripPersonal(edit.before, names);
		const after = stripPersonal(edit.after, names);
		if (before === after) return false;
		await keep(db, deps, "edited", after, editSignals(before, after));
		return true;
	});
}
