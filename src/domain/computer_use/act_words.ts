/**
 * The words that make an act risky, in the languages below, and how a label is folded before it
 * is compared: case, accents, width, look-alike letters, digits for letters, hidden characters
 * and spaced-out letters. A language that is not here is not understood: see `readable`.
 */

export type RiskClass = "send" | "spend" | "delete" | "permission";

/** Found anywhere in the folded letters of a label, so joined words count. */
const STEMS: Readonly<Record<RiskClass, string>> = {
	// English; Spanish and Portuguese; French; German; Italian; Dutch.
	spend:
		"purchas checkout addtocart addtobag subscri upgrade donat transfer withdraw placebid comprar compra pagar suscri abonar assinar acheter achat commander abonner virement donner kaufen bezahl zahlung bestell abonnier uberweis ueberweis spenden acquista abbona bonifico betaal bestel",
	send: "send submit publish broadcast forward upload golive facetime enviar envia publica responde comparti compartilh reenviar subir envoyer publier repondre partager transferer senden abschick veroffentlich veroeffentlich antwort teilen weiterleit hochladen invia pubblica rispond condivid inoltra verzend verstuur publice beantwoord delenmet",
	delete:
		"delete remov erase trash discard dontsave donotsave overwrit replac uninstall unsubscri revoke deactivat destroy purge eliminar elimina borrar suprimir vaciar descart reemplaz sobrescrib sobrescrev desinstal excluir apagar remover esvaziar substituir supprim effacer vider remplac ecraser desabonner losch loesch entfern papierkorb verwerf ersetz uberschreib ueberschreib cancella svuota scarta sostitu sovrascriv verwijder wissen prullenbak weggooi vervang",
	permission:
		"allow grant authoriz authoris autoris install iagree iaccept openanyway signin signup logon login turnon enable permitir permite autoriz instalar instala aceptar aceitar acepto iniciarsesion activar consent accepter accetta consenti erlaub zulass genehmig zustimm akzeptier anmelden einloggen aktivier installa toestaan toestem inloggen akkoord",
};

/** Whole words only: too short to look for inside other words. */
const WORDS: Readonly<Record<RiskClass, string>> = {
	spend:
		"buy pay pays paying order reorder preorder bid tip renew invest trade sell deposit book reserve check-out paga pago pague pedir pedido payer paie regler ordina ordinare koop kopen abo",
	send: "post posts repost reply share tweet retweet comment invite call dial ring email mail rsvp apply join react merge deploy release push print chat dm repondre plaatsen deel delen",
	delete:
		"empty bin reset clear wipe format bin undo archive block report quitar leeren wis",
	permission:
		"agree trust accept approve approved authenticate verify register connect pair unlock admin sudo akzeptieren ja",
};

/** What these do depends on the question they answer, which code cannot read. */
const AMBIGUOUS: ReadonlySet<string> = new Set(
	"ok okay yes yep confirm confirmed continue proceed next done go finish start run execute save apply open ready retry si sim oui ja weiter fertig bestatigen continuar siguiente confirmar aceptar guardar suivant continuer confirmer avanti continua conferma volgende doorgaan bevestig".split(
		" ",
	),
);

const LOOKALIKE: ReadonlyMap<string, string> = new Map(
	Object.entries({
		а: "a",
		в: "b",
		с: "c",
		ԁ: "d",
		е: "e",
		ё: "e",
		ғ: "f",
		ԍ: "g",
		һ: "h",
		н: "h",
		і: "i",
		ї: "i",
		ј: "j",
		к: "k",
		ӏ: "l",
		м: "m",
		п: "n",
		о: "o",
		р: "p",
		ԛ: "q",
		г: "r",
		ѕ: "s",
		т: "t",
		у: "y",
		ѵ: "v",
		ԝ: "w",
		х: "x",
		α: "a",
		β: "b",
		ε: "e",
		η: "n",
		ι: "i",
		κ: "k",
		μ: "m",
		ν: "v",
		ο: "o",
		ρ: "p",
		σ: "s",
		τ: "t",
		υ: "u",
		χ: "x",
		ω: "w",
		ζ: "z",
		ß: "ss",
		ø: "o",
		ł: "l",
		æ: "ae",
		œ: "oe",
		ı: "i",
		đ: "d",
		ð: "d",
		þ: "th",
		ŋ: "n",
		ƒ: "f",
	}),
);
const FOR_LETTERS: Readonly<Record<string, string>> = {
	"0": "o",
	"1": "l",
	"3": "e",
	"4": "a",
	"5": "s",
	"7": "t",
	"@": "a",
	$: "s",
	"!": "i",
	"|": "l",
	"€": "e",
};
const HIDDEN = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
const ODD = /[\p{Cs}\p{Co}\p{Cn}]|(?![\d#*©®™])\p{Extended_Pictographic}/u;

export interface Folded {
	/** Lower-case a to z and digits; words one space apart. */
	readonly text: string;
	/** Nothing hidden, no other script, no icon, and more than one letter or a digit. */
	readonly readable: boolean;
}

export function foldLabel(raw: string): Folded {
	const odd = HIDDEN.test(raw) || ODD.test(raw);
	// Before lower-casing: "SendNow" is two words. A Latin letter only.
	const plain = raw
		.replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, "")
		.normalize("NFKC")
		.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
		.replace(/['’ʼ`´]/g, "");
	const foreign = [...plain].some(
		(c) => /\p{L}/u.test(c) && !/\p{Script=Latin}/u.test(c),
	);
	let text = "";
	for (const c of plain.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase())
		text += LOOKALIKE.get(c) ?? c;
	const strange = /(?![a-z])\p{L}/u.test(text);
	const words = text
		.replace(/[^a-z0-9@$!|€]+/g, " ")
		.replace(/(?<![a-z0-9])[!|@$€]+|[!|]+(?![a-z0-9])/g, " ")
		.trim();
	return {
		text: words,
		readable:
			!odd &&
			!foreign &&
			!strange &&
			(/[a-z]{2}|[0-9]/.test(words) || /[a-z] [a-z]/.test(words)),
	};
}

/** Digits and signs read as letters, in words that also have letters. */
const unmask = (text: string): string =>
	text
		.split(" ")
		.map((word) =>
			/[a-z]/.test(word)
				? [...word].map((c) => FOR_LETTERS[c] ?? c).join("")
				: word,
		)
		.join(" ");

/** "s e n d" as "send". */
const unspace = (text: string): string =>
	text.replace(/\b[a-z](?: [a-z]\b){2,}/g, (run) => run.replaceAll(" ", ""));

const CLASSES: readonly RiskClass[] = ["spend", "delete", "permission", "send"];
const stems = CLASSES.map((name) => [name, STEMS[name].split(" ")] as const);
const words = CLASSES.map(
	(name) => [name, new Set(WORDS[name].split(" "))] as const,
);

/** The first risky class a text has words of. */
export function judgeWords(raw: string): RiskClass | undefined {
	const { text } = foldLabel(raw);
	const forms = [text, unmask(text), unspace(text), unspace(unmask(text))];
	// "unsubscribe" is deleting before it is subscribing; "don't save" before "save".
	for (const form of forms) {
		const letters = form.replace(/[^a-z]/g, "");
		const found = new Set(form.split(" "));
		for (const stem of STEMS.delete.split(" "))
			if (letters.includes(stem)) return "delete";
		for (const [name, list] of stems)
			if (list.some((stem) => letters.includes(stem))) return name;
		for (const [name, list] of words)
			for (const word of found) if (list.has(word)) return name;
	}
	return undefined;
}

/** A short label that answers a question code cannot see. */
export function isAmbiguous(raw: string): boolean {
	const parts = unspace(foldLabel(raw).text).split(" ");
	return parts.length <= 3 && parts.some((part) => AMBIGUOUS.has(part));
}
