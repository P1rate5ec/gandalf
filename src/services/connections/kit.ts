import type { BusinessProfileFactory } from "../../adapters/google_business/port.js";
import type { CalendarFactory } from "../../adapters/google_calendar/port.js";
import type { GmailFactory } from "../../adapters/google_gmail/port.js";
import type {
	GrantVault,
	OAuthClient,
	OAuthProvider,
} from "../../adapters/oauth/port.js";
import type { QuickBooksFactory } from "../../adapters/quickbooks/port.js";
import type { ConnectionName } from "../../domain/connections/index.js";

/*
 * Everything an owner process needs to reach a connected service (D-157), wired by its entrypoint
 * (src/cli/connections_kit.ts): the vault of grants, the two authorization servers with the owner's
 * own OAuth clients, and a maker for each API. Tests hand in fakes. A process without a kit can show
 * and switch connections but not read, revoke or draft.
 */

export interface VendorAuth {
	readonly provider: OAuthProvider;
	/** The owner's client, read from his file or environment each time; undefined when not set up. */
	readonly client: () => OAuthClient | undefined;
}

export interface ConnectionsKit {
	readonly vault: GrantVault;
	readonly google: VendorAuth;
	readonly intuit: VendorAuth;
	readonly gmail: GmailFactory;
	readonly calendar: CalendarFactory;
	readonly quickbooks: QuickBooksFactory;
	/** Google Business Profile: accounts, locations, reviews and approved replies (D-167). */
	readonly business_profile: BusinessProfileFactory;
}

export const vendorOf = (name: ConnectionName): "google" | "intuit" =>
	name === "quickbooks" ? "intuit" : "google";

export const authOf = (
	kit: ConnectionsKit,
	name: ConnectionName,
): VendorAuth => (vendorOf(name) === "intuit" ? kit.intuit : kit.google);
