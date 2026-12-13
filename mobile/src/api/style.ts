// The "style" section of the contract (docs/mobile/api-contract.md, D-155): the owner's writing
// style as the computer keeps it. No message is in here, only greeting, sign-off and the like.

export type Formality = "casual" | "neutral" | "formal";
export type StyleLength = "short" | "medium" | "long";
export type EmojiUse = "never" | "sometimes" | "often";

/** Every part of a style. A null greeting or sign-off means none. */
export type StyleParts = {
	greeting: string | null;
	sign_off: string | null;
	formality: Formality;
	length: StyleLength;
	emoji: EmojiUse;
	phrases: string[];
	avoid: string[];
};

/** What the owner set himself; a part left out is learned. */
export type StyleOverrides = Partial<StyleParts>;

export type StyleView = {
	enabled: boolean;
	/** Enough of his messages (three) for the computer to say anything. */
	ready: boolean;
	evidence: { approved: number; edited: number; samples: number };
	/** What his messages show; a part is missing while there is not enough to say. */
	learned: Partial<StyleParts>;
	overrides: StyleOverrides;
	/** What is used: his setting, else what was learned, else nothing. */
	effective: StyleParts;
	updated_at: string | null;
};

export type StyleChange = { code: "greeting" | "sign_off" | "contractions" | "full_forms"; words: string };

export type StylePreview = {
	enabled: boolean;
	before: string;
	after: string;
	changes: StyleChange[];
	/** Words in it he avoids; the computer never changes them itself. */
	avoided: string[];
};

export const STYLE_PARTS: { key: keyof StyleParts; title: string }[] = [
	{ key: "greeting", title: "Greeting" },
	{ key: "sign_off", title: "Sign-off" },
	{ key: "formality", title: "Tone" },
	{ key: "length", title: "Length" },
	{ key: "emoji", title: "Emoji" },
	{ key: "phrases", title: "Phrases you use" },
	{ key: "avoid", title: "Words you avoid" },
];

/** A part's value in words. */
export function partWords(value: unknown): string {
	if (value === undefined) return "Not learned yet";
	if (value === null) return "None";
	if (Array.isArray(value)) return value.length === 0 ? "None" : value.join(", ");
	return String(value);
}

/** A comma list typed on the phone, as the computer wants it. */
export function listFromText(text: string): string[] {
	return text
		.split(",")
		.map((s) => s.trim())
		.filter((s) => s !== "");
}
