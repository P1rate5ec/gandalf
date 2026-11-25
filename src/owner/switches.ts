/** What each of the assistant's own switches accepts; "off" and nothing at all are off. */
const ACCEPTS: Readonly<Record<string, string>> = {
	OWNER_AGENT_SHELL: "sandbox",
	OWNER_AGENT_BROWSER: "chrome",
	OWNER_AGENT_COMPUTER: "mac",
	OWNER_AGENT_SKILL_SEARCH: "github",
	OWNER_STOCK_DESCRIBER: "anthropic",
};

/** One line per switch with a value it does not know, saying what it accepts; never the value. */
export function ownerSwitchProblems(
	env: Readonly<Record<string, string | undefined>>,
): string[] {
	return Object.entries(ACCEPTS).flatMap(([name, value]) => {
		const set = env[name] ?? "";
		return set === "" || set === "off" || set === value
			? []
			: [`${name} has an invalid value: it accepts ${value} or off`];
	});
}
