import { statesMoney } from "../automations/run/templates.js";
import { inVocabulary, STOPWORDS } from "./vocabulary.js";

/*
 * What one message says about how its writer writes, read by code from text that has already
 * been through stripPersonal (D-155). Nothing here is a model's guess, and nothing here keeps a
 * sentence: a greeting shape, a closing phrase, counts, and phrases of common words.
 */

export interface Features {
	/** "Hi {name}," or "Hey," as written; null when the message opens without one. */
	readonly greeting: string | null;
	/** "Thanks," or "Talk soon" as written, without a name after it; null when there is none. */
	readonly sign_off: string | null;
	readonly words: number;
	readonly emoji: number;
	readonly exclamations: number;
	/** Contractions and casual words ("hey", "no worries") against full forms and stiff words. */
	readonly casual: number;
	readonly formal: number;
	/** Two and three word phrases of common words, each once. */
	readonly phrases: readonly string[];
	/** The common, not trivial words used, each once. */
	readonly used: readonly string[];
}

const GREETING =
	/^\s*((?:hi|hello|hey|hiya|howdy|dear|morning|afternoon|evening|greetings|good (?:morning|afternoon|evening))(?:\s+(?:there|all|folks|everyone|team|\{name\}))?)\s*([,!.:-]|—)?/iu;

const CLOSINGS = [
	"thanks again",
	"thanks so much",
	"thank you so much",
	"thank you",
	"many thanks",
	"thanks",
	"thx",
	"ty",
	"cheers",
	"all the best",
	"best regards",
	"kind regards",
	"warm regards",
	"warmly",
	"regards",
	"best wishes",
	"best",
	"sincerely",
	"yours truly",
	"talk soon",
	"talk to you soon",
	"speak soon",
	"take care",
	"see you soon",
	"see you then",
	"have a good one",
	"have a great day",
	"have a good day",
];

const CLOSING = new RegExp(
	`(?:^|[.!?\\n\\p{Extended_Pictographic}]\\s*)((?:${CLOSINGS.map((c) => c.replace(/ /g, "\\s+")).join("|")}))\\s*([,!.]*)\\s*(?:-\\s*)?(?:\\{name\\}|\\p{Lu}[\\p{L}'-]*(?:\\s+\\p{Lu}[\\p{L}'-]*)?)?\\s*[.!]*\\s*$`,
	"iu",
);

const EMOJI = /\p{Extended_Pictographic}/gu;

const CASUAL_WORDS = new Set([
	"hey",
	"yeah",
	"yep",
	"nope",
	"cheers",
	"awesome",
	"cool",
	"thx",
	"gonna",
	"wanna",
	"folks",
	"guys",
	"ok",
	"okay",
	"no worries",
	"sounds good",
]);
const FORMAL_WORDS = new Set([
	"dear",
	"kindly",
	"regarding",
	"sincerely",
	"regards",
	"furthermore",
	"moreover",
	"hereby",
	"pursuant",
	"inconvenience",
	"assistance",
	"esteemed",
	"utilize",
	"utilise",
	"please find",
	"do not hesitate",
]);

/** Full forms a casual writer contracts. */
export const FULL_FORMS = [
	"do not",
	"does not",
	"did not",
	"is not",
	"are not",
	"was not",
	"were not",
	"will not",
	"cannot",
	"can not",
	"could not",
	"would not",
	"should not",
	"we will",
	"you will",
	"i will",
	"we are",
	"you are",
	"i am",
	"it is",
	"that is",
	"let us",
];

/** Lower case words of the text, as written ("{name}" and other placeholders are left out). */
export function tokens(text: string): string[] {
	return (
		text.replace(/\{[a-z]+\}/g, " ").match(/[\p{L}][\p{L}'’]*/gu) ?? []
	).map((w) => w.replace(/’/g, "'"));
}

/** The common words of the text, in lower case; every other word is dropped. */
export function plainWords(text: string): string[] {
	return tokens(text)
		.map((w) => w.toLowerCase())
		.filter(inVocabulary);
}

function countIn(text: string, words: ReadonlySet<string>): number {
	const lower = ` ${tokens(text)
		.map((w) => w.toLowerCase())
		.join(" ")} `;
	let n = 0;
	for (const w of words) {
		let at = lower.indexOf(` ${w} `);
		while (at >= 0) {
			n++;
			at = lower.indexOf(` ${w} `, at + 1);
		}
	}
	return n;
}

/** Phrases worth remembering: two or three common words, not only small words, no money word. */
export function phrasesOf(text: string): string[] {
	const out = new Set<string>();
	for (const sentence of text.split(/[.!?\n,;:()]+/)) {
		// A phrase never spans a placeholder or a word that is not common.
		const runs = sentence.split(/\{[a-z]+\}/);
		for (const run of runs) {
			const raw = tokens(run);
			let current: string[] = [];
			const flush = () => {
				for (let n = 2; n <= 3; n++)
					for (let i = 0; i + n <= current.length; i++) {
						const gram = current.slice(i, i + n);
						if (gram.every((w) => STOPWORDS.has(w))) continue;
						const phrase = gram.join(" ");
						if (!statesMoney(phrase)) out.add(phrase);
					}
				current = [];
			};
			for (const w of raw) {
				const lower = w.toLowerCase();
				if (inVocabulary(lower)) current.push(lower);
				else flush();
			}
			flush();
		}
	}
	return [...out].slice(0, 60);
}

function greetingOf(text: string): string | null {
	const m = GREETING.exec(text);
	if (m === null) return null;
	const words = (m[1] ?? "").replace(/\s+/g, " ").trim();
	const mark = m[2] ?? "";
	return `${words}${mark}`;
}

function signOffOf(text: string): string | null {
	const m = CLOSING.exec(text.trimEnd());
	if (m === null) return null;
	const words = (m[1] ?? "").replace(/\s+/g, " ").trim();
	const mark = (m[2] ?? "").slice(0, 1);
	return `${words}${mark}`;
}

/** The features of one message, from text that has been through stripPersonal. */
export function extractFeatures(clean: string): Features {
	const text = clean.trim();
	const all = tokens(text);
	const contractions = all.filter((w) => /[\p{L}]'[\p{L}]/u.test(w)).length;
	const lower = ` ${all.map((w) => w.toLowerCase()).join(" ")} `;
	const fullForms = FULL_FORMS.filter((f) => lower.includes(` ${f} `)).length;
	const used = [...new Set(plainWords(text))].filter((w) => !STOPWORDS.has(w));
	return {
		greeting: greetingOf(text),
		sign_off: signOffOf(text),
		words: all.length,
		emoji: (text.match(EMOJI) ?? []).length,
		exclamations: (text.match(/!/g) ?? []).length,
		casual: contractions + countIn(text, CASUAL_WORDS),
		formal: fullForms + countIn(text, FORMAL_WORDS),
		phrases: phrasesOf(text),
		used: used.slice(0, 200),
	};
}

/** What an edit says: the common words the owner took out, and those he put in. */
export function editSignals(
	before: string,
	after: string,
): { removed: string[]; added: string[] } {
	const count = (text: string) => {
		const m = new Map<string, number>();
		for (const w of plainWords(text))
			if (!STOPWORDS.has(w)) m.set(w, (m.get(w) ?? 0) + 1);
		return m;
	};
	const was = count(before);
	const now = count(after);
	const removed = [...was.keys()].filter((w) => (now.get(w) ?? 0) === 0);
	const added = [...now.keys()].filter((w) => (was.get(w) ?? 0) === 0);
	return { removed: removed.slice(0, 50), added: added.slice(0, 50) };
}

export { CLOSINGS };
