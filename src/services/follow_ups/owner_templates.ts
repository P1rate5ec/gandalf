import { and, desc, eq } from "drizzle-orm";
import { messageTemplates } from "../../db/schema.js";
import {
	isTemplateTrigger,
	templateProblems,
} from "../../domain/automations/run/templates.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";
import {
	auditOwner,
	done,
	OWNER,
	type OwnerResult,
	refuse,
} from "./owner_common.js";

/** Message wording (E-03): a draft is free to write; only an approved one is ever sent. */

export async function createTemplateDraft(
	deps: ServiceDeps,
	input: { trigger_id: string; channel: string; body: string },
): Promise<OwnerResult<{ template_id: string; version: number }>> {
	const { trigger_id, channel } = input;
	const body = input.body.trim();
	if (!isTemplateTrigger(trigger_id))
		return refuse("not_found", "There is no follow-up of that name.");
	if (channel !== "sms" && channel !== "email")
		return refuse("invalid_input", "The channel is sms or email.");
	const problems = templateProblems(trigger_id, body);
	if (problems.length > 0)
		return refuse("invalid_input", `The wording has: ${problems.join(", ")}.`);
	return inTransaction(deps, async (tx, txDeps) => {
		const [last] = await tx
			.select({ version: messageTemplates.version })
			.from(messageTemplates)
			.where(
				and(
					eq(messageTemplates.triggerId, trigger_id),
					eq(messageTemplates.channel, channel),
				),
			)
			.orderBy(desc(messageTemplates.version))
			.limit(1);
		const template_id = txDeps.ids.uuid();
		const version = (last?.version ?? 0) + 1;
		await tx.insert(messageTemplates).values({
			id: template_id,
			triggerId: trigger_id,
			channel,
			version,
			body,
			createdAt: deps.clock.now(),
		});
		await auditOwner(
			tx,
			deps,
			"follow_up_template_drafted",
			"template",
			template_id,
			{ trigger_id, channel, version },
		);
		return done({ template_id, version });
	});
}

/** Approving one version retires the one approved before it. */
export async function approveTemplate(
	deps: ServiceDeps,
	input: { template_id: string },
): Promise<OwnerResult<{ template_id: string }>> {
	if (!isUuid(input.template_id))
		return refuse("not_found", "There is no such template.");
	const now = deps.clock.now();
	return inTransaction(deps, async (tx) => {
		const [template] = await tx
			.select()
			.from(messageTemplates)
			.where(eq(messageTemplates.id, input.template_id))
			.for("update");
		if (template === undefined)
			return refuse("not_found", "There is no such template.");
		if (template.status !== "draft")
			return refuse("invalid_transition", "Only a draft can be approved.");
		/* Checked again: the rules may be stricter than when it was drafted. */
		if (templateProblems(template.triggerId, template.body).length > 0)
			return refuse("invalid_input", "The wording no longer passes the rules.");
		await tx
			.update(messageTemplates)
			.set({ status: "retired" })
			.where(
				and(
					eq(messageTemplates.triggerId, template.triggerId),
					eq(messageTemplates.channel, template.channel),
					eq(messageTemplates.status, "approved"),
				),
			);
		await tx
			.update(messageTemplates)
			.set({ status: "approved", approvedBy: OWNER, approvedAt: now })
			.where(eq(messageTemplates.id, template.id));
		await auditOwner(
			tx,
			deps,
			"follow_up_template_approved",
			"template",
			template.id,
			{
				trigger_id: template.triggerId,
				channel: template.channel,
				version: template.version,
			},
		);
		return done({ template_id: template.id });
	});
}
