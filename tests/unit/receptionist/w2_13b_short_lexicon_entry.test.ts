// Task 13b fix round 1, smaller item 1: Part L ignores an all-digit lexicon entry shorter than
// three digits, so a lexicon that contained "1" or "2" could never turn a confirmation key
// into an emergency. A three-digit entry still works. The lexicon is built the way the tests
// configure it (the reference lexicon, parsed by parseEmergencyLexicon) with one entry added,
// and given to the session in place of the default.
import { afterEach, describe, expect, test } from "vitest";
import { stringify } from "yaml";
import { say } from "../../../src/adapters/llm/scripted.js";
import {
	type EmergencyLexicon,
	parseEmergencyLexicon,
} from "../../../src/domain/safety/index.js";
import { awaitedCall } from "./confirmation_flow_support.js";
import { expectAwaited, press } from "./keypad_flow_support.js";
import { actionRow } from "./one_pending_support.js";
import {
	collect,
	type Harness,
	loadLexicon,
	openSession,
	said,
} from "./support.js";
import {
	coreOf,
	emergencyAudits,
	script,
	scriptAt,
	urgentTasks,
} from "./w2_13b_never_unscreened_support.js";

let h: Harness | undefined;
afterEach(async () => {
	await h?.close();
	h = undefined;
});

/** The reference lexicon with `entry` added, parsed as any lexicon is. */
function lexiconWith(entry: string): EmergencyLexicon {
	const base = loadLexicon();
	const parsed = parseEmergencyLexicon(
		stringify({
			version: 1,
			phrases: [...base.phrases, entry],
			exclusions: base.exclusions,
		}),
	);
	if (!parsed.ok) throw new Error(parsed.error.message);
	expect(parsed.value.phrases).toContain(entry);
	return parsed.value;
}

/** The session screens with `lexicon` from here on. */
function useLexicon(harness: Harness, lexicon: EmergencyLexicon): void {
	(coreOf(harness).deps as { lexicon: EmergencyLexicon }).lexicon = lexicon;
	expect(coreOf(harness).deps.lexicon).toBe(lexicon);
}

describe("a one- or two-digit lexicon entry is not a keyed emergency (Task 13b smaller item 1)", () => {
	test('a lexicon containing "1": keypad 1 on an awaited read-back still commits and is not an emergency', async () => {
		const call = await awaitedCall([{ events: say("Anything else?") }]);
		h = call.h;
		await expectAwaited(h, call.actionId);
		useLexicon(h, lexiconWith("1"));
		const spoken = said(await press(h, "1"));
		expect(spoken).not.toContain(script(h)[0]);
		expect((await actionRow(h, call.actionId)).status).toBe("confirmed");
		expect(await emergencyAudits(h)).toBe(0);
		expect(await urgentTasks(h)).toEqual([]);
	});

	test('a lexicon containing "12": keypad 12 reaches the model as before, no emergency', async () => {
		h = await openSession({ steps: [{ events: say("Okay.") }] });
		await collect(h.session.greet());
		useLexicon(h, lexiconWith("12"));
		const spoken = said(await press(h, "12"));
		expect(spoken).not.toContain(script(h)[0]);
		expect(h.scripted.requests).toHaveLength(1);
		expect(await emergencyAudits(h)).toBe(0);
	});

	test('control: a lexicon containing "999": keypad 999 is a keyed emergency, once', async () => {
		h = await openSession({ steps: [{ events: say("Okay.") }] });
		await collect(h.session.greet());
		useLexicon(h, lexiconWith("999"));
		scriptAt(h, said(await press(h, "999")));
		expect(h.scripted.requests).toHaveLength(0);
		expect(await emergencyAudits(h)).toBe(1);
		expect(await urgentTasks(h)).toHaveLength(1);
	});
});
