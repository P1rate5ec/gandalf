import {
	and,
	count,
	desc,
	eq,
	gte,
	inArray,
	isNotNull,
	sql,
} from "drizzle-orm";
import { getBusinessInfo } from "../../config/business.js";
import {
	leads,
	toolInvocations,
	unansweredHits,
	unansweredQuestions,
} from "../../db/schema.js";
import {
	placeOf,
	servesPlace,
	servesWork,
	workOf,
} from "../../domain/onboarding/unanswered.js";
import type { UnansweredKind } from "../../domain/owner_agent/day_vocabulary.js";
import { inTransaction, type ServiceDeps } from "../deps.js";
import { DELETED, EXPIRED } from "../retention_markers.js";

/*
 * Harvest: what the receptionist had no answer to, read afterwards from what it recorded. One
 * row per question, one hit per record that asked it, so running it again counts nothing twice.
 * The receptionist's own path is untouched. A caller's words are never copied here: the example
 * call is read from the call itself.
 *   fact     it looked up a topic that is not configured
 *   product  it searched the catalogue and found nothing
 *   service  a lead's job is not in the configured services (only when they are configured)
 *   area     a lead's place is not in the configured area (only when it is configured)
 */

const BATCH = 1000;
const DAYS = 90;
const DAY_MS = 86_400_000;

interface Hit {
	readonly kind: UnansweredKind;
	readonly key: string;
	readonly label: string;
	readonly source_kind: "tool" | "lead_service" | "lead_area";
	readonly source_id: string;
	readonly call_id: string | null;
	readonly at: Date;
}

const record = (value: unknown): Record<string, unknown> =>
	value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};

async function toolHits(deps: ServiceDeps, since: Date): Promise<Hit[]> {
	const rows = await deps.db
		.select({
			id: toolInvocations.id,
			call_id: toolInvocations.callId,
			tool: toolInvocations.toolName,
			args: toolInvocations.args,
			result: toolInvocations.result,
			at: toolInvocations.createdAt,
		})
		.from(toolInvocations)
		.where(
			and(
				inArray(toolInvocations.toolName, [
					"get_business_info",
					"search_products",
				]),
				gte(toolInvocations.createdAt, since),
				sql`not exists (select 1 from ${unansweredHits} where ${unansweredHits.sourceKind} = 'tool' and ${unansweredHits.sourceId} = ${toolInvocations.id})`,
			),
		)
		.orderBy(desc(toolInvocations.createdAt))
		.limit(BATCH);
	return rows.flatMap((row): Hit[] => {
		const args = record(row.args);
		const result = record(row.result);
		const base = {
			source_kind: "tool" as const,
			source_id: row.id,
			call_id: row.call_id,
			at: row.at,
		};
		if (row.tool === "get_business_info") {
			const { topic } = args;
			return result.status === "unknown" && typeof topic === "string"
				? [
						{
							...base,
							kind: "fact",
							key: topic.slice(0, 64),
							label: topic.slice(0, 64),
						},
					]
				: [];
		}
		const products = record(result.data).products;
		const work =
			typeof args.query === "string" ? workOf(args.query) : undefined;
		return Array.isArray(products) &&
			products.length === 0 &&
			work !== undefined
			? [{ ...base, kind: "product", ...work }]
			: [];
	});
}

async function leadHits(deps: ServiceDeps, since: Date): Promise<Hit[]> {
	const services = getBusinessInfo(deps.config, "services");
	const area = getBusinessInfo(deps.config, "service_area");
	if (services.status === "unknown" && area.status === "unknown") return [];
	const rows = await deps.db
		.select({
			id: leads.id,
			call_id: leads.callId,
			job: leads.jobType,
			place: leads.locationText,
			at: leads.createdAt,
		})
		.from(leads)
		.where(
			and(
				eq(leads.kind, "construction"),
				isNotNull(leads.callId),
				gte(leads.createdAt, since),
			),
		)
		.orderBy(desc(leads.createdAt))
		.limit(BATCH);
	return rows.flatMap((row): Hit[] => {
		const base = { source_id: row.id, call_id: row.call_id, at: row.at };
		const out: Hit[] = [];
		const work = row.job === null ? undefined : workOf(row.job);
		if (
			services.status === "known" &&
			work !== undefined &&
			!servesWork(services.answer, work.label)
		)
			out.push({
				...base,
				source_kind: "lead_service",
				kind: "service",
				...work,
			});
		const place = row.place === null ? undefined : placeOf(row.place);
		if (
			area.status === "known" &&
			place !== undefined &&
			!servesPlace(area.answer, place.label)
		)
			out.push({ ...base, source_kind: "lead_area", kind: "area", ...place });
		return out;
	});
}

/** Reads what is new. Answers how many hits were added. */
export async function harvestUnanswered(deps: ServiceDeps): Promise<number> {
	const since = new Date(deps.clock.now().getTime() - DAYS * DAY_MS);
	const hits = [
		...(await toolHits(deps, since)),
		...(await leadHits(deps, since)),
	];
	let added = 0;
	for (const hit of hits) if (await addHit(deps, hit)) added++;
	return added;
}

function addHit(deps: ServiceDeps, hit: Hit): Promise<boolean> {
	return inTransaction(deps, async (tx, txDeps) => {
		const [known] = await tx
			.select({ id: unansweredHits.sourceId })
			.from(unansweredHits)
			.where(
				and(
					eq(unansweredHits.sourceKind, hit.source_kind),
					eq(unansweredHits.sourceId, hit.source_id),
				),
			);
		if (known !== undefined) return false;
		const [question] = await tx
			.insert(unansweredQuestions)
			.values({
				id: txDeps.ids.uuid(),
				kind: hit.kind,
				dedupeKey: hit.key,
				label: hit.label,
				firstAt: hit.at,
				lastAt: hit.at,
			})
			.onConflictDoUpdate({
				target: [unansweredQuestions.kind, unansweredQuestions.dedupeKey],
				set: {
					firstAt: sql`least(${unansweredQuestions.firstAt}, excluded.first_at)`,
					lastAt: sql`greatest(${unansweredQuestions.lastAt}, excluded.last_at)`,
				},
			})
			.returning({ id: unansweredQuestions.id });
		if (question === undefined) return false;
		const rows = await tx
			.insert(unansweredHits)
			.values({
				sourceKind: hit.source_kind,
				sourceId: hit.source_id,
				questionId: question.id,
				callId: hit.call_id,
				at: hit.at,
			})
			.onConflictDoNothing()
			.returning({ id: unansweredHits.sourceId });
		return rows.length > 0;
	});
}

export interface UnansweredRow {
	readonly id: string;
	readonly kind: string;
	readonly label: string;
	readonly state: string;
	readonly count: number;
	readonly first_at: Date;
	readonly last_at: Date;
	readonly example_call_id: string | null;
	readonly proposal_id: string | null;
}

/** The open questions, most asked first. */
export async function listUnanswered(
	deps: ServiceDeps,
	limit = 50,
): Promise<UnansweredRow[]> {
	const rows = await deps.db
		.select({
			id: unansweredQuestions.id,
			kind: unansweredQuestions.kind,
			label: unansweredQuestions.label,
			state: unansweredQuestions.state,
			first_at: unansweredQuestions.firstAt,
			last_at: unansweredQuestions.lastAt,
			proposal_id: unansweredQuestions.proposalId,
			count: count(unansweredHits.sourceId),
			example_call_id: sql<
				string | null
			>`(array_agg(${unansweredHits.callId} order by ${unansweredHits.at} desc) filter (where ${unansweredHits.callId} is not null))[1]`,
		})
		.from(unansweredQuestions)
		.leftJoin(
			unansweredHits,
			eq(unansweredHits.questionId, unansweredQuestions.id),
		)
		.where(
			and(
				eq(unansweredQuestions.state, "open"),
				sql`${unansweredQuestions.label} not in (${DELETED}, ${EXPIRED})`,
			),
		)
		.groupBy(unansweredQuestions.id)
		.orderBy(
			desc(count(unansweredHits.sourceId)),
			desc(unansweredQuestions.lastAt),
		)
		.limit(limit);
	return rows;
}
