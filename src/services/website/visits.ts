import { formatSlotForSpeech } from "../../domain/scheduling/index.js";
import { err, ok, type Result } from "../../domain/shared/result.js";
import {
	cancelAppointment,
	rescheduleAppointment,
} from "../appointment_changes.js";
import { endCall, startCall } from "../calls.js";
import { saveUnverifiedCallerDetails } from "../contacts.js";
import type { ServiceDeps } from "../deps.js";
import { upsertTaskForCall } from "../tasks.js";
import { type FoundVisit, findVisitByNumber } from "../visit_number.js";
import {
	callerDetailsOf,
	fileOnce,
	type VisitorDetails,
	withoutCards,
} from "./submissions.js";

/*
 * Moving and cancelling a visit on the website. The visit number is the proof, as on a call, and
 * the wrong tries are counted as on a call: three per visitor and thirty a day over everybody,
 * after which the answer is the same for a right number and a wrong one.
 */

export type VisitAnswer = Result<FoundVisit, { code: "not_matched" }>;

export interface VisitChange {
	/** The visitor's own row; their wrong tries are counted on it. */
	readonly visitor_key: string;
	readonly visit_number: string;
}

async function visitRow(deps: ServiceDeps, key: string): Promise<string> {
	const { call, created } = await startCall(deps, {
		provider: "web_visit",
		provider_call_id: key,
		from_e164: null,
		to_e164: null,
		is_simulated: false,
	});
	if (created) await endCall(deps, call.id, "assistant_hangup");
	return call.id;
}

export function changesAreSelfService(deps: ServiceDeps): boolean {
	const { scheduling } = deps.config;
	return (
		scheduling.enabled && scheduling.self_service_changes === "visit_number"
	);
}

async function look(
	deps: ServiceDeps,
	change: VisitChange,
): Promise<{ call_id: string; found: VisitAnswer }> {
	const call_id = await visitRow(deps, change.visitor_key);
	const lookup = await findVisitByNumber(deps, {
		call_id,
		visit_number: change.visit_number,
	});
	return {
		call_id,
		found:
			lookup.status === "found"
				? ok(lookup.visit)
				: err({ code: "not_matched" as const }),
	};
}

export async function findVisit(
	deps: ServiceDeps,
	change: VisitChange,
): Promise<VisitAnswer> {
	if (!changesAreSelfService(deps)) return err({ code: "not_matched" });
	return (await look(deps, change)).found;
}

export type ChangeRefused = {
	code: "not_matched" | "slot_taken" | "not_bookable" | "scheduling_disabled";
};

export async function moveVisit(
	deps: ServiceDeps,
	change: VisitChange & { readonly new_starts_at: Date },
): Promise<Result<{ label: string }, ChangeRefused>> {
	if (!changesAreSelfService(deps)) return err({ code: "not_matched" });
	const { call_id, found } = await look(deps, change);
	if (!found.ok) return found;
	const moved = await rescheduleAppointment(deps, {
		call_id,
		appointment_id: found.value.id,
		proof: { kind: "visit_number", visit_number: change.visit_number },
		new_starts_at: change.new_starts_at,
	});
	if (!moved.ok)
		return err({
			code:
				moved.error.code === "not_your_appointment"
					? "not_matched"
					: moved.error.code,
		});
	if (moved.value.status !== "rescheduled") return err({ code: "not_matched" });
	return ok({
		label: formatSlotForSpeech(
			moved.value,
			deps.config.locale.timezone ?? "UTC",
			deps.clock.now(),
		),
	});
}

export async function cancelVisit(
	deps: ServiceDeps,
	change: VisitChange,
): Promise<Result<true, ChangeRefused>> {
	if (!changesAreSelfService(deps)) return err({ code: "not_matched" });
	const { call_id, found } = await look(deps, change);
	if (!found.ok) return found;
	const done = await cancelAppointment(deps, {
		call_id,
		appointment_id: found.value.id,
		proof: { kind: "visit_number", visit_number: change.visit_number },
	});
	return done.ok && done.value.status === "cancelled"
		? ok(true)
		: err({ code: "not_matched" });
}

/** A change nobody can make here: one task, with what the visitor says about themselves. */
export async function askToChangeVisit(
	deps: ServiceDeps,
	input: VisitorDetails & {
		readonly submission_key: string;
		readonly message: string;
	},
): Promise<void> {
	await fileOnce(
		deps,
		{ provider: "web_visit", submission_key: input.submission_key },
		async (_tx, txDeps, call_id) => {
			const saved = await saveUnverifiedCallerDetails(
				txDeps,
				call_id,
				callerDetailsOf(input),
			);
			await upsertTaskForCall(txDeps, call_id, {
				kind: "appointment_change_notice",
				title: "Visit change asked for on the website",
				body: [
					`In their words: ${withoutCards(input.message)}`,
					"Nothing was changed, and who they are was not checked.",
				].join("\n"),
				actor: "system",
			});
			return { kind: "change_request", contact_id: saved?.contact_id };
		},
	);
}
