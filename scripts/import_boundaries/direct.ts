/**
 * The direct (one-edge) rules (D-030, BC-8; review BR-3): what an import from one file to one
 * target breaks, from the tables in rules.ts.
 */
import {
	DB_PACKAGE_PATTERNS,
	DOMAIN_ALLOWED_PACKAGES,
	DOMAIN_BUILTIN_EXCEPTIONS,
	EVALS_CLIS,
	EVALS_FOLDER,
	EVALS_IMPORT_EXCEPTIONS,
	isUnder,
	PACKAGE_ALLOW_LIST,
	VENDOR_PATTERNS,
	VOICE_LOOP_CLI,
	VOICE_LOOP_FOLDER,
} from "./rules.js";

/** What an import edge points at, as the direct rules see it. Paths are src-relative, lower case. */
export type EdgeTarget =
	| { readonly kind: "src"; readonly path: string }
	| { readonly kind: "outside" }
	| { readonly kind: "package"; readonly name: string }
	| { readonly kind: "builtin"; readonly name: string };

const isAdapterPort = (path: string): boolean =>
	isUnder(path, "adapters") && /(^|\/)port\.(?:d\.)?[mc]?ts$/.test(path);

/** The direct (one-edge) rules an import from `from` (src-relative, lower case) to `target` breaks. */
export function directRules(from: string, target: EdgeTarget): string[] {
	const broken: string[] = [];
	const local = target.kind === "src" || target.kind === "outside";
	const to = (...prefixes: string[]): boolean =>
		target.kind === "src" && prefixes.some((p) => isUnder(target.path, p));
	const port = target.kind === "src" && isAdapterPort(target.path);

	if (isUnder(from, "domain")) {
		const ok =
			target.kind === "src"
				? isUnder(target.path, "domain")
				: target.kind === "package"
					? DOMAIN_ALLOWED_PACKAGES.has(target.name)
					: target.kind === "builtin" &&
						DOMAIN_BUILTIN_EXCEPTIONS.some(
							(e) => e.from === from && e.builtin === target.name,
						);
		if (!ok) broken.push("domain-pure");
	}
	if (
		isUnder(from, "services") &&
		local &&
		!(to("domain", "db", "services", "config") || port)
	)
		broken.push("services-layer");
	if (
		isUnder(from, "tools") &&
		local &&
		!(to("services", "domain", "tools", "config") || port)
	)
		broken.push("tools-layer");
	if (
		isUnder(from, "http/admin") &&
		local &&
		!(to("services", "domain", "config", "http/admin") || port)
	)
		broken.push("http-admin-layer");
	if (
		isUnder(from, "http/brain") &&
		local &&
		!(
			to(
				"services",
				"domain",
				"config",
				"receptionist",
				"tools",
				"http/brain",
				"http/shared",
			) || port
		)
	)
		broken.push("http-brain-layer");
	if (
		isUnder(from, "http/phone") &&
		local &&
		!(to("services", "domain", "config", "http/phone") || port)
	)
		broken.push("http-phone-layer");
	if (
		isUnder(from, "http/carrier") &&
		local &&
		!(to("services", "domain", "config", "http/carrier", "http/shared") || port)
	)
		broken.push("http-carrier-layer");
	if (
		isUnder(from, "http/site") &&
		local &&
		!(to("services", "domain", "config", "http/site", "http/shared") || port)
	)
		broken.push("http-site-layer");
	if (isUnder(from, "http/shared") && local && !(to("http/shared") || port))
		broken.push("http-shared-layer");
	if (
		to("services/owner") &&
		!["services/owner", "owner", "tools/owner", "cli"].some((p) =>
			isUnder(from, p),
		)
	)
		broken.push("owner-services-only");
	if (
		to(EVALS_FOLDER) &&
		!isUnder(from, EVALS_FOLDER) &&
		!EVALS_CLIS.includes(from) &&
		!EVALS_IMPORT_EXCEPTIONS.some(
			(e) =>
				isUnder(from, e.from) && target.kind === "src" && target.path === e.to,
		)
	)
		broken.push("evals-only-from-eval-cli");
	// The voice harness: nothing of the project goes in, and only its own command reaches it.
	const fromVoice = isUnder(from, VOICE_LOOP_FOLDER);
	if (
		(fromVoice && target.kind === "src" && !to(VOICE_LOOP_FOLDER)) ||
		(to(VOICE_LOOP_FOLDER) && !fromVoice && from !== VOICE_LOOP_CLI)
	)
		broken.push("voice-loop-isolated");
	if (target.kind === "outside") broken.push("import-leaves-src");
	if (target.kind === "package") {
		if (
			!isUnder(from, "adapters") &&
			VENDOR_PATTERNS.some((p) => p.test(target.name))
		)
			broken.push("vendor-sdk-only-in-adapters");
		if (
			!(isUnder(from, "db") || isUnder(from, "services")) &&
			DB_PACKAGE_PATTERNS.some((p) => p.test(target.name))
		)
			broken.push("db-packages-only-in-db-and-services");
		// The allow-list speaks only where no more specific package rule has (BR-3).
		if (broken.length === 0 && !packageAllowed(from, target.name))
			broken.push("package-not-allowed");
	}
	return broken;
}

/** Whether the allow-list row of `from` (src-relative, lower case) or a parent names `name`. */
export function packageAllowed(from: string, name: string): boolean {
	return Object.entries(PACKAGE_ALLOW_LIST).some(
		([folder, names]) => isUnder(from, folder) && names.includes(name),
	);
}
