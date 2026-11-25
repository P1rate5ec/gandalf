import type { SpeakContext } from "../domain/owner_agent/speak_payload.js";
import {
	readSpokenDecision,
	speakRequest,
} from "../domain/owner_agent/spoken.js";
import type {
	HeardOutcome,
	OwnerVoice,
	SpokenRequest,
} from "../domain/owner_agent/surface.js";

/**
 * One spoken request at a time, for the signed-in owner's voice client. A request is bound to
 * its row and, for an approval, to the payload hash that was read out; it takes one utterance;
 * what is heard before the client says the speech ended is ignored; a yes is a whole utterance
 * from a closed list. It keeps no transcript and nothing across a restart: the owner is asked
 * again.
 */

/** How long a reply counts after the assistant stopped speaking. */
const LISTEN_MS = 60_000;

interface Current extends SpokenRequest {
	readonly payload_sha256: string | undefined;
	listening_since: number | undefined;
}

export interface VoiceDeskOptions {
	now(): number;
	newId(): string;
	approvals(): Promise<
		readonly {
			id: string;
			run_id: string;
			action: string;
			summary: string;
			payload_text: string;
			payload_sha256: string;
			created_at: Date;
			expires_at: Date;
		}[]
	>;
	questions(): Promise<
		readonly { id: string; runId: string; question: string; createdAt: Date }[]
	>;
	runTitle(run_id: string): Promise<string>;
	/** Who and what the payload's ids name, in the business's time and money. */
	context(payload_text: string): Promise<SpeakContext>;
	decide(input: {
		approval_id: string;
		shown_sha256: string;
		answer: "approve" | "decline";
	}): Promise<boolean>;
	answer(question_id: string, answer: string): Promise<boolean>;
}

export function createVoiceDesk(options: VoiceDeskOptions): OwnerVoice {
	let current: Current | undefined;
	return {
		async next() {
			const now = options.now();
			const approvals = (await options.approvals()).filter(
				(row) => row.expires_at.getTime() > now,
			);
			const questions = await options.questions();
			const approval = approvals[0];
			const question = questions[0];
			const request_id = options.newId();
			if (
				approval !== undefined &&
				(question === undefined || approval.created_at <= question.createdAt)
			)
				current = {
					request_id,
					kind: "approval",
					ref_id: approval.id,
					// Read from the row now, so what is said is what would run.
					speak: speakRequest(
						await options.runTitle(approval.run_id),
						approval,
						await options.context(approval.payload_text),
					),
					payload_sha256: approval.payload_sha256,
					listening_since: undefined,
				};
			else if (question !== undefined)
				current = {
					request_id,
					kind: "question",
					ref_id: question.id,
					speak: `${await options.runTitle(question.runId)} asks: ${question.question}`,
					payload_sha256: undefined,
					listening_since: undefined,
				};
			else current = undefined;
			return current === undefined
				? undefined
				: {
						request_id: current.request_id,
						kind: current.kind,
						ref_id: current.ref_id,
						speak: current.speak,
					};
		},

		spoken(request_id) {
			if (current === undefined || current.request_id !== request_id)
				return false;
			current.listening_since ??= options.now();
			return true;
		},

		async heard(request_id, utterance): Promise<HeardOutcome> {
			const asked = current;
			if (asked === undefined || asked.request_id !== request_id)
				return "stale";
			// Its own voice, or anything else playing, decides nothing.
			if (asked.listening_since === undefined) return "ignored";
			// One utterance per request, whatever it says.
			current = undefined;
			if (options.now() - asked.listening_since > LISTEN_MS) return "stale";
			if (asked.payload_sha256 === undefined)
				return (await options.answer(asked.ref_id, utterance))
					? "answered"
					: "not_decided";
			const said = readSpokenDecision(utterance);
			if (said === "unclear") return "unclear";
			const done = await options.decide({
				approval_id: asked.ref_id,
				shown_sha256: asked.payload_sha256,
				answer: said === "yes" ? "approve" : "decline",
			});
			if (!done) return "not_decided";
			return said === "yes" ? "approved" : "refused";
		},
	};
}
