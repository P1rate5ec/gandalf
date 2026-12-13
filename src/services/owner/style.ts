import { and, desc, eq } from "drizzle-orm";
import {
	messageTemplates,
	STYLE_MAX_OBSERVATIONS,
	writingStyleObservations,
	writingStyleSettings,
} from "../../db/schema.js";
import {
	isTemplateTrigger,
	STARTER_TEMPLATES,
	TEMPLATE_MAX_CHARS,
	templateProblems,
} from "../../domain/automations/run/templates.js";
import { err, ok, type Result } from "../../domain/shared/result.js";
import {
	applyStyle,
	type Change,
	type Evidence,
	effective,
	evidenceOf,
	type Features,
	inVocabulary,
	type Learned,
	learn,
	MIN_OBSERVATIONS,
	type Observation,
	type Overrides,
	overridesSchema,
	SOURCES,
	type Source,
	type StyleParts,
	stripPersonal,
	styleGuidance,
} from "../../domain/style/index.js";
import { recordAudit } from "../audit.js";
import type { DbOrTx, ServiceDeps } from "../deps.js";
import { createTemplateDraft } from "../follow_ups/owner_templates.js";
import type { DraftStyleInput, DraftStyler } from "../style_hook.js";
import { changeWaitingWords, getWaitingMessage } from "./outbound_approval.js";
import { keep, namesOf, STYLE_ROW, settingsOf } from "./style_learn.js";

/**
 * OWNER ONLY. The owner's writing style (D-155): his settings, what his own messages taught, and
 * putting it on drafts. No message is stored here; customer data is taken out before a message is
 * read (domain/style/personal.ts). Off until he turns it on; while it is off nothing is learned
 * from his messages and nothing is changed. A styled draft is a draft: it waits for his yes to its
 * exact bytes like any other.
 */

export interface StyleView {
	readonly enabled: boolean;
	/** Enough of his messages to learn from (MIN_OBSERVATIONS). */
	readonly ready: boolean;
	readonly learned: Learned;
	readonly overrides: Overrides;
	readonly effective: StyleParts;
	readonly evidence: Evidence;
	readonly updated_at: Date | null;
}

export type StyleError =
	| { readonly code: "invalid_input"; readonly message: string }
	| { readonly code: "not_found" | "off" | "nothing_to_change" }
	| { readonly code: "changed" | "has_document" | "bad_words" };

/** A pasted sample: at most this many characters. */
export const MAX_SAMPLE = 2000;

const stringList = (value: unknown): string[] =>
	Array.isArray(value)
		? value.filter((v): v is string => typeof v === "string" && inVocabulary(v))
		: [];

/** A stored row as an observation; a row that is not one is left out. */
function observationOf(
	row: typeof writingStyleObservations.$inferSelect,
): Observation | undefined {
	if (!(SOURCES as readonly string[]).includes(row.source)) return undefined;
	const f = row.features as Partial<Features> | null;
	if (f === null || typeof f !== "object") return undefined;
	const num = (v: unknown) =>
		typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
	const textOrNull = (v: unknown) =>
		typeof v === "string" && v.length <= 60 ? v : null;
	return {
		source: row.source as Source,
		features: {
			greeting: textOrNull(f.greeting),
			sign_off: textOrNull(f.sign_off),
			words: num(f.words),
			emoji: num(f.emoji),
			exclamations: num(f.exclamations),
			casual: num(f.casual),
			formal: num(f.formal),
			phrases: Array.isArray(f.phrases)
				? f.phrases.filter(
						(p): p is string =>
							typeof p === "string" && p.split(" ").every(inVocabulary),
					)
				: [],
			used: stringList(f.used),
		},
		removed: stringList(row.removed),
		added: stringList(row.added),
	};
}

async function observationsOf(db: DbOrTx): Promise<Observation[]> {
	const rows = await db
		.select()
		.from(writingStyleObservations)
		.orderBy(desc(writingStyleObservations.createdAt))
		.limit(STYLE_MAX_OBSERVATIONS);
	return rows.flatMap((row) => observationOf(row) ?? []);
}

async function viewOn(db: DbOrTx): Promise<StyleView> {
	const settings = await settingsOf(db);
	const observations = await observationsOf(db);
	const learned = learn(observations);
	return {
		enabled: settings.enabled,
		ready: observations.length >= MIN_OBSERVATIONS,
		learned,
		overrides: settings.overrides,
		effective: effective(learned, settings.overrides),
		evidence: evidenceOf(observations),
		updated_at: settings.updated_at,
	};
}

export const readStyle = (deps: ServiceDeps): Promise<StyleView> =>
	viewOn(deps.db);

async function writeSettings(
	deps: ServiceDeps,
	change: { enabled?: boolean; overrides?: Overrides },
	action: string,
	data: Record<string, unknown>,
): Promise<StyleView> {
	const now = deps.clock.now();
	return deps.db.transaction(async (tx) => {
		const current = await settingsOf(tx);
		const enabled = change.enabled ?? current.enabled;
		const overrides = change.overrides ?? current.overrides;
		await tx
			.insert(writingStyleSettings)
			.values({ id: STYLE_ROW, enabled, overrides, updatedAt: now })
			.onConflictDoUpdate({
				target: writingStyleSettings.id,
				set: { enabled, overrides, updatedAt: now },
			});
		await recordAudit(tx, {
			actor_type: "owner",
			action,
			entity_type: "writing_style",
			entity_id: "owner",
			data,
			at: now,
		});
		return viewOn(tx);
	});
}

export const setStyleEnabled = (
	deps: ServiceDeps,
	on: boolean,
): Promise<StyleView> =>
	writeSettings(
		deps,
		{ enabled: on },
		on ? "writing_style_on" : "writing_style_off",
		{},
	);

/** His own settings, all at once; a part left out is learned again. */
export async function saveStyleOverrides(
	deps: ServiceDeps,
	input: unknown,
): Promise<Result<StyleView, StyleError>> {
	const parsed = overridesSchema.safeParse(input);
	if (!parsed.success)
		return err({
			code: "invalid_input",
			message:
				"Use letters and punctuation only: no numbers, addresses, links or card numbers. A greeting may hold {name}.",
		});
	return ok(
		await writeSettings(deps, { overrides: parsed.data }, "writing_style_set", {
			parts: Object.keys(parsed.data).sort(),
		}),
	);
}

/** Forgets everything learned and everything he set; on or off stays as it is. */
export async function resetStyle(deps: ServiceDeps): Promise<StyleView> {
	const now = deps.clock.now();
	await deps.db.transaction(async (tx) => {
		const removed = await tx
			.delete(writingStyleObservations)
			.returning({ id: writingStyleObservations.id });
		await tx
			.update(writingStyleSettings)
			.set({ overrides: {}, updatedAt: now })
			.where(eq(writingStyleSettings.id, STYLE_ROW));
		await recordAudit(tx, {
			actor_type: "owner",
			action: "writing_style_reset",
			entity_type: "writing_style",
			entity_id: "owner",
			data: { observations_removed: removed.length },
			at: now,
		});
	});
	return readStyle(deps);
}

/** A message of his he pasted to learn from. The words are not kept, only what was read. */
export async function addStyleSample(
	deps: ServiceDeps,
	text: string,
): Promise<Result<StyleView, StyleError>> {
	const words = text.replace(/\r\n?/g, "\n").trim();
	if (words === "" || words.length > MAX_SAMPLE || /(?!\n)\p{Cc}/u.test(words))
		return err({
			code: "invalid_input",
			message: `Paste 1 to ${MAX_SAMPLE} characters of a message you wrote.`,
		});
	await keep(deps.db, deps, "sample", stripPersonal(words));
	await recordAudit(deps.db, {
		actor_type: "owner",
		action: "writing_style_sample_added",
		entity_type: "writing_style",
		entity_id: "owner",
		data: { length: words.length },
		at: deps.clock.now(),
	});
	return ok(await readStyle(deps));
}

const firstNameOf = async (db: DbOrTx, contact_id: string | null) =>
	(await namesOf(db, contact_id))[0] ?? null;

/** The style on these words now, or the words as they are while it is off. */
async function styleOn(
	db: DbOrTx,
	input: DraftStyleInput,
): Promise<{
	body: string;
	changes: readonly Change[];
	avoided: readonly string[];
}> {
	const view = await viewOn(db);
	if (!view.enabled) return { body: input.body, changes: [], avoided: [] };
	return applyStyle(input.body, view.effective, {
		channel: input.channel,
		first_name: await firstNameOf(db, input.contact_id),
	});
}

/**
 * The styler the owner's side hands to the code that writes drafts (services/style_hook.ts). Read
 * in a savepoint, so a failure leaves the caller's transaction usable; any failure gives the
 * words back unchanged.
 */
export const draftStyler: DraftStyler = async (db, input) => {
	try {
		return await db.transaction(async (sp) => (await styleOn(sp, input)).body);
	} catch {
		return input.body;
	}
};

/** The style on a message he types, for his phone's "new message" and his assistant. */
export const styleOwnDraft = (
	deps: ServiceDeps,
	input: DraftStyleInput,
): Promise<string> => draftStyler(deps.db, input);

export interface Preview {
	readonly enabled: boolean;
	readonly before: string;
	readonly after: string;
	readonly changes: readonly Change[];
	readonly avoided: readonly string[];
}

/** What the style would do to these words. Changes nothing; shows the result even while off. */
export async function previewStyle(
	deps: ServiceDeps,
	input: { text: string; channel: "sms" | "email" },
): Promise<Preview> {
	const view = await readStyle(deps);
	const styled = applyStyle(input.text, view.effective, {
		channel: input.channel,
		first_name: "Sam",
	});
	return {
		enabled: view.enabled,
		before: input.text,
		after: styled.body,
		changes: styled.changes,
		avoided: styled.avoided,
	};
}

/** For a model that drafts customer messages: guidance, or null while the style is off. */
export async function styleGuidanceFor(
	deps: ServiceDeps,
): Promise<string | null> {
	try {
		const view = await readStyle(deps);
		return view.enabled ? styleGuidance(view.effective) : null;
	} catch {
		return null;
	}
}

/**
 * Puts his style on a message that waits and carries no document, as his own change of its words:
 * it then waits with the new words, and what was on the screen before is worth nothing.
 */
export async function restyleWaiting(
	deps: ServiceDeps,
	input: { message_id: string; content_sha256: string },
): Promise<
	Result<{ message_id: string; changes: readonly Change[] }, StyleError>
> {
	const waiting = await getWaitingMessage(deps, input.message_id);
	if (waiting === undefined) return err({ code: "not_found" });
	if (waiting.content_sha256 !== input.content_sha256)
		return err({ code: "changed" });
	if (waiting.channel !== "sms" && waiting.channel !== "email")
		return err({ code: "not_found" });
	const view = await readStyle(deps);
	if (!view.enabled) return err({ code: "off" });
	const styled = applyStyle(waiting.body, view.effective, {
		channel: waiting.channel,
		first_name: await firstNameOf(deps.db, waiting.contact_id),
	});
	if (styled.body === waiting.body) return err({ code: "nothing_to_change" });
	// Not learned from: these are the style's words, not his.
	const changed = await changeWaitingWords(
		deps,
		{
			message_id: waiting.id,
			content_sha256: input.content_sha256,
			body: styled.body,
			by: "owner",
		},
		{ learn: false },
	);
	if (!changed.ok)
		switch (changed.error.code) {
			case "has_document":
			case "bad_words":
			case "not_found":
				return err({ code: changed.error.code });
			case "not_waiting":
				return err({ code: "not_found" });
			default:
				return err({ code: "changed" });
		}
	return ok({ message_id: waiting.id, changes: styled.changes });
}

/**
 * A new draft version of a follow-up's wording with his style on it, from the approved version (or
 * the starter wording when none is approved). A draft only: it is sent by nothing until he approves
 * it on the follow-up pages, as every wording is.
 */
export async function styledTemplateDraft(
	deps: ServiceDeps,
	input: { trigger_id: string; channel: string },
): Promise<
	Result<
		{
			template_id: string;
			version: number;
			body: string;
			changes: readonly Change[];
		},
		StyleError
	>
> {
	const { trigger_id, channel } = input;
	if (
		!isTemplateTrigger(trigger_id) ||
		(channel !== "sms" && channel !== "email")
	)
		return err({ code: "not_found" });
	if (trigger_id === "owner_alert") return err({ code: "not_found" });
	const view = await readStyle(deps);
	if (!view.enabled) return err({ code: "off" });
	const [approved] = await deps.db
		.select({ body: messageTemplates.body })
		.from(messageTemplates)
		.where(
			and(
				eq(messageTemplates.triggerId, trigger_id),
				eq(messageTemplates.channel, channel),
				eq(messageTemplates.status, "approved"),
			),
		)
		.limit(1);
	const from = approved?.body ?? STARTER_TEMPLATES[trigger_id];
	const styled = applyStyle(from, view.effective, {
		channel,
		template: true,
		max_chars: TEMPLATE_MAX_CHARS,
	});
	if (
		styled.body === from ||
		templateProblems(trigger_id, styled.body).length > 0
	)
		return err({ code: "nothing_to_change" });
	const made = await createTemplateDraft(deps, {
		trigger_id,
		channel,
		body: styled.body,
	});
	if (!made.ok)
		return err({ code: "invalid_input", message: made.error.message });
	return ok({ ...made.value, body: styled.body, changes: styled.changes });
}
