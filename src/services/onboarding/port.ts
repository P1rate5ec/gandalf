import type { SetupView } from "../../domain/onboarding/setup.js";
import type {
	FactForReview,
	ImportSummary,
	Skipped,
} from "./website_import.js";

/*
 * Setup as the inspection pages reach it (D-164): through a port, as the writing style is
 * (services/style_port.ts), so nothing in src/http/admin writes the business file or imports the
 * owner's side. src/cli/onboard_port.ts makes the one implementation; src/cli/admin_server.ts
 * hands it in.
 */

export type Decided =
	| { readonly ok: true; readonly note: string }
	| { readonly ok: false; readonly words: string };

export interface OnboardPort {
	/** Whether reading a website is set up on this computer (ONBOARD_WEBSITE=on). */
	readonly reads_websites: boolean;
	setup(): Promise<SetupView>;
	latest(): Promise<{
		summary: ImportSummary;
		facts: readonly FactForReview[];
	} | null>;
	read(
		address: string,
	): Promise<
		| { readonly ok: true; readonly skipped: readonly Skipped[] }
		| { readonly ok: false; readonly words: string }
	>;
	accept(
		proposal_id: string,
		path: string,
		value_json: string,
	): Promise<Decided>;
	reject(proposal_id: string): Promise<Decided>;
}
