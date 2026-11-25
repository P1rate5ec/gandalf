import { desc, eq, inArray } from "drizzle-orm";
import { contacts, estimates, jobs } from "../../db/schema.js";
import { isUuid, type ServiceDeps } from "../deps.js";

/* Jobs as the office shows them. The job itself belongs to the follow-up engine's services. */

export interface JobRow {
	readonly id: string;
	readonly contact_id: string;
	readonly contact_name: string | null;
	readonly lead_id: string | null;
	readonly service_id: string | null;
	readonly status: string;
	/** The accepted estimate that opened it. */
	readonly estimate: {
		readonly id: string;
		readonly number: number;
		readonly title: string;
		readonly total_minor: number;
		readonly currency: string;
	} | null;
	readonly created_at: Date;
}

export async function listJobs(
	deps: ServiceDeps,
	id?: string,
): Promise<JobRow[]> {
	if (id !== undefined && !isUuid(id)) return [];
	const rows = await deps.db
		.select({ job: jobs, name: contacts.fullName })
		.from(jobs)
		.innerJoin(contacts, eq(contacts.id, jobs.contactId))
		.where(id === undefined ? undefined : eq(jobs.id, id))
		.orderBy(desc(jobs.createdAt), desc(jobs.id))
		.limit(200);
	const opened =
		rows.length === 0
			? []
			: await deps.db
					.select()
					.from(estimates)
					.where(
						inArray(
							estimates.jobId,
							rows.map((r) => r.job.id),
						),
					);
	return rows.map(({ job, name }) => {
		const from = opened.find((e) => e.jobId === job.id);
		return {
			id: job.id,
			contact_id: job.contactId,
			contact_name: name,
			lead_id: job.leadId,
			service_id: job.serviceId,
			status: job.status,
			estimate:
				from === undefined
					? null
					: {
							id: from.id,
							number: from.number,
							title: from.title,
							total_minor: from.totalMinor,
							currency: from.currency,
						},
			created_at: job.createdAt,
		};
	});
}

export const getJob = async (
	deps: ServiceDeps,
	id: string,
): Promise<JobRow | undefined> => (await listJobs(deps, id))[0];
