import {
	extractMoneyAndPercentClaims,
	findSpelledNumbers,
} from "../safety/index.js";
import { DENIES_WHAT_FOLLOWS, WRONG } from "./plainly_said.js";
import {
	ANY_NEGATION,
	blanked,
	clauses,
	HARMLESS,
	LEAVES_OUT,
	NEGATION,
	NUMBER,
	OPENERS,
	type Part,
	POLITELY,
	partAt,
	sentences,
	words,
} from "./said_parts.js";

/*
 * One rule for an amount (M-1, M-2): it is stated when it is a whole amount and the words around
 * it are a plain statement of a price. What may stand in front is closed: nothing, a thing and
 * "is" or "at" ("the deck is"), an order to price ("make the deck", "add the"), a payment ("Pat
 * paid"), or the thing alone ("the stairs", the item's own name). What may follow is closed as
 * well. Any other wording, whatever it means, is not a plain statement. Of statements about the
 * same thing, the last one stands.
 */

export type Kind = "money" | "percent";

const DETERMINER = new Set(
	"the a an my our his her their your this that these those each every all another one two three four five six seven eight nine ten".split(
		" ",
	),
);
const PRONOUN = new Set(
	"it that this they these those he she we i you everything".split(" "),
);
const OBJECT = new Set("him her them me us".split(" "));
const PREPOSITION = new Set("of for on in with without by and".split(" "));
/** Words that are never part of a thing's name: with one of them, it is some other sentence. */
const NOT_A_NAME = new Set(
	"if unless whether or nor but not no never is are was were be been am do does did has have had can could will would shall should may might must i he she we they you it what which who why how when where than then minus less more under over up down off used to as at from sure because while so only wait think says said say instead rather except until about almost nearly roughly maybe perhaps".split(
		" ",
	),
);

const tokensOf = (text: string): string[] =>
	text.split(" ").filter((t) => t !== "");

/** The words of a thing's name ("the deck for Pat"), [] for a pronoun; undefined if it is none. */
function nameOf(text: string): string[] | undefined {
	const tokens = tokensOf(words(text));
	const [only] = tokens;
	if (only === undefined) return undefined;
	if (tokens.length === 1 && /^(?:one|two|three|four|five|six)$/.test(only))
		return [only];
	if (tokens.length === 1 && (PRONOUN.has(only) || OBJECT.has(only))) return [];
	const name: string[] = [];
	let run = 0;
	for (const [i, token] of tokens.entries()) {
		if (PREPOSITION.has(token)) {
			if (run === 0) return undefined;
			run = 0;
			continue;
		}
		if (DETERMINER.has(token)) {
			const before = tokens[i - 1];
			if (before !== undefined && !PREPOSITION.has(before)) return undefined;
			continue;
		}
		if (
			NOT_A_NAME.has(token) ||
			!/^[\p{L}\p{N}][\p{L}\p{N}'&./#-]*$/u.test(token)
		)
			return undefined;
		run++;
		if (run > 4) return undefined;
		name.push(token);
	}
	return run === 0 || name.length > 10 ? undefined : name;
}

const stem = (word: string) => word.replace(/'s$/, "").replace(/(?<=..)s$/, "");
const inItem = (name: readonly string[], item: string): boolean => {
	const own = new Set(
		(item.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map(stem),
	);
	return name.length > 0 && name.every((w) => own.has(stem(w)));
};
/** Two names are of one thing when they begin with the same word, or one is all in the other. */
const sameThing = (a: readonly string[], b: readonly string[]): boolean => {
	const all = new Set(b.map(stem));
	const [first] = a;
	const [other] = b;
	return (
		first !== undefined &&
		other !== undefined &&
		(stem(first) === stem(other) || a.every((w) => all.has(stem(w))))
	);
};

interface Front {
	/** What it is the price of; [] when the words do not name it. */
	readonly thing: readonly string[];
}

const IS =
	/^(.*?)(?:(?:^|\s)(?:is|are|will be|should be|comes to|goes to|costs?(?: me| us)?)|(?<=\w)'s|(?<=there) is)(?: (?:now|still|only|just|exactly|at|for|a|a flat|flat))*$/;
const AT = /^(.+) (?:at|for|of|now)$/;
const PAYS =
	/^(.+?) (?:paid|pays|got|received|collected|gets)(?: (?:me|us|for it))?(?: (?:only|just|a))?$|^(.+?) can have (?:it|them|that) (?:for|at)$|^((?:i|we|i'd|we'd) (?:would )?(?:charge|want|say|said)|received|collected|go with|say|let (?:him|her|them) have it (?:for|at))$/;
const ORDER =
	/^(make|call|charge|put|set|use|bill|quote|price|mark|add|draft|write|enter|record|do|sell|offer|list|ask|let|keep|leave|log|note|invoice|send|give|take|collect)\b(.*)$/;
/** These name the new amount only after "to": "drop the 500" is another thing. */
const ORDER_TO =
	/^(?:change|raise|lower|drop|reduce|increase|update|move)\b(.*) to$/;
const ORDERS =
	/^(?:make|write|add|draft|enter|record|do|list|note|put|set|send|charge|quote|price|bill|invoice)\b/;
const PARTICLE = /^\s*(?:up|down|in|out)\b|\b(?:up|down|in|out)\s*$/g;

const CORRECTS =
	/^(?:actually|sorry|i mean|i meant|wait|no|nope|nah|hold on|correction|on second thoughts?|scratch that|rather|instead)\b/;

/** Openers and politeness say nothing about the amount. */
function opened(text: string): { rest: string; corrects: boolean } {
	let rest = words(text).replace(/^[-*•]\s*/, "");
	let corrects = false;
	for (let was = ""; was !== rest; ) {
		was = rest;
		corrects ||= CORRECTS.test(rest);
		rest = rest
			.replace(OPENERS, "")
			.replace(POLITELY, "")
			.replace(/^tell (?:\w+ ){1,3}?(?=(?:he|she|they|it)\b)/, "")
			.trim();
	}
	return { rest, corrects };
}

/** A name, or two of them side by side ("write Pat an estimate"). */
function namesIn(text: string): string[] | undefined {
	const one = nameOf(text);
	if (one !== undefined) return one;
	const tokens = tokensOf(text);
	const cut = tokens.findIndex((t, i) => i > 0 && DETERMINER.has(t));
	if (cut < 0 || cut > 2) return undefined;
	const first = nameOf(tokens.slice(0, cut).join(" "));
	const second = nameOf(tokens.slice(cut).join(" "));
	return first === undefined || second === undefined ? undefined : second;
}

function order(text: string): Front | undefined {
	const to = ORDER_TO.exec(text);
	const verb = ORDER.exec(text);
	if (to === null && verb === null) return undefined;
	let rest = to?.[1] ?? verb?.[2] ?? "";
	if (verb?.[1] === "take" && / the$/.test(rest)) return undefined;
	rest = rest
		.replace(/ (?:at|for|to|as|is|=)(?: (?:a|the))?$/, "")
		.replace(/ (?:the|a|an)$/, "")
		.replace(PARTICLE, " ")
		.trim();
	if (rest === "") return { thing: [] };
	if (verb?.[1] === "call" && OBJECT.has(rest)) return undefined;
	const thing = namesIn(rest);
	return thing === undefined ? undefined : { thing };
}

/** What stands in front of an amount, when it begins a plain statement of a price. */
function front(before: string, item: string): Front | undefined {
	let { rest } = opened(
		before.replace(/\b(?:tax\w*(?: free)?|exempt)\b/g, " "),
	);
	const colon = rest.lastIndexOf(":");
	if (colon >= 0) {
		const label = rest.slice(0, colon).trim();
		if (WRONG.test(label) || ANY_NEGATION.test(blanked(label, HARMLESS)))
			return undefined;
		const head = ORDERS.test(opened(label).rest)
			? { thing: [] }
			: { thing: nameOf(label.replace(/^there(?:'s| is)\s+/, "")) };
		if (head.thing === undefined) return undefined;
		rest = opened(rest.slice(colon + 1)).rest;
		if (rest === "") return { thing: head.thing };
	}
	if (rest === "" || /^(?:a|an)$/.test(rest)) return { thing: [] };
	const whole = plainFront(rest, item);
	if (whole !== undefined) return whole;
	const and = rest.lastIndexOf(" and ");
	const tail = and < 0 ? "" : opened(rest.slice(and + 5)).rest;
	if (tail !== "") return plainFront(tail, item);
	/* "500 for labour and 300": as plain as the amount it is put beside. */
	if (!/ and$/.test(rest)) return undefined;
	const first = new RegExp(String.raw`(?:^|\s)(?=${NUMBER})`).exec(rest);
	return first === null
		? undefined
		: front(rest.slice(0, first.index), item) && { thing: [] };
}

function plainFront(rest: string, item: string): Front | undefined {
	const asked = order(rest);
	if (asked !== undefined) return asked;
	const is = IS.exec(rest);
	if (is !== null) {
		const subject = (is[1] ?? "").trim();
		/* What he pays is no price of the thing. */
		if (/\bcosts? (?:me|us)$/.test(rest)) {
			const bought = subject === "" ? [] : nameOf(subject);
			return bought === undefined ? undefined : { thing: ["cost", ...bought] };
		}
		if (subject === "" || subject === "there")
			return /^(?:should|will) be\b|^there/.test(rest)
				? { thing: [] }
				: undefined;
		const thing = nameOf(subject);
		return thing === undefined ? undefined : { thing };
	}
	const pays = PAYS.exec(rest);
	const payer = pays?.[1] ?? pays?.[2];
	if (pays?.[3] !== undefined) return { thing: [] };
	if (payer !== undefined)
		return nameOf(payer) === undefined ? undefined : { thing: [] };
	const at = AT.exec(rest);
	const named = nameOf(at?.[1] ?? rest);
	if (named === undefined || named.length === 0) return undefined;
	/* Without "is", a bare word could be anything ("cancel 500", "scrap deck at 500"). */
	const [first = ""] = tokensOf(rest);
	return DETERMINER.has(first) ||
		inItem(named, item) ||
		(at !== null && /^(?:deposit|total|price)$/.test(named.join(" ")))
		? { thing: named }
		: undefined;
}

const MAY_FOLLOW =
	/^(?:an?|per|each|every|apiece|flat|total|all|even|cash|cheque|check|by|today|yesterday|tomorrow|now|then|please|thanks?|thank you|too|as well|it is|deposit|markup|price|line|plus|with|without|for|on|in|to|at|of|from|before|after|including|instead|rather than|hourly|daily|weekly|monthly|exactly|again|this|next|last|tax\w*|exempt|and no (?:less|more))\b/;
const MAY_NOT_FOLLOW =
	/\b(?:or|is|are|was|were|would|he|she|they|we|off|when|once|says?|said|until|too (?:much|low|high))\b|^(?:to|and) \$?\d/;
const PARTS = new RegExp(
	String.raw`\b(?:and|because|although|though|while)\b|(?=\bnot ${NUMBER})`,
);

/** What follows the amount; undefined when it makes the sentence something else. */
function back(after: string): Front | undefined {
	const [own = ""] = after.split(PARTS);
	const text = words(
		blanked(blanked(own.replace(/\btax\w*\b/g, " "), HARMLESS), LEAVES_OUT),
	);
	if (text === "" || text === "it is") return { thing: [] };
	if (
		!MAY_FOLLOW.test(words(blanked(own.replace(/\btax\w*\b/g, " "), HARMLESS)))
	)
		return undefined;
	if (MAY_NOT_FOLLOW.test(text) || ANY_NEGATION.test(text)) return undefined;
	const of = /^(?:for|on)\s+(.+)$/.exec(text);
	return { thing: of?.[1] === undefined ? [] : (nameOf(of[1]) ?? []) };
}

const RATE = /^\s*(?:an?|per|each|every|apiece|hourly|daily|weekly|monthly)\b/;

interface Amount extends Part {
	/** Cents or basis points; null for one that cannot be read. */
	readonly value: number | null;
}

/** Every amount of the text, whole: "two thousand", "$2,500", "500 US dollars" are one each. */
export function amountsOf(text: string, kind: Kind): Amount[] {
	const claims = extractMoneyAndPercentClaims(text);
	const marked = claims.flatMap((c) =>
		c.kind === kind
			? [
					{
						from: c.start,
						to: c.end,
						value: c.kind === "money" ? c.amount_cents : c.bps,
					},
				]
			: [],
	);
	if (kind === "percent") return marked;
	const taken = (p: Part) =>
		claims.some((c) => p.from < c.end && p.to > c.start);
	const bare: Amount[] = [];
	for (const m of text.matchAll(
		/(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(k)?(?![\d%])/g,
	)) {
		const at = { from: m.index, to: m.index + m[0].length };
		const cents = Number(
			`${(m[1] ?? "").replaceAll(",", "")}${(m[2] ?? "").padEnd(2, "0")}`,
		);
		if (!taken(at))
			bare.push({ ...at, value: m[3] === undefined ? cents : cents * 1000 });
	}
	for (const n of findSpelledNumbers(text)) {
		const at = { from: n.start, to: n.end };
		if (!taken(at)) bare.push({ ...at, value: n.value * 100 });
	}
	return [...marked, ...bare].sort((a, b) => a.from - b.from);
}

/* Beside these a number is only a part of one, or of another unit. */
const PART_OF_ONE_BEFORE =
	/(?:[\d][\s'’]|[-−+#~<>≤≥]|[\p{L}\p{N}]|[€£¥]\s*|\bus ?\$?\s*)$/u;
const PART_OF_ONE_AFTER =
	/^(?:\s*(?:[€£¥¢%‰]|\d)|['’-]?[\p{L}\p{N}]|\s*(?:hundred|thousand|million|billion|grand|dozen|percent|per ?cent|pct|cents?|us|u\.s)\b|['’]\d)/u;

/** The whole amount at this place, if the place is not a part of a larger one. */
function wholeAt(text: string, at: Part, kind: Kind): Amount | undefined {
	const found = amountsOf(text, kind).find(
		(a) => a.from <= at.from && a.to >= at.to,
	);
	return found === undefined ||
		(kind === "money" &&
			(PART_OF_ONE_BEFORE.test(text.slice(0, found.from)) ||
				PART_OF_ONE_AFTER.test(text.slice(found.to))))
		? undefined
		: found;
}

interface Placed {
	readonly sentence: Part;
	readonly parts: readonly Part[];
	readonly mine: number;
	readonly clause: Part;
}

function placed(text: string, at: Part): Placed | undefined {
	const sentence = partAt(sentences(text), at);
	if (sentence === undefined) return undefined;
	const parts = clauses(text, sentence);
	const clause = partAt(parts, at);
	return clause === undefined
		? undefined
		: { sentence, parts, clause, mine: parts.indexOf(clause) };
}

interface Statement extends Amount {
	readonly thing: readonly string[];
	readonly denied: boolean;
	/** It is a plain statement of a price, as far as its own clause goes. */
	readonly plain: boolean;
	readonly corrects: boolean;
	/** "Cancel the 500": no plain statement, about an amount already named. */
	readonly away: boolean;
	/** "Make it 550", "it is 550". */
	readonly of_it: boolean;
	/** A new price from now on: what came before it was the price until then. */
	readonly from_now: boolean;
	readonly rate: boolean;
	readonly asked: boolean;
}

function statementAt(
	text: string,
	amount: Amount,
	item: string,
): Statement | undefined {
	const p = placed(text, amount);
	if (p === undefined) return undefined;
	const before = text.slice(p.clause.from, amount.from);
	const after = text.slice(amount.to, p.clause.to);
	const head = front(before, item);
	const tail = back(after);
	const lead = text.slice(
		p.parts[p.mine - 1]?.from ?? p.clause.from,
		p.clause.from,
	);
	const led = opened(lead.replace(/[,;()\n]/g, " "));
	const named = head?.thing ?? [];
	return {
		...amount,
		thing: named.length > 0 ? named : (tail?.thing ?? []),
		denied: DENIES_WHAT_FOLLOWS.test(blanked(before, HARMLESS)),
		plain:
			head !== undefined &&
			(tail !== undefined || (words(before) !== "" && /^\s*or\b/.test(after))),
		corrects: opened(before).corrects || (led.rest === "" && led.corrects),
		away: head === undefined && /\b(?:the|that|this)$/.test(words(before)),
		of_it: opened(before).rest !== "",
		from_now: /^(?:and |so )?now\b/.test(words(before)),
		rate: RATE.test(after),
		asked: text.slice(p.sentence.from, p.sentence.to).trimEnd().endsWith("?"),
	};
}

const statementsOf = (text: string, kind: Kind, item: string): Statement[] =>
	amountsOf(text, kind).flatMap((a) => statementAt(text, a, item) ?? []);

/** An amount that begins its clause continues the sentence; that has to be plain as well. */
function continuesPlainly(text: string, at: Part, item: string): boolean {
	const p = placed(text, at);
	if (p === undefined) return false;
	if (opened(text.slice(p.clause.from, at.from)).rest !== "") return true;
	for (let i = p.mine - 1; i >= 0; i--) {
		const part = p.parts[i];
		if (part === undefined) break;
		const said = blanked(text.slice(part.from, part.to), HARMLESS);
		const { rest } = opened(said.replace(/\btax\w*\b/g, " "));
		if (rest === "" || words(blanked(rest, LEAVES_OUT)) === "") continue;
		const number = new RegExp(String.raw`(?:^|\s)(?=${NUMBER})`).exec(rest);
		if (number === null)
			return nameOf(rest.replace(/^(?:for|on) /, "")) !== undefined;
		const lead = rest.slice(0, number.index);
		return (
			new RegExp(String.raw`${NEGATION}\s*(?:the|a)?$`).test(lead.trim()) ||
			DENIES_WHAT_FOLLOWS.test(lead) ||
			front(lead, item) !== undefined
		);
	}
	return true;
}

/** Nothing said later in the same message is about the same thing with another amount. */
function lastWord(all: readonly Statement[], mine: Statement): boolean {
	let latest = mine;
	for (const next of all) {
		if (next.from < mine.to) continue;
		const others =
			next.thing.length > 0 &&
			mine.thing.length > 0 &&
			!sameThing(next.thing, mine.thing);
		if (next.value === mine.value && (next.denied || next.away) && !others)
			return false;
		if (next.denied) continue;
		if (!next.plain && !next.corrects) continue;
		const other = next.value !== mine.value;
		if (next.thing.length === 0) {
			if (next.corrects || !next.rate || mine.rate)
				if (latest === mine && other) return false;
		} else {
			if (other && sameThing(next.thing, mine.thing)) return next.from_now;
			latest = next;
		}
	}
	return true;
}

/** The amount at this place of the message is the whole of one, plainly stated, and stands. */
export function isPriceStatement(
	text: string,
	at: Part,
	kind: Kind,
	value: number,
	item: string,
): boolean {
	const whole = wholeAt(text, at, kind);
	if (whole?.value !== value) return false;
	const all = statementsOf(text, kind, item);
	const mine = all.find((s) => s.from === whole.from);
	return (
		mine?.plain === true &&
		continuesPlainly(text, whole, item) &&
		lastWord(all, mine)
	);
}

/**
 * A message that came later denies this amount, asks it again, takes "the 500" away, or gives
 * the thing another amount. One that names no thing is about the message just before it.
 */
export function takenBackBy(
	message: string,
	stated: { value: number; kind: Kind; thing: readonly string[] },
	next: boolean,
): boolean {
	return statementsOf(message, stated.kind, "").some((s) => {
		if (s.value === stated.value)
			return s.denied || (s.asked && s.thing.length === 0) || s.away;
		if (s.denied) return false;
		if (s.thing.length > 0)
			return s.plain && !s.from_now && sameThing(s.thing, stated.thing);
		return next && (s.corrects || (s.plain && s.of_it));
	});
}

/** What the amount at this place is the price of; [] when it is not named. */
export const thingPriced = (
	text: string,
	at: Part,
	kind: Kind,
	item: string,
): readonly string[] =>
	statementsOf(text, kind, item).find((s) => s.from <= at.from && s.to >= at.to)
		?.thing ?? [];

/** What may follow tax words: "tax exempt forms" is not about the price. */
const TAX_MAY_PRECEDE =
	/^$|^(?:on|for|at|in|to|please|too|as well|then|now|thanks|today|either|here|there|tax\w*)\b|^[$\d]/;

/** "On the shed", "for delivery". */
const namedAfter = (after: string): readonly string[] =>
	nameOf(/^(?:on|for) (.+)$/.exec(after)?.[1] ?? "") ?? [];

/** The thing a place of the message is about: [] when it is not named, undefined if unclear. */
function thingAt(
	text: string,
	at: Part,
	item: string,
): readonly string[] | undefined {
	const own = segmentAt(text, at);
	const after = words(text.slice(at.to, own.to));
	if (!TAX_MAY_PRECEDE.test(after)) return undefined;
	const head = front(text.slice(own.from, at.from), item);
	const named = namedAfter(after);
	if (named.length > 0) return named;
	if (head !== undefined && head.thing.length > 0) return head.thing;
	if (opened(text.slice(own.from, at.from)).rest === "") {
		/* "The shed, tax exempt": a name of its own right before it. */
		const p = placed(text, at);
		const lead = p?.parts[p.mine - 1];
		return lead === undefined || own.from !== p?.clause.from
			? []
			: (nameOf(opened(text.slice(lead.from, lead.to)).rest) ?? []);
	}
	if (head !== undefined) return head.thing;
	/* "Make permits taxable at 65", "no tax on it": the name may stand right beside it. */
	const beside = nameOf(opened(text.slice(own.from, at.from)).rest);
	return beside;
}

function segmentAt(text: string, at: Part): Part {
	const p = placed(text, at);
	const clause = p?.clause ?? { from: 0, to: text.length };
	let { from, to } = clause;
	for (const m of text.slice(clause.from, clause.to).matchAll(/\band\b/g)) {
		const cut = clause.from + m.index;
		if (cut + 3 <= at.from) from = cut + 3;
		else if (cut >= at.to) {
			to = cut;
			break;
		}
	}
	return { from, to };
}

/** What is said at `tax` is about the thing that has its price at `price`. */
export function isAboutSame(
	text: string,
	tax: Part,
	price: Part,
	item: string,
): boolean {
	const own = segmentAt(text, tax);
	const all = statementsOf(text, "money", item);
	const priced = all.find((s) => s.from <= price.from && s.to >= price.to);
	if (priced === undefined) return false;
	if (price.from >= own.from && price.to <= own.to) {
		const after = words(text.slice(tax.to, own.to));
		const on = namedAfter(after);
		return (
			TAX_MAY_PRECEDE.test(after) &&
			(on.length === 0 ||
				priced.thing.length === 0 ||
				sameThing(on, priced.thing) ||
				inItem(on, item))
		);
	}
	const thing = thingAt(text, tax, item);
	if (thing === undefined) return false;
	if (thing.length > 0)
		return sameThing(thing, priced.thing) || inItem(thing, item);
	const parts = sentences(text);
	const index = (at: Part) => parts.indexOf(partAt(parts, at) ?? at);
	if (Math.abs(index(tax) - index(price)) > 1) return false;
	const real = all.filter((s) => s.plain);
	const before = real.filter((s) => s.to <= tax.from).at(-1);
	const nearest = before ?? real.find((s) => s.from >= tax.to);
	if (nearest?.from !== priced.from) return false;
	/* "The deck is 5000, the shed is old and it is exempt": something else came between. */
	const gap = text.slice(
		Math.min(priced.to, tax.to),
		Math.max(priced.from, tax.from),
	);
	return !gap
		.split(/[,;.!?()\n]|\b(?:and|but|so)\b/)
		.slice(0, -1)
		.some((said) => {
			const subject = /^(.+?) (?:is|are)\b/.exec(opened(said).rest)?.[1];
			const name = subject === undefined ? undefined : nameOf(subject);
			return (
				name !== undefined && name.length > 0 && !sameThing(name, priced.thing)
			);
		});
}

/** In another message: it names the item, or it names nothing and prices nothing else. */
export function isAboutItem(text: string, tax: Part, item: string): boolean {
	const thing = thingAt(text, tax, item);
	return (
		thing !== undefined &&
		(thing.length > 0
			? inItem(thing, item)
			: statementsOf(text, "money", item).every((s) => !s.plain))
	);
}
