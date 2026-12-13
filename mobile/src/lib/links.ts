import type { NeedsYou, TabLink } from "../api/types";

/** Where a link from the computer goes. Unknown tabs fall back to Today. */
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
			return id ? `/invoices/${id}` : "/money";
		case "ask":
			return "/ask";
		default:
			return "/";
	}
}

/**
 * Where a "needs you" card goes. As built, tasks and callbacks link to the inbox with no id and
 * questions to Ask; the phone sends tasks to the Tasks list, where they can be closed.
 */
export function needHref(n: Pick<NeedsYou, "kind" | "link">): string {
	if ((n.kind === "task" || n.kind === "callback") && !n.link.id) return "/tasks";
	return hrefFor(n.link);
}
