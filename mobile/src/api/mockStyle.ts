// The pretend computer's writing style (EXPO_PUBLIC_GANDALF_MOCK=1), answering like the real one
// (src/owner/phone_api/routes_style.ts): off at first, nothing learned before three messages,
// settings with numbers or links refused, and a preview that only adds a greeting and a sign-off.
// Everything here is fictional.

import { ApiError } from "./client";
import type { StyleChange, StyleOverrides, StyleParts, StylePreview, StyleView } from "./style";

const NOTHING: StyleParts = { greeting: null, sign_off: null, formality: "neutral", length: "medium", emoji: "never", phrases: [], avoid: [] };

/** What three fictional messages of the owner's would teach. */
const LEARNED: StyleParts = {
	greeting: "Hey {name},",
	sign_off: "Thanks!",
	formality: "casual",
	length: "short",
	emoji: "never",
	phrases: ["no worries", "sounds good"],
	avoid: ["kindly", "regarding"],
};

const refuse = (status: number, code: string, message: string): never => {
	throw new ApiError("server", code, message, status);
};

const personal = (s: string) => /\d|@|https?:|www\./i.test(s);

export class MockStyle {
	private enabled = false;
	private overrides: StyleOverrides = {};
	private samples = 0;
	private updatedAt: string | null = null;

	constructor(private readonly now: () => Date) {}

	private learned(): Partial<StyleParts> {
		return this.samples >= 3 ? LEARNED : {};
	}

	view(): StyleView {
		const learned = this.learned();
		const pick = <K extends keyof StyleParts>(k: K): StyleParts[K] =>
			(this.overrides[k] !== undefined ? this.overrides[k] : (learned[k] ?? NOTHING[k])) as StyleParts[K];
		const effective = Object.fromEntries((Object.keys(NOTHING) as (keyof StyleParts)[]).map((k) => [k, pick(k)])) as StyleParts;
		return {
			enabled: this.enabled,
			ready: this.samples >= 3,
			evidence: { approved: 0, edited: 0, samples: this.samples },
			learned,
			overrides: { ...this.overrides },
			effective,
			updated_at: this.updatedAt,
		};
	}

	private touched() {
		this.updatedAt = this.now().toISOString();
	}

	save(overrides: StyleOverrides): StyleView {
		const texts = [overrides.greeting, overrides.sign_off, ...(overrides.phrases ?? []), ...(overrides.avoid ?? [])].filter(
			(x): x is string => typeof x === "string",
		);
		if (texts.some(personal) || (overrides.greeting ?? "").replace(/\{name\}/g, "").match(/[{}]/)) {
			refuse(422, "bad_style", "Use letters and punctuation only: no numbers, addresses, links or card numbers. A greeting may hold {name}.");
		}
		this.overrides = Object.fromEntries(Object.entries(overrides).filter(([, v]) => v !== undefined)) as StyleOverrides;
		this.touched();
		return this.view();
	}

	switch(on: boolean): StyleView {
		this.enabled = on;
		this.touched();
		return this.view();
	}

	reset(): StyleView {
		this.overrides = {};
		this.samples = 0;
		this.touched();
		return this.view();
	}

	sample(text: string): StyleView {
		if (text.trim().length === 0 || text.length > 2000) refuse(400, "bad_request", "Paste 1 to 2000 characters of a message you wrote.");
		this.samples += 1;
		return this.view();
	}

	preview(text: string): StylePreview {
		if (text.trim().length === 0 || text.length > 2000) refuse(400, "bad_request", "Send 1 to 2000 characters and sms or email.");
		const style = this.view().effective;
		const changes: StyleChange[] = [];
		let after = text.trim();
		if (style.greeting) {
			after = `${style.greeting.replace(/\{name\}/g, "Sam")} ${after.charAt(0).toLowerCase()}${after.slice(1)}`;
			changes.push({ code: "greeting", words: "Added your greeting" });
		}
		if (style.sign_off) {
			const stop = /\s*Reply STOP to opt out\.?$/.exec(after);
			const main = stop ? after.slice(0, stop.index) : after;
			after = `${main} ${style.sign_off}${stop ? " Reply STOP to opt out." : ""}`;
			changes.push({ code: "sign_off", words: "Added your sign-off" });
		}
		const words = new Set(text.toLowerCase().match(/[a-z']+/g) ?? []);
		return { enabled: this.enabled, before: text, after, changes, avoided: style.avoid.filter((a) => words.has(a)) };
	}
}
