// The "onboard" section of the contract (docs/mobile/api-contract.md, D-164): the setup checklist,
// facts read from the owner's website for him to accept or reject one by one, and a practice call.

export type SetupState = "done" | "todo" | "unknown";
export type SetupAction = "import" | "practice" | "connections" | "pairing" | "alerts" | "none";

export type SetupStep = {
	key: "business" | "hours" | "service_area" | "phone_line" | "connections" | "pairing" | "alerts";
	title: string;
	state: SetupState;
	detail: string;
	optional: boolean;
	action: SetupAction;
};

export type SetupView = { steps: SetupStep[]; done: number; total: number; complete: boolean };

export type FactState = "proposed" | "confirmed" | "declined" | "superseded";

/** One fact read from the website. `value_json` is exactly what Accept writes. */
export type WebsiteFact = {
	proposal_id: string;
	path: string;
	title: string;
	value_json: string;
	/** The value in plain words. */
	shown: string;
	/** What the business file says now; "Not known" when nothing. */
	now: string;
	/** The words on the page it was read from. */
	quote: string;
	source_url: string;
	state: FactState;
	created_at: string;
};

export type WebsiteImport = {
	import_id: string;
	address: string;
	state: "done" | "failed";
	outcome: string | null;
	failure_words: string | null;
	pages: { url: string; result: string }[];
	facts: number;
	used_model: boolean;
	finished_at: string | null;
};

export type ImportView = {
	import: WebsiteImport | null;
	facts: WebsiteFact[];
	/** Reading a website is set up on the computer (GET only). */
	on?: boolean;
	/** What was found but not proposed, and why (POST only). */
	skipped?: { path: string; why: "already_in_file" | "waiting_on_you" | "not_valid" | "not_storable" }[];
};

export type PracticeList = { on: boolean; questions: { name: string; question: string }[]; note: string };

export type PracticeLine = { who: "caller" | "receptionist"; text: string };

export type PracticeCall = {
	practice: true;
	name: string;
	question: string;
	lines: PracticeLine[];
	wrong: number;
	note: string;
};

export const STATE_WORDS: Record<SetupState, string> = { done: "Done", todo: "To do", unknown: "Not known" };

export const SKIP_WORDS: Record<NonNullable<ImportView["skipped"]>[number]["why"], string> = {
	already_in_file: "already in your business file",
	waiting_on_you: "you are already answering it elsewhere",
	not_valid: "it would not fit your business file",
	not_storable: "it can't be kept",
};

/** Where a step is done on the phone; null when it is done elsewhere. */
export function stepHref(action: SetupAction): string | null {
	switch (action) {
		case "import":
			return "/setup/import";
		case "practice":
			return "/setup/practice";
		case "connections":
			return "/connections";
		case "alerts":
			return "/settings";
		default:
			return null;
	}
}

/** How many facts still wait for a yes or no. */
export const waiting = (facts: WebsiteFact[]): number => facts.filter((f) => f.state === "proposed").length;
