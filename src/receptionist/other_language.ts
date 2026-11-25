import { normalizePhone } from "../domain/contact/index.js";
import { detectOtherLanguage, languageName } from "../domain/speech/index.js";
import { saveUnverifiedCallerDetails } from "../services/contacts.js";
import { upsertTaskForCall } from "../services/intake.js";
import { hangUp } from "./fallback_flow.js";
import { EVENTS, LINES } from "./lines.js";
import type { SessionCore, TurnState } from "./session_core.js";
import type { OutputEvent } from "./types.js";

// L-16: a caller who certainly needs another language is handed to a person by code: a callback
// task, a line in English, and the number by keypad when the phone system gave none. The model is
// not asked, and nothing is guessed: a language is named only when the caller named it.

const MIN_PHONE_DIGITS = 7;
const MAX_PHONE_DIGITS = 15;

function cannotHelpLine(core: SessionCore): string {
	const onlyEnglish = core.services.config.locale.languages.every((l) =>
		/^en\b/i.test(l),
	);
	return onlyEnglish ? LINES.only_english : LINES.not_that_language;
}

/** Takes the turn when the words are certainly another language; false leaves it alone. */
export async function* handOffOtherLanguage(
	core: SessionCore,
	turn: TurnState,
	text: string,
): AsyncGenerator<OutputEvent, boolean> {
	const found = detectOtherLanguage(
		text,
		core.services.config.locale.languages,
	);
	if (found === undefined) return false;
	const again = core.otherLanguage;
	core.otherLanguage = true;
	core.history.addCaller(text);
	await upsertTaskForCall(core.services, core.callId, {
		kind: "callback",
		title: "Callback: the caller needs another language",
		body: `${
			found.asked === undefined
				? "The caller did not speak a language this line handles; which language is not known."
				: `The caller asked for ${languageName(found.asked)}.`
		} Read the call record and call back with someone who can help.`,
		match: "kind_and_title",
		actor: "system",
	});
	await core.audit("other_language", { asked: found.asked ?? null });
	core.history.addEvent(EVENTS.other_language);
	const cannot = cannotHelpLine(core);
	const known = core.callerId !== null || core.otherLanguageNumberTaken;
	if (known) {
		yield* core.speakCode(turn, [cannot, LINES.team_will_call]);
		if (again) {
			yield* core.speakCode(turn, [LINES.goodbye]);
			hangUp(core, turn);
		}
		return true;
	}
	if (again) {
		yield* core.speakCode(turn, [cannot, LINES.goodbye]);
		hangUp(core, turn);
		return true;
	}
	core.otherLanguageNumberAsked = true;
	yield* core.speakCode(turn, [
		cannot,
		core.isText ? LINES.send_number : LINES.key_in_number,
	]);
	if (!core.isText)
		turn.actions.push({
			kind: "collect_dtmf",
			terminator: "#",
			max_digits: MAX_PHONE_DIGITS,
		});
	return true;
}

/** The number keyed in after the hand-off: kept unverified, then a call back may be promised. */
export async function* takeOtherLanguageNumber(
	core: SessionCore,
	turn: TurnState,
	entry: string,
): AsyncGenerator<OutputEvent, boolean> {
	if (!core.otherLanguageNumberAsked) return false;
	const digits = entry.replace(/[^0-9]/g, "");
	if (digits.length < MIN_PHONE_DIGITS || digits.length > MAX_PHONE_DIGITS)
		return false;
	core.otherLanguageNumberAsked = false;
	core.otherLanguageNumberTaken = true;
	const phone = normalizePhone(
		digits,
		core.services.config.locale.default_country ?? null,
	);
	await saveUnverifiedCallerDetails(
		core.services,
		core.callId,
		phone.ok ? { phone_e164: phone.value.e164 } : { phone_raw: digits },
	);
	core.history.addEvent(EVENTS.keypad(digits, "taken as the number to call"));
	yield* core.speakCode(turn, [
		"Thank you.",
		LINES.team_will_call_now,
		LINES.goodbye,
	]);
	hangUp(core, turn);
	return true;
}
