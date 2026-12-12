import type { TabLink } from "../api/types";

/** Where a "needs you" card or an event goes. Unknown tabs fall back to Today. */
export function hrefFor(link: TabLink): string {
	const id = link.id ? encodeURIComponent(link.id) : null;
	switch (link.tab) {
		case "approve":
			return "/approve";
		case "inbox":
			return id ? `/thread/${id}` : "/inbox";
		case "jobs":
			return id ? `/jobs/${id}` : "/jobs";
		case "money":
			return "/money";
		case "ask":
			return "/ask";
		default:
			return "/";
	}
}
