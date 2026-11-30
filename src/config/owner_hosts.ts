/**
 * D-134 (1): the hosts the owner agent may open a page on under the task's one yes, without a
 * per-act yes. One exact host name per entry: lower-case, no scheme, port, path, wildcard,
 * leading dot, address literal or punycode; a subdomain or the parent of an entry is not on the
 * list. Every other host is asked, and the owner's exact yes to a page on it covers that host
 * for that task's grant only. Empty until Bobby names the client's suppliers and sites
 * (docs/decisions/open_questions.md): until then every page is asked.
 */
export const OWNER_ALLOWED_HOSTS: readonly string[] = Object.freeze([]);
