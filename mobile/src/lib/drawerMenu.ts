import type { IconName } from "../ui/components";
import { groupsFor, type MorePlace, speaksCore } from "./moreMenu";

/*
 * The side drawer's places (D-170). The core places (Today, Inbox, Approvals) come first, then the
 * places Bobby uses most, in his order, then every other place from `moreMenu.ts` in its groups.
 * Nothing is listed twice and nothing is listed here by hand beyond the core three and the pinned
 * keys: a place another branch adds to `MORE_GROUPS` shows in the drawer by itself.
 */

export type DrawerPlace = { key: string; title: string; icon: IconName; href: string; badge?: "approvals" };
export type DrawerSection = { title: string | null; places: DrawerPlace[] };

/** Today, Inbox and Approvals need contract v1 (the app's core). */
export const CORE_PLACES: DrawerPlace[] = [
	{ key: "today", title: "Today", icon: "sunny-outline", href: "/today" },
	{ key: "inbox", title: "Inbox", icon: "chatbubbles-outline", href: "/inbox" },
	{ key: "approvals", title: "Approvals", icon: "checkmark-circle-outline", href: "/approve", badge: "approvals" },
];

/** Pinned right under the core, in this order, when the computer serves them. */
export const PINNED_KEYS = ["jobs", "money", "stock", "routines", "connections", "settings"] as const;

function asDrawer(p: MorePlace): DrawerPlace {
	return { key: p.key, title: p.title, icon: p.icon, href: p.href };
}

export function drawerSections(versions: readonly number[] | null): DrawerSection[] {
	const groups = groupsFor(versions);
	const served = groups.flatMap((g) => g.places);
	const byKey = new Map(served.map((p) => [p.key, p]));
	const pinned = PINNED_KEYS.map((k) => byKey.get(k)).filter((p): p is MorePlace => !!p);
	const pinnedKeys = new Set(pinned.map((p) => p.key));
	const core = speaksCore(versions as number[] | null) ? CORE_PLACES : [];
	const sections: DrawerSection[] = [{ title: null, places: [...core, ...pinned.map(asDrawer)] }];
	for (const g of groups) {
		const rest = g.places.filter((p) => !pinnedKeys.has(p.key)).map(asDrawer);
		if (rest.length > 0) sections.push({ title: g.title, places: rest });
	}
	return sections.filter((s) => s.places.length > 0);
}

/** Every place the drawer lists, flat. */
export function drawerPlaces(versions: readonly number[] | null): DrawerPlace[] {
	return drawerSections(versions).flatMap((s) => s.places);
}
