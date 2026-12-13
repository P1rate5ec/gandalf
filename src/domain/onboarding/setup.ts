import { INTERVIEW } from "./interview.js";

/*
 * The setup checklist the owner sees on the phone (More > Setup) and on the computer's Home page
 * until it is done (D-164). Pure: what is known is handed in, and a source that could not be read
 * is null and shows as "not known", never as done. Each step is done only on what was observed:
 * a fact is in the business file, a real call reached Gandalf, a phone is paired.
 */

export type SetupKey =
	| "business"
	| "hours"
	| "service_area"
	| "phone_line"
	| "connections"
	| "pairing"
	| "alerts";

export type SetupState = "done" | "todo" | "unknown";

/** Where the step is done: a screen on the phone and a page on the computer. */
export type SetupAction =
	| "import"
	| "practice"
	| "connections"
	| "pairing"
	| "alerts"
	| "none";

export interface SetupStep {
	readonly key: SetupKey;
	readonly title: string;
	readonly state: SetupState;
	/** Plain words: what is there, or what is missing. */
	readonly detail: string;
	/** A step that can stay undone; the list is complete without it. */
	readonly optional: boolean;
	readonly action: SetupAction;
}

export interface SetupInputs {
	/** The business file as read (its raw YAML), or null when it cannot be read. */
	readonly raw: unknown;
	/** The last call that was not a simulation; null when none, undefined when not known. */
	readonly real_call_at: Date | null | undefined;
	/** Connections that are on; undefined when not known. */
	readonly connections_on: number | undefined;
	/** Phones paired; undefined when not known. */
	readonly paired_phones: number | undefined;
	/** Phones that take alerts (a push token that was not dropped); undefined when not known. */
	readonly alert_phones: number | undefined;
	readonly now: Date;
}

export interface SetupView {
	readonly steps: readonly SetupStep[];
	/** Steps done, of the ones that are not optional. */
	readonly done: number;
	readonly total: number;
	readonly complete: boolean;
}

/** A real call within this many days says the line works. */
export const LINE_DAYS = 30;

/** What the file itself says at a dotted path; undefined when nothing (or an empty list). */
export function fileSays(raw: unknown, path: string): unknown {
	let at: unknown = raw;
	for (const key of path.split(".")) {
		if (at === null || typeof at !== "object" || Array.isArray(at))
			return undefined;
		at = (at as Record<string, unknown>)[key];
	}
	if (Array.isArray(at) && at.length === 0) return undefined;
	return at ?? undefined;
}

const plural = (n: number, one: string, many: string) =>
	`${n} ${n === 1 ? one : many}`;

export function setupChecklist(i: SetupInputs): SetupView {
	const steps: SetupStep[] = [];
	const step = (s: SetupStep) => steps.push(s);
	const unreadable = i.raw === null || i.raw === undefined;
	const has = (path: string) =>
		!unreadable && fileSays(i.raw, path) !== undefined;

	const known = INTERVIEW.filter((q) => has(q.path)).length;
	step({
		key: "business",
		title: "Business facts",
		state: unreadable
			? "unknown"
			: has("business.name") && has("topics.services")
				? "done"
				: "todo",
		detail: unreadable
			? "The business file cannot be read."
			: `${known} of ${INTERVIEW.length} facts are in. ${has("business.name") ? "" : "The business name is missing. "}${has("topics.services") ? "" : "Services are missing. "}What is missing is said to callers as "someone will follow up".`.replace(
					/\s+$/,
					"",
				),
		optional: false,
		action: "import",
	});
	const hoursIn = has("hours.weekly");
	const zoneIn = has("locale.timezone");
	step({
		key: "hours",
		title: "Opening hours",
		state: unreadable ? "unknown" : hoursIn && zoneIn ? "done" : "todo",
		detail: unreadable
			? "The business file cannot be read."
			: hoursIn && zoneIn
				? "Hours and time zone are in: Gandalf knows when you are open."
				: hoursIn
					? "Hours are in but the time zone is not, so open or closed is not known yet."
					: "No hours yet: callers are told someone will follow up.",
		optional: false,
		action: "import",
	});
	step({
		key: "service_area",
		title: "Service area",
		state: unreadable
			? "unknown"
			: has("topics.service_area")
				? "done"
				: "todo",
		detail: unreadable
			? "The business file cannot be read."
			: has("topics.service_area")
				? "Where you work is in."
				: "Where you work is not in yet.",
		optional: false,
		action: "import",
	});
	const recent =
		i.real_call_at instanceof Date &&
		i.now.getTime() - i.real_call_at.getTime() <= LINE_DAYS * 86_400_000;
	step({
		key: "phone_line",
		title: "Phone line",
		state: i.real_call_at === undefined ? "unknown" : recent ? "done" : "todo",
		detail:
			i.real_call_at === undefined
				? "Whether a real call came in cannot be read."
				: recent
					? "Real calls are reaching Gandalf."
					: i.real_call_at === null
						? "No real call has reached Gandalf yet. Connecting your phone number is done with Bobby; until then, try it with a practice call."
						: `No real call in the last ${LINE_DAYS} days.`,
		optional: false,
		action: "practice",
	});
	step({
		key: "connections",
		title: "Connections",
		state:
			i.connections_on === undefined
				? "unknown"
				: i.connections_on > 0
					? "done"
					: "todo",
		detail:
			i.connections_on === undefined
				? "Connections cannot be read."
				: i.connections_on > 0
					? `${plural(i.connections_on, "connection is", "connections are")} on.`
					: "Gmail, Calendar or QuickBooks: none is on. This step is optional.",
		optional: true,
		action: "connections",
	});
	step({
		key: "pairing",
		title: "Phone paired",
		state:
			i.paired_phones === undefined
				? "unknown"
				: i.paired_phones > 0
					? "done"
					: "todo",
		detail:
			i.paired_phones === undefined
				? "Paired phones cannot be read."
				: i.paired_phones > 0
					? `${plural(i.paired_phones, "phone is", "phones are")} paired.`
					: "No phone is paired. Run pnpm phone:pair on the computer and scan the code.",
		optional: false,
		action: "pairing",
	});
	step({
		key: "alerts",
		title: "Alerts",
		state:
			i.alert_phones === undefined
				? "unknown"
				: i.alert_phones > 0
					? "done"
					: "todo",
		detail:
			i.alert_phones === undefined
				? "Alerts cannot be read."
				: i.alert_phones > 0
					? `${plural(i.alert_phones, "phone takes", "phones take")} urgent alerts.`
					: "No phone takes alerts yet. Turn them on in Settings on the phone.",
		optional: false,
		action: "alerts",
	});
	const required = steps.filter((s) => !s.optional);
	const done = required.filter((s) => s.state === "done").length;
	return {
		steps,
		done,
		total: required.length,
		complete: done === required.length,
	};
}
