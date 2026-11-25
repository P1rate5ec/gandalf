/**
 * L-16: whether the caller certainly used, or asked for, a language this line does not handle.
 * Pure. It answers only on certainty and names a language only when the caller named it; on doubt
 * (one word, a mix, a name, a dialect of English) it answers nothing and the call goes on.
 */

export interface OtherLanguage {
	/** The language the caller named, as an English word; undefined when they named none. */
	asked?: string;
}

/** Languages a caller may name, by their code in `locale.languages`. */
const NAMES: Readonly<Record<string, string>> = {
	arabic: "ar",
	cantonese: "zh",
	chinese: "zh",
	creole: "ht",
	dutch: "nl",
	french: "fr",
	german: "de",
	hindi: "hi",
	italian: "it",
	japanese: "ja",
	korean: "ko",
	mandarin: "zh",
	polish: "pl",
	portuguese: "pt",
	punjabi: "pa",
	russian: "ru",
	spanish: "es",
	tagalog: "tl",
	tamil: "ta",
	ukrainian: "uk",
	urdu: "ur",
	vietnamese: "vi",
};
const NAME = `(${Object.keys(NAMES).join("|")})`;

/** Asked in English. Whole words; a place or a dish ("Spanish tiles") never matches. */
const ASKED_IN_ENGLISH: readonly RegExp[] = [
	new RegExp(`\\b(?:do|does|can|could)\\b.{0,24}\\bspeaks?\\s+${NAME}\\b`, "u"),
	new RegExp(
		`\\b(?:someone|somebody|anyone|anybody|person)\\b.{0,12}\\bspeaks?\\s+${NAME}\\b`,
		"u",
	),
	new RegExp(`\\bi\\s+(?:only|just)\\s+speak\\s+${NAME}\\b`, "u"),
	new RegExp(`^in\\s+${NAME}(?:\\s+please)?$`, "u"),
	new RegExp(`^${NAME}\\s+please$`, "u"),
];

/** Asked in the language itself (no accents: the text is folded first). */
const ASKED_IN_ITSELF: readonly (readonly [RegExp, string])[] = [
	[/\b(?:habla|hablas|hablan)\b.{0,12}\bespanol\b/u, "spanish"],
	[/\bparle[zs]?\b.{0,8}\bfrancais\b/u, "french"],
	[/\bfalam?\b.{0,12}\bportugues\b/u, "portuguese"],
];
const NO_ENGLISH: readonly RegExp[] = [
	/\bi\s+(?:do\s+not|dont|cant|cannot)\s+speak\s+(?:any\s+|much\s+)?english\b/u,
	/^no\s+(?:speak\s+)?english$/u,
	/\bno\s+hablo\s+ingles\b/u,
	/\bje\s+ne\s+parle\s+pas\s+anglais\b/u,
	/\bnao\s+falo\s+ingles\b/u,
];

/** Languages written in Latin letters, so a text in another script is certainly not one of them. */
const LATIN = new Set(["en", "es", "fr", "pt", "it", "de", "nl", "pl", "ht"]);

/**
 * Everyday words of a language that are not also everyday English words. No articles: they are in
 * place names ("Los Angeles", "El Dorado").
 */
const EVERYDAY: Readonly<Record<string, ReadonlySet<string>>> = {
	es: new Set(
		"hola buenos buenas dias tardes gracias necesito quiero quisiera tengo tiene puede pueden para por favor una que como cuando cuanto cuesta donde mi casa techo cocina bano arreglar ayuda estoy esta es muy con del necesita llamar senor senora hacer trabajo".split(
			" ",
		),
	),
	fr: new Set(
		"bonjour bonsoir merci je vous nous avez besoin voudrais veux pour est dans avec mon ma maison toit cuisine combien quand comment ou sil plait aide faire travaux etes pouvez jai suis".split(
			" ",
		),
	),
	pt: new Set(
		"ola bom dia boa tarde obrigado obrigada preciso quero gostaria tenho voce voces para por favor uma um que como quando quanto custa onde minha meu casa telhado cozinha ajuda estou esta muito com fazer trabalho".split(
			" ",
		),
	),
};
/** One of these and the text is English, or English mixed with something: never certain. */
const ENGLISH = new Set(
	"the and is are was my your you i im id ive we need want have has had for of it its that this what when where who can could would do does dont hello hi hey yes yeah with at from how much please like fix house roof call about get some there here help ok okay sure".split(
		" ",
	),
);
const MIN_WORDS = 4;
const MIN_EVERYDAY = 3;

/** Lower case, accents and apostrophes off, everything else to single spaces. */
function fold(text: string): string {
	return text
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.toLowerCase()
		.replace(/['’]/gu, "")
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim();
}

function asked(folded: string): OtherLanguage | undefined {
	for (const pattern of ASKED_IN_ENGLISH) {
		const name = pattern.exec(folded)?.[1];
		if (name !== undefined) return { asked: name };
	}
	for (const [pattern, name] of ASKED_IN_ITSELF)
		if (pattern.test(folded)) return { asked: name };
	return NO_ENGLISH.some((pattern) => pattern.test(folded)) ? {} : undefined;
}

function otherScript(text: string): boolean {
	const letters = text.match(/\p{L}/gu) ?? [];
	const latin = letters.filter((c) => /\p{Script=Latin}/u.test(c)).length;
	return letters.length >= 2 && latin / letters.length < 0.3;
}

function everydayWords(folded: string, handled: ReadonlySet<string>): boolean {
	const words = folded.split(" ");
	if (words.length < MIN_WORDS || words.some((w) => ENGLISH.has(w)))
		return false;
	return Object.entries(EVERYDAY).some(([code, known]) => {
		if (handled.has(code)) return false;
		const hits = words.filter((w) => known.has(w));
		return (
			new Set(hits).size >= MIN_EVERYDAY && hits.length * 2 >= words.length
		);
	});
}

export function detectOtherLanguage(
	text: string,
	configured: readonly string[],
): OtherLanguage | undefined {
	const handled = new Set(
		configured.map((l) => l.toLowerCase().split("-")[0] ?? ""),
	);
	const folded = fold(text);
	const request = asked(folded);
	if (request !== undefined)
		return request.asked !== undefined &&
			handled.has(NAMES[request.asked] ?? "")
			? undefined
			: request;
	if ([...handled].every((l) => LATIN.has(l)) && otherScript(text)) return {};
	return everydayWords(folded, handled) ? {} : undefined;
}

/** "Spanish" for "spanish": one of the fixed names above, safe to store and show. */
export function languageName(asked: string): string {
	return asked.charAt(0).toUpperCase() + asked.slice(1);
}
