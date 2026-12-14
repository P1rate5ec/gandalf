import type { NeedsYou, TabLink } from "../api/types";

/** Where a link from the computer goes. Unknown tabs fall back to Home ("/", the conversation, which shows what needs you). */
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
		// A customer's answer on an estimate link (D-166): the estimate, or the answers list.
		case "quotes":
			return id ? `/estimates/${id}` : "/quotes/answers";
		// Lists without a page per item: the list, where the item can be acted on.
		case "tasks":
			return "/tasks";
		case "alerts":
			return "/alerts";
		case "unanswered":
			return "/unanswered";
		case "reviews":
			return "/reviews";
		default:
			return "/";
	}
}

/**
 * Where a "needs you" card goes. Since 2026-12-13 tasks and callbacks link to `tasks` with the
 * task id; a computer from before that date linked them to `inbox` with no id, which still goes to
 * the Tasks list.
 */
export function needHref(n: Pick<NeedsYou, "kind" | "link">): string {
	if ((n.kind === "task" || n.kind === "callback") && n.link.tab === "inbox" && !n.link.id) return "/tasks";
	return hrefFor(n.link);
}
