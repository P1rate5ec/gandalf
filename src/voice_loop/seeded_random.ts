/**
 * A small deterministic generator (mulberry32): the same seed always gives the same sequence.
 *
 * This is the same generator as src/evals/seeded_random.ts, on purpose and not by import: the
 * import rules let only the evaluation command load src/evals (evals-only-from-eval-cli), and
 * this folder imports nothing outside itself (voice-loop-isolated). A unit test
 * (tests/unit/voice_loop/speech_channel.test.ts) holds the two to the same sequence.
 */
export interface SeededRandom {
	/** A number in [0, 1). */
	next(): number;
	pick<T>(items: readonly T[]): T;
}

export function createSeededRandom(seed: number): SeededRandom {
	let state = seed >>> 0;
	const next = (): number => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
	return {
		next,
		pick<T>(items: readonly T[]): T {
			if (items.length === 0) throw new Error("pick from an empty list");
			return items[Math.floor(next() * items.length)] as T;
		},
	};
}
