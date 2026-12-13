/*
 * robots.txt as RFC 9309 says it (D-164): the group for our product token, else the group for
 * "*"; the longest matching rule wins and an allow wins a tie; "*" matches any run of characters
 * and a final "$" anchors the end. Pure. What the fetcher could not read is decided by the caller:
 * a missing file (4xx) allows everything, an unreachable one (5xx, a refused or failed fetch)
 * allows nothing.
 */

/** The name the import gives itself in its User-Agent and looks for in robots.txt. */
export const ROBOTS_TOKEN = "gandalfsetup";

interface Rule {
	readonly allow: boolean;
	readonly pattern: string;
}

export interface Robots {
	readonly rules: readonly Rule[];
}

/** Everything allowed: no file. */
export const ALLOW_ALL: Robots = Object.freeze({ rules: [] });
/** Nothing allowed: the file could not be read. */
export const DISALLOW_ALL: Robots = Object.freeze({
	rules: [{ allow: false, pattern: "/" }],
});

/** The most of a robots.txt that is read (RFC 9309 asks for at least 500 KiB; the fetcher caps). */
const MAX_LINES = 5000;

export function parseRobots(text: string): Robots {
	type Group = { agents: string[]; rules: Rule[] };
	const groups: Group[] = [];
	let current: Group | undefined;
	let lastWasAgent = false;
	for (const line of text.split(/\r\n|\r|\n/).slice(0, MAX_LINES)) {
		const body = line.replace(/#.*$/, "").trim();
		const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(body);
		if (m === null) continue;
		const key = (m[1] ?? "").toLowerCase();
		const value = (m[2] ?? "").trim();
		if (key === "user-agent") {
			if (current === undefined || !lastWasAgent) {
				current = { agents: [], rules: [] };
				groups.push(current);
			}
			current.agents.push(value.toLowerCase());
			lastWasAgent = true;
			continue;
		}
		lastWasAgent = false;
		if (current === undefined) continue;
		if (key === "allow" || key === "disallow") {
			// An empty disallow allows everything: it adds no rule.
			if (value === "") continue;
			current.rules.push({ allow: key === "allow", pattern: value });
		}
	}
	const ours = groups.filter((g) =>
		g.agents.some((agent) => agent === ROBOTS_TOKEN),
	);
	const chosen =
		ours.length > 0 ? ours : groups.filter((g) => g.agents.includes("*"));
	return { rules: chosen.flatMap((g) => g.rules) };
}

/** Percent-encoding made the same on both sides, so /a%2fb and /a%2Fb compare equal. */
const normal = (text: string): string =>
	text.replace(/%[0-9a-f]{2}/gi, (code) => code.toUpperCase());

function matches(pattern: string, path: string): boolean {
	const anchored = pattern.endsWith("$");
	const parts = normal(anchored ? pattern.slice(0, -1) : pattern).split("*");
	const first = parts[0] ?? "";
	if (!path.startsWith(first)) return false;
	if (parts.length === 1) return anchored ? path === first : true;
	let at = first.length;
	// The middle parts, each as early as it can be: that leaves the most room for the rest.
	for (const part of parts.slice(1, -1)) {
		const found = path.indexOf(part, at);
		if (found < 0) return false;
		at = found + part.length;
	}
	const last = parts[parts.length - 1] ?? "";
	if (anchored) return path.endsWith(last) && path.length - last.length >= at;
	return path.indexOf(last, at) >= 0;
}

/** Whether a path (with its query) may be read. */
export function robotsAllow(robots: Robots, pathAndQuery: string): boolean {
	const path = normal(pathAndQuery === "" ? "/" : pathAndQuery);
	let best: Rule | undefined;
	for (const rule of robots.rules) {
		if (!matches(rule.pattern, path)) continue;
		const longer =
			best === undefined ||
			rule.pattern.length > best.pattern.length ||
			(rule.pattern.length === best.pattern.length && rule.allow);
		if (longer) best = rule;
	}
	return best?.allow ?? true;
}
