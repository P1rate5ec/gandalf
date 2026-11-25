import type { Clock } from "../../adapters/clock/port.js";
import type { IdGenerator } from "../../adapters/ids/port.js";
import type { LeadSpool, SpoolRecord } from "../../adapters/spool/port.js";
import { CardDigitTrail } from "../../domain/safety/card_stream.js";
import { maskDigitRuns, redactCardNumbers } from "../../domain/safety/index.js";
import { callerIdOrNull } from "../../services/caller_id.js";
import type { SaidTurn } from "./relay_call.js";

/** What the carrier server is configured with. Every switch is off unless it says on. */
export interface CarrierSettings {
	/** The public https origin the carrier calls, with no path: `https://phone.example.com`. */
	readonly public_url: string;
	readonly account_id: string;
	/** The business number calls and texts arrive at, E.164. */
	readonly phone_number: string;
	readonly whatsapp_number?: string | undefined;
	readonly voice: boolean;
	readonly texts: boolean;
	readonly voicemail: boolean;
	readonly language: string;
	readonly tts_provider?: string | undefined;
	readonly tts_voice?: string | undefined;
	readonly transfer_number?: string | undefined;
	readonly fallback_message?: string | undefined;
	readonly max_calls: number;
	readonly silence_ms: number;
}

export const TRANSFER_RING_SECONDS = 25;
export const VOICEMAIL_SECONDS = 120;

const DANGER =
	"If someone is in danger, hang up and call your local emergency number.";

/** What a caller hears when the receptionist cannot be reached. Fixed words, no promise of a time. */
export function fallbackMessage(
	settings: CarrierSettings,
	caller_known: boolean,
): string {
	const first =
		settings.fallback_message ??
		(caller_known
			? `Thank you for calling. We can't take your call right now, but we have your number and someone will call you back. ${DANGER}`
			: `Thank you for calling. We can't take your call right now. Please call again a little later. ${DANGER}`);
	return settings.voicemail
		? `${first} You can leave your name, your number and a short message after the tone.`
		: first;
}

export interface LeadDeps {
	readonly spool: LeadSpool;
	readonly clock: Clock;
	readonly ids: IdGenerator;
	log(event: string, fields?: Record<string, unknown>): void;
}

/** What was said without card numbers, one given over several turns included (D-082). */
function withoutCardsAcross(said: readonly SaidTurn[]): SaidTurn[] {
	const trail = new CardDigitTrail();
	const turns = said.map(({ role, text }) => ({
		role,
		text: redactCardNumbers(text).text,
	}));
	let card = false;
	turns.forEach((turn, index) => {
		if (turn.role !== "caller") return;
		const { text, burned, redactions } = trail.push(index, turn.text);
		turn.text = text;
		for (const { seq, text: without } of burned) {
			const earlier = turns[seq];
			if (earlier !== undefined) earlier.text = without;
		}
		card ||= redactions > 0;
	});
	// A card was found: what the receptionist read back of it goes too.
	return turns.map((turn) =>
		card && turn.role === "assistant"
			? { ...turn, text: maskDigitRuns(turn.text).text }
			: turn,
	);
}

/**
 * Invariant 7: whoever the brain could not take is written to this server's own spool (replayed
 * with `pnpm spool:replay --dir <directory>`), card numbers removed. True when it is on disk.
 */
export async function keepLead(
	deps: LeadDeps,
	lead: {
		readonly provider_call_id: string;
		readonly provider?: string;
		readonly from: string | null;
		readonly to: string | null;
		readonly reason: string;
		readonly need?: string;
		readonly said?: readonly SaidTurn[];
	},
): Promise<boolean> {
	const clean = (text: string): string => redactCardNumbers(text).text;
	const record: SpoolRecord = {
		spool_id: deps.ids.uuid(),
		recorded_at: deps.clock.now().toISOString(),
		call: {
			provider: lead.provider ?? "twilio",
			provider_call_id: lead.provider_call_id,
			from_e164: callerIdOrNull(lead.from),
			to_e164: callerIdOrNull(lead.to),
		},
		captured: lead.need === undefined ? {} : { need_summary: clean(lead.need) },
		turns: withoutCardsAcross(lead.said ?? []),
		reason: lead.reason,
	};
	try {
		await deps.spool.append(record);
		deps.log("lead_spooled", { reason: lead.reason });
		return true;
	} catch {
		deps.log("lead_spool_failed", { reason: lead.reason });
		return false;
	}
}
