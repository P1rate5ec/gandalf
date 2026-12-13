/*
 * The only words a learned phrase, a learned "word to avoid" or an edit's removed word may hold:
 * common English words and the stiff words owners tend to take out of a draft. A word outside
 * this list (a customer's name typed in lower case, a street, a product code) is never kept, so
 * nothing personal can enter the profile through them (D-155). Lower case, letters and apostrophes.
 */

const COMMON = `
a about above after again against ago ahead all almost along already also always am an and
another any anyone anything anytime anyway are around as ask asked asking at available away back
be because been before being below best better between big bit both bring but by call called
calling can can't cannot check checking come comes coming could couldn't day days did didn't do
does doesn't doing don't done down during each early either else end enough even evening ever
every everything fine first for free from get gets getting give glad go goes going good got great
had happy has hasn't have haven't having he hear hello help here hey hi him his hope hoping how
however i i'd i'll i'm i've if in into is isn't it it's its just keep kind know last late later
let let's like little look looking lot love made make many may maybe me might mind more morning
most much must my need needed needs never new next nice night no none not nothing now of off
often oh ok okay on once one only or other our out over own perfect please plenty pretty quick
quickly quite rather ready real really right same say see seem send sent shall she should
shouldn't since so some someone something soon sorry sounds still such sure take talk tell than
thank thanks that that's the their them then there there's these they they're thing things think
this those though through till time times to today together tomorrow tonight too touch try trying
until up update us use very want wanted was wasn't way we we'd we'll we're we've week weekend well
were weren't what what's when where whether which while who whole why will with without won't
work working would wouldn't yeah year yes yet you you'd you'll you're you've your yours
afternoon all set appreciate appreciated asap awesome cheers chat drop easy finish finished
folks guys heads job jobs meet message note quote quotes reach regards reply safe stop text
texted visit visits wait waiting welcome wonderful worries worry problem problems issue issues
question questions answer touch base shortly running late heading home office site estimate
plan plans start started schedule booked book booking confirm confirmed reminder remind
friday monday tuesday wednesday thursday saturday sunday cool yep nope sorry fantastic
wrap wrapped lovely brilliant quick sure thing absolutely definitely honestly
`;

/** Words owners remove from stiff drafts; allowed so an edit can teach them. */
const STIFF = `
accordingly additionally advise advised apologies apologise apologize assist assistance attached
commence concerning dear delighted esteemed ensure furthermore hereby herewith inconvenience
inform informed kindly moreover notify pertaining please pleased pursuant receipt regarding
regret request requested require required sincerely subsequently thereafter therefore utilize
utilise valued whereas
`;

const words = (block: string) =>
	block
		.split(/\s+/)
		.map((w) => w.trim())
		.filter((w) => w !== "");

export const VOCABULARY: ReadonlySet<string> = new Set([
	...words(COMMON),
	...words(STIFF),
]);

/** Words too common to say anything about style on their own. */
export const STOPWORDS: ReadonlySet<string> = new Set(
	words(`
a an and are as at be but by for from has have he her him his i if in into is it its me my of
on or our she so that the their them then there they this to us was we were what when where
which who will with you your
`),
);

export const inVocabulary = (word: string): boolean => VOCABULARY.has(word);
