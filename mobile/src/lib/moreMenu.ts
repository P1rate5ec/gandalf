import type { IconName } from "../ui/components";

/**
 * The More tab's places. Contract v2 adds calls, contacts, leads, tasks, estimate and invoice
 * actions and stock intake by camera: each becomes one entry here plus one route under src/app/
 * (and one method in src/api/client.ts). `needs` names the contract version a place requires, so
 * a phone paired to an older computer can hide what it can't use.
 */
export type MorePlace = { key: string; title: string; detail: string; icon: IconName; href: string; needs: 1 | 2 };

export const MORE_PLACES: MorePlace[] = [
	{ key: "jobs", title: "Jobs", detail: "Every job, with estimates, invoices and photos", icon: "hammer-outline", href: "/jobs", needs: 1 },
	{ key: "money", title: "Money", detail: "What you're owed, what's late, invoices", icon: "cash-outline", href: "/money", needs: 1 },
	{ key: "stock", title: "Stock", detail: "Items you're reselling, offers and holds", icon: "cube-outline", href: "/stock", needs: 1 },
	{ key: "automations", title: "Automations", detail: "Follow-ups Gandalf runs for you, on or off", icon: "repeat-outline", href: "/automations", needs: 1 },
	{ key: "settings", title: "Settings", detail: "Your computer, simulation, unpair", icon: "settings-outline", href: "/settings", needs: 1 },
];

export const CONTRACT_VERSION = 1;

export function placesFor(version: number = CONTRACT_VERSION): MorePlace[] {
	return MORE_PLACES.filter((p) => p.needs <= version);
}
