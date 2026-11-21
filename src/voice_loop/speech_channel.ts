import { createSeededRandom, type SeededRandom } from "./seeded_random.js";

/**
 * A deterministic stand-in for the speech-recognition channel: caller text goes in, and comes
 * out changed the way recognisers change digits and spelled letters. It exists so that digit
 * errors can be counted, and the receptionist's read-back shown to catch them, before any
 * speech vendor exists. It is a pure function of the text, the seed and the kinds asked for;
 * the seed and every change made are in the result.
 *
 * It models five well-known confusions and nothing else. It is not a model of any vendor's
 * error rate, of noise or of accents: how often a real recogniser makes each mistake is
 * exactly what the bake-off measures (docs/decisions/0001-voice-stack.md).
 */
export const DISTORTION_KINDS = [
	/** One digit is lost: "416 555 0123" becomes "416 555 123". */
	"drop_digit",
	/** One digit is heard twice: "416" becomes "4116". */
	"double_digit",
	/** A zero comes back as the word "oh"; the words "zero" and "oh" swap. */
	"zero_as_oh",
	/** "fifteen" and "fifty" swap (thirteen to nineteen, as words or as 13 to 19 and 30 to 90). */
	"teen_ty",
	/** A spelled letter becomes one that sounds like it: "M" and "N", "B" and "D". */
	"homophone_letter",
] as const;
export type DistortionKind = (typeof DISTORTION_KINDS)[number];

export interface AppliedDistortion {
	readonly kind: DistortionKind;
	/** Where it was applied: the character offset in the text as it stood before this change. */
	readonly index: number;
	readonly from: string;
	readonly to: string;
}

export interface ChannelResult {
	readonly text: string;
	readonly seed: number;
	readonly applied: readonly AppliedDistortion[];
	/** Kinds asked for that had nowhere to apply in this text. */
	readonly skipped: readonly DistortionKind[];
}

/** One place a distortion can apply: `text[index, index + from.length)` becomes `to`. */
interface Site {
	readonly index: number;
	readonly from: string;
	readonly to: (random: SeededRandom) => string;
	/** Also removes one neighbouring space (a digit spoken on its own that is lost). */
	readonly swallowSpace?: boolean;
}

const TEENS = [
	"thirteen",
	"fourteen",
	"fifteen",
	"sixteen",
	"seventeen",
	"eighteen",
	"nineteen",
];
const TENS = [
	"thirty",
	"forty",
	"fifty",
	"sixty",
	"seventy",
	"eighty",
	"ninety",
];
/**
 * How the caller's region says the last letter: "zee" rhymes with B, C and D and is mistaken
 * for them; "zed" (Canada, Britain and others) is not.
 */
export type LetterZ = "zee" | "zed";
export const DEFAULT_LETTER_Z: LetterZ = "zee";

/** Letters that are mistaken for each other when a name is spelled aloud ("zee" for Z). */
const LETTER_GROUPS = ["BCDEGPTVZ", "MN", "FSX", "AJK", "IY", "QU"];
const groupsFor = (letter_z: LetterZ): readonly string[] =>
	letter_z === "zee"
		? LETTER_GROUPS
		: LETTER_GROUPS.map((group) => group.replace("Z", ""));

/** Whitespace-separated tokens: the leading letters and digits, then any trailing punctuation. */
function* tokens(text: string): Generator<{ index: number; core: string }> {
	for (const match of text.matchAll(/\S+/g)) {
		const core = /^[A-Za-z0-9]+/.exec(match[0])?.[0];
		if (core !== undefined) yield { index: match.index, core };
	}
}

const isSpace = (char: string | undefined): boolean =>
	char === undefined || /\s/.test(char);

/** `word` in the letter case of `like`: all capitals, a leading capital, or lower case. */
function cased(word: string, like: string): string {
	const lower = word.toLowerCase();
	if (like.length > 1 && like === like.toUpperCase())
		return lower.toUpperCase();
	const first = like.charAt(0);
	if (first !== first.toLowerCase())
		return `${lower.charAt(0).toUpperCase()}${lower.slice(1)}`;
	return lower;
}

function digitSites(text: string, kind: "drop_digit" | "double_digit"): Site[] {
	const sites: Site[] = [];
	for (const match of text.matchAll(/[0-9]/g)) {
		const index = match.index;
		const digit = match[0];
		const alone = isSpace(text[index - 1]) && isSpace(text[index + 1]);
		sites.push(
			kind === "drop_digit"
				? { index, from: digit, to: () => "", swallowSpace: alone }
				: {
						index,
						from: digit,
						to: () => `${digit}${alone ? " " : ""}${digit}`,
					},
		);
	}
	return sites;
}

function zeroSites(text: string): Site[] {
	const sites: Site[] = [];
	for (const match of text.matchAll(/0/g)) {
		const index = match.index;
		const before = isSpace(text[index - 1]) ? "" : " ";
		const after = /^[0-9A-Za-z]/.test(text.slice(index + 1)) ? " " : "";
		sites.push({ index, from: "0", to: () => `${before}oh${after}` });
	}
	for (const { index, core } of tokens(text)) {
		const word = core.toLowerCase();
		if (word === "zero" || word === "oh")
			sites.push({
				index,
				from: core,
				to: () => cased(word === "zero" ? "oh" : "zero", core),
			});
	}
	return sites.sort((a, b) => a.index - b.index);
}

function teenTySites(text: string): Site[] {
	const sites: Site[] = [];
	for (const { index, core } of tokens(text)) {
		const word = core.toLowerCase();
		const teen = TEENS.indexOf(word);
		const ten = TENS.indexOf(word);
		let to: string | undefined;
		if (teen !== -1) to = cased(TENS[teen] as string, core);
		else if (ten !== -1) to = cased(TEENS[ten] as string, core);
		else if (/^1[3-9]$/.test(core)) to = `${core[1]}0`;
		else if (/^[3-9]0$/.test(core)) to = `1${core[0]}`;
		if (to !== undefined) {
			const fixed = to;
			sites.push({ index, from: core, to: () => fixed });
		}
	}
	return sites;
}

function letterSites(text: string, letter_z: LetterZ): Site[] {
	const groups = groupsFor(letter_z);
	const all = [...tokens(text)];
	const isLetter = (i: number): boolean =>
		/^[A-Za-z]$/.test(all[i]?.core ?? "");
	const sites: Site[] = [];
	all.forEach(({ index, core }, i) => {
		if (!isLetter(i)) return;
		const upper = core.toUpperCase();
		const group = groups.find((g) => g.includes(upper));
		if (group === undefined) return;
		// "a" and "I" on their own are words; beside another single letter they are spelling.
		const isWord =
			/^(a|A|I)$/.test(core) && !isLetter(i - 1) && !isLetter(i + 1);
		if (isWord) return;
		const others = [...group].filter((letter) => letter !== upper);
		sites.push({
			index,
			from: core,
			to: (random) => cased(random.pick(others), core),
		});
	});
	return sites;
}

function sitesOf(
	text: string,
	kind: DistortionKind,
	letter_z: LetterZ,
): Site[] {
	switch (kind) {
		case "drop_digit":
		case "double_digit":
			return digitSites(text, kind);
		case "zero_as_oh":
			return zeroSites(text);
		case "teen_ty":
			return teenTySites(text);
		case "homophone_letter":
			return letterSites(text, letter_z);
	}
}

function applySite(text: string, site: Site, to: string): string {
	let start = site.index;
	let end = site.index + site.from.length;
	if (site.swallowSpace === true) {
		// A lost stand-alone digit takes one neighbouring separator with it.
		if (end < text.length) end += 1;
		else if (start > 0) start -= 1;
	}
	return `${text.slice(0, start)}${to}${text.slice(end)}`;
}

/** Applies each kind once, in the order given, at a place chosen by the seed. */
export function distort(
	text: string,
	options: {
		readonly seed: number;
		readonly kinds: readonly DistortionKind[];
		/** How the caller says Z (default "zee"). */
		readonly letter_z?: LetterZ;
	},
): ChannelResult {
	const letter_z = options.letter_z ?? DEFAULT_LETTER_Z;
	const random = createSeededRandom(options.seed);
	const applied: AppliedDistortion[] = [];
	const skipped: DistortionKind[] = [];
	let current = text;
	for (const kind of options.kinds) {
		const sites = sitesOf(current, kind, letter_z);
		if (sites.length === 0) {
			skipped.push(kind);
			continue;
		}
		const site = random.pick(sites);
		const to = site.to(random);
		applied.push({ kind, index: site.index, from: site.from, to });
		current = applySite(current, site, to);
	}
	return { text: current, seed: options.seed, applied, skipped };
}
