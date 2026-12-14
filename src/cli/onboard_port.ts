import type { WebsiteFetcher } from "../adapters/website/port.js";
import { RESTART_NOTE } from "../config/business_file.js";
import type { ServiceDeps } from "../services/deps.js";
import type { OnboardPort } from "../services/onboarding/port.js";
import { setupStatus } from "../services/onboarding/setup_status.js";
import {
	type FactPointer,
	IMPORT_FAILURE_WORDS,
	importWebsite,
	latestImport,
	websiteProposal,
} from "../services/onboarding/website_import.js";
import { confirmFact, declineFact } from "../services/owner/facts_apply.js";

/** Setup for the record pages (D-164): they import none of the owner's side. */

const REFUSED: Readonly<Record<string, string>> = {
	not_found: "There is no such fact.",
	not_open: "This fact was already decided or replaced by a newer one.",
	changed: "This fact changed since it was shown. Look again.",
	missing: "The business file is not there.",
	client_file:
		"This computer's business setting names the client's own file, which only the onboarding command with its client-file switch writes.",
	invalid: "The business file would not be valid with this fact.",
	busy: "The business file is being written. Try again.",
};

export function onboardPort(o: {
	services: ServiceDeps;
	file: string;
	website: WebsiteFetcher | undefined;
	pointer?: FactPointer | undefined;
}): OnboardPort {
	const { services, file, website } = o;
	let reading = false;
	return {
		reads_websites: website !== undefined,
		setup: () => setupStatus(services, file),
		latest: () => latestImport(services, file),
		read: async (address) => {
			if (website === undefined)
				return {
					ok: false,
					words: "Reading a website is not set up on this computer.",
				};
			if (reading)
				return {
					ok: false,
					words: "A website is being read already. Wait for it.",
				};
			reading = true;
			try {
				const done = await importWebsite(
					{ ...services, fetcher: website, pointer: o.pointer },
					{ address, file },
				);
				return done.ok
					? { ok: true, skipped: done.value.skipped }
					: { ok: false, words: IMPORT_FAILURE_WORDS[done.error.code] };
			} finally {
				reading = false;
			}
		},
		accept: async (proposal_id, path, value_json) => {
			const row = await websiteProposal(services, proposal_id);
			if (row === undefined)
				return { ok: false, words: REFUSED.not_found ?? "" };
			const done = await confirmFact(services, {
				proposal_id: row.id,
				path,
				value_json,
				file,
			});
			return done.ok
				? { ok: true, note: `Saved. ${RESTART_NOTE}` }
				: { ok: false, words: REFUSED[done.error.code] ?? "Not saved." };
		},
		reject: async (proposal_id) => {
			const row = await websiteProposal(services, proposal_id);
			if (row === undefined)
				return { ok: false, words: REFUSED.not_found ?? "" };
			const done = await declineFact(services, row.id);
			return done.ok
				? { ok: true, note: "Not saved. The business file is unchanged." }
				: { ok: false, words: REFUSED.not_open ?? "" };
		},
	};
}
