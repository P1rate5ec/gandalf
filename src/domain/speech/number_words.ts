/** Whole numbers in words, from tables only. Taken from lane/speech, cut to what is used here. */

const ONES =
	"zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
		" ",
	);
const TENS =
	"zero ten twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const SCALES = ["", " thousand", " million", " billion"];
const ORDINALS: Readonly<Record<string, string>> = {
	one: "first",
	two: "second",
	three: "third",
	five: "fifth",
	eight: "eighth",
	nine: "ninth",
	twelve: "twelfth",
};

/** 0 to 99. */
function underHundred(value: number): string {
	if (value < 20) return ONES[value] as string;
	const tens = TENS[Math.floor(value / 10)] as string;
	return value % 10 === 0 ? tens : `${tens}-${ONES[value % 10]}`;
}

function underThousand(value: number): string {
	const hundreds = Math.floor(value / 100);
	const rest = value % 100;
	return [
		...(hundreds > 0 ? [`${ONES[hundreds]} hundred`] : []),
		...(rest > 0 ? [underHundred(rest)] : []),
	].join(" ");
}

/** 0 to 999,999,999,999. */
export function cardinalWords(value: number): string {
	if (value === 0) return "zero";
	const parts: string[] = [];
	let rest = value;
	for (let scale = 0; rest > 0; scale++) {
		const group = rest % 1000;
		rest = Math.floor(rest / 1000);
		if (group > 0) parts.unshift(`${underThousand(group)}${SCALES[scale]}`);
	}
	return parts.join(" ");
}

/** 1 to 31. */
export function ordinalWords(value: number): string {
	const words = underHundred(value);
	const cut = words.lastIndexOf("-") + 1;
	const last = words.slice(cut);
	const ordinal =
		ORDINALS[last] ??
		(last.endsWith("y") ? `${last.slice(0, -1)}ieth` : `${last}th`);
	return words.slice(0, cut) + ordinal;
}

/** 2010 to 2099: "twenty thirty". */
export function yearWords(year: number): string {
	return `twenty ${underHundred(year % 100)}`;
}

/** "0142" is "zero one four two". */
export function digitWords(digits: string): string {
	return [...digits].map((d) => ONES[Number(d)]).join(" ");
}
