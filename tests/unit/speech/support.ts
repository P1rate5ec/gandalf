import {
	EXAMPLE_CURRENCIES,
	renderForSpeech,
	resolveSpeechOptions,
	type SpeechOptionsInput,
	type SpeechRendering,
} from "../../../src/domain/speech/index.js";

/** Options a configured business would supply: named currencies and resolved symbols. */
export const CONFIGURED: SpeechOptionsInput = {
	currencies: EXAMPLE_CURRENCIES,
	currencySymbols: {
		$: "USD",
		"€": "EUR",
		"£": "GBP",
		"¥": "JPY",
		TT$: "TTD",
	},
};

export function render(
	text: string,
	overrides: SpeechOptionsInput = {},
): SpeechRendering {
	return renderForSpeech(
		text,
		resolveSpeechOptions({ ...CONFIGURED, ...overrides }),
	);
}

export function say(text: string, overrides: SpeechOptionsInput = {}): string {
	return render(text, overrides).spoken;
}

export function noteKinds(
	text: string,
	overrides: SpeechOptionsInput = {},
): string[] {
	return render(text, overrides).notes.map((note) => note.kind);
}

/** A small seeded generator (mulberry32): the same seed gives the same sequence everywhere. */
export function seeded(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
