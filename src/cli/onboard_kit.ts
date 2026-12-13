import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import type { LlmClient } from "../adapters/llm/port.js";
import { ChildPractice } from "../adapters/practice/child.js";
import type { PracticeRunner } from "../adapters/practice/port.js";
import { HttpsFetcher } from "../adapters/website/https.js";
import type { WebsiteFetcher } from "../adapters/website/port.js";
import { ModelPointer } from "../services/onboarding/model_pointer.js";
import type { FactPointer } from "../services/onboarding/website_import.js";

/*
 * What setup needs on the owner's side (D-164), from the environment:
 *   ONBOARD_WEBSITE=on     reading the owner's website is allowed (off by default: nothing is
 *                          fetched until Bobby turns it on)
 *   ONBOARD_MODEL_READ=on  a model also points at words on those pages (off by default; needs the
 *                          owner's model set up); its pointers are checked before use
 * Practice calls are simulations and always available where the business file is named.
 */

export interface OnboardKit {
	readonly website: WebsiteFetcher | undefined;
	readonly fact_pointer: FactPointer | undefined;
	readonly practice: PracticeRunner | undefined;
	readonly problems: readonly string[];
}

const onOff = (
	value: string | undefined,
	name: string,
	problems: string[],
): boolean => {
	if (value === undefined || value === "" || value === "off") return false;
	if (value === "on") return true;
	problems.push(`${name} must be on or off`);
	return false;
};

export function onboardKit(
	env: Readonly<Record<string, string | undefined>>,
	o: { repo: string; business_file: string; llm?: LlmClient | undefined },
): OnboardKit {
	const problems: string[] = [];
	const website = onOff(env.ONBOARD_WEBSITE, "ONBOARD_WEBSITE", problems);
	const model = onOff(env.ONBOARD_MODEL_READ, "ONBOARD_MODEL_READ", problems);
	if (model && !website)
		problems.push("ONBOARD_MODEL_READ=on needs ONBOARD_WEBSITE=on");
	if (model && o.llm === undefined)
		problems.push("ONBOARD_MODEL_READ=on needs the owner's model to be set up");
	let repo = resolve(o.repo);
	try {
		repo = realpathSync(repo);
	} catch {
		// The folder as given; the child process will say if it is not there.
	}
	return {
		website: website ? new HttpsFetcher() : undefined,
		fact_pointer:
			model && o.llm !== undefined ? new ModelPointer(o.llm) : undefined,
		practice: new ChildPractice({
			repo,
			business_file: resolve(o.repo, o.business_file),
			env,
		}),
		problems,
	};
}

/** The website reader alone, for the record pages (they use no model): on only with ONBOARD_WEBSITE=on. */
export function websiteReader(
	env: Readonly<Record<string, string | undefined>>,
): { website: WebsiteFetcher | undefined; problems: string[] } {
	const problems: string[] = [];
	const on = onOff(env.ONBOARD_WEBSITE, "ONBOARD_WEBSITE", problems);
	return { website: on ? new HttpsFetcher() : undefined, problems };
}
