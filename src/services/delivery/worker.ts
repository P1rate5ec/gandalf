import type { DeliverySender } from "../../adapters/messaging/port.js";
import type { DeliverySource } from "../../db/schema.js";
import { type ServiceDeps, ServiceError } from "../deps.js";
import { begin, finish, type Load, look, sweepExpired } from "./ledger.js";
import type { Candidate, DeliverySettings } from "./settings.js";
import { alertCandidates, loadAlert } from "./source_alert.js";
import { callNoteCandidates, loadCallNote } from "./source_call_note.js";
import { followUpCandidates, loadFollowUp } from "./source_follow_up.js";
import { loadOutbound, outboundCandidates } from "./source_outbound.js";

/*
 * One pass of `pnpm deliver`: what is waiting, judged one by one at the moment of sending, and
 * sent. Safe to run twice at once and safe to kill at any point.
 */

export interface DeliveryPorts {
	readonly sender: DeliverySender;
	readonly log?: (event: string, fields: Record<string, unknown>) => void;
}

export interface PassReport {
	sent: number;
	retry: number;
	failed: number;
	unknown: number;
	/** Leases that had run out when the pass began. */
	expired: number;
	errors: number;
	/** The provider refused the key: nothing more was tried. */
	stopped: boolean;
	held: Record<string, number>;
	blocked: Record<string, number>;
}

export interface DryRunLine {
	readonly source: Candidate["source"];
	readonly source_id: string;
	readonly would: "send" | "hold" | "block";
	readonly reason: string | null;
}

export async function candidates(
	deps: ServiceDeps,
	settings: DeliverySettings,
	onSourceError?: (source: DeliverySource) => void,
): Promise<Candidate[]> {
	const now = deps.clock.now();
	// Emergencies first, the notes of calls last.
	return [
		...(await alertCandidates(deps, settings, now)),
		...(await outboundCandidates(deps, settings, now)),
		...(await followUpCandidates(deps, settings, now)),
		// Its failure is its own: nothing above waits for a note.
		...(await callNoteCandidates(deps, settings, now).catch(() => {
			onSourceError?.("call_note");
			return [];
		})),
	];
}

export const loader =
	(settings: DeliverySettings, log?: DeliveryPorts["log"]): Load =>
	async (ctx, candidate) => {
		switch (candidate.source) {
			case "owner_alert":
				return loadAlert(ctx.deps, settings, candidate, log);
			case "outbound_message":
				return loadOutbound(ctx, settings, candidate);
			case "follow_up":
				return loadFollowUp(ctx, settings, candidate);
			case "call_note":
				return loadCallNote(ctx, settings, candidate);
			default:
				return undefined;
		}
	};

const isOn = (settings: DeliverySettings): boolean =>
	settings.owner_alerts ||
	settings.outbound_messages ||
	settings.follow_ups ||
	settings.call_notes;

export async function runPass(
	deps: ServiceDeps,
	settings: DeliverySettings,
	ports: DeliveryPorts,
): Promise<PassReport> {
	const report: PassReport = {
		sent: 0,
		retry: 0,
		failed: 0,
		unknown: 0,
		expired: await sweepExpired(deps),
		errors: 0,
		stopped: false,
		held: {},
		blocked: {},
	};
	if (!isOn(settings)) return report;
	const load = loader(settings, ports.log);
	const failed = (source: DeliverySource) => {
		report.errors++;
		ports.log?.("delivery_error", { source });
	};
	for (const candidate of await candidates(deps, settings, failed)) {
		try {
			const started = await begin(deps, candidate, load);
			if (started.kind === "taken") continue;
			if (started.kind === "refused") {
				const { verdict } = started;
				if (verdict.kind === "send") continue;
				const tally = verdict.kind === "hold" ? report.held : report.blocked;
				tally[verdict.reason] = (tally[verdict.reason] ?? 0) + 1;
				continue;
			}
			const { begun } = started;
			const { channel, address, body, subject } = begun.loaded;
			const answer = await ports.sender.send({
				channel,
				to: address,
				body,
				...(subject === undefined || channel !== "email" ? {} : { subject }),
				idempotency_key: begun.id,
			});
			report[await finish(deps, candidate, begun, answer)]++;
			if (!answer.ok && answer.error.code === "not_configured") {
				report.stopped = true;
				break;
			}
		} catch {
			// The row, if it was written, keeps its lease and becomes unknown when that runs out.
			failed(candidate.source);
		}
	}
	return report;
}

/** What a pass would do now. Writes nothing and sends nothing. */
export async function dryRun(
	deps: ServiceDeps,
	settings: DeliverySettings,
): Promise<DryRunLine[]> {
	const load = loader(settings);
	const lines: DryRunLine[] = [];
	// A list with a source missing would say that nothing of it waits.
	const failed = (source: DeliverySource) => {
		throw new ServiceError("dryRun", `the source ${source} cannot be read`);
	};
	for (const candidate of await candidates(deps, settings, failed)) {
		const verdict = await look(deps, candidate, load);
		if (verdict === "taken") continue;
		lines.push({
			source: candidate.source,
			source_id: candidate.source_id,
			would: verdict.kind,
			reason: verdict.kind === "send" ? null : verdict.reason,
		});
	}
	return lines;
}
