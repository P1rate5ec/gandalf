/**
 * Deterministic import-boundary check for src/ (spec R-16, architecture "Modules").
 * Usage: tsx scripts/check_import_boundaries.ts [projectRoot]
 * Exit 0 when clean; exit 1 listing each violation as `file -> imported (rule)`.
 */
import { readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export interface Violation {
	/** Importing file, relative to the project root, posix separators. */
	readonly file: string;
	/** Resolved src-relative target for relative imports, the specifier otherwise. */
	readonly imported: string;
	readonly rule: string;
}

export function formatViolation(violation: Violation): string {
	return `${violation.file} -> ${violation.imported} (${violation.rule})`;
}

// ---------------------------------------------------------------------------
// Specifier extraction: a small lexer so comments, strings, template text and
// regex literals can never produce false imports.
// ---------------------------------------------------------------------------

type Token =
	| { readonly kind: "word"; readonly value: string }
	| { readonly kind: "string"; readonly value: string }
	| { readonly kind: "punct"; readonly value: string };

const ID_START = /[A-Za-z_$]/;
const ID_PART = /[A-Za-z0-9_$]/;
const REGEX_PRECEDED_BY_WORD = new Set([
	"return",
	"typeof",
	"case",
	"in",
	"of",
	"delete",
	"void",
	"throw",
	"new",
	"else",
	"do",
	"yield",
	"await",
]);

function tokenize(source: string): Token[] {
	const tokens: Token[] = [];
	let i = 0;
	const n = source.length;

	const skipTemplate = (): void => {
		// source[i] is the opening backtick
		i++;
		while (i < n) {
			const c = source[i];
			if (c === "\\") i += 2;
			else if (c === "`") {
				i++;
				return;
			} else if (c === "$" && source[i + 1] === "{") {
				i += 2;
				let depth = 1;
				while (i < n && depth > 0) {
					const d = source[i];
					if (d === "{") depth++;
					else if (d === "}") depth--;
					else if (d === "`") {
						skipTemplate();
						continue;
					} else if (d === '"' || d === "'") {
						readString(d);
						continue;
					}
					i++;
				}
			} else i++;
		}
	};

	const readString = (quote: string): string => {
		i++;
		let value = "";
		while (i < n && source[i] !== quote && source[i] !== "\n") {
			if (source[i] === "\\") {
				value += source[i + 1] ?? "";
				i += 2;
			} else {
				value += source[i];
				i++;
			}
		}
		i++;
		return value;
	};

	const regexAllowed = (): boolean => {
		const prev = tokens[tokens.length - 1];
		if (prev === undefined) return true;
		if (prev.kind === "string") return false;
		if (prev.kind === "word") return REGEX_PRECEDED_BY_WORD.has(prev.value);
		return !(prev.value === ")" || prev.value === "]" || prev.value === "}");
	};

	while (i < n) {
		const c = source[i] as string;
		const next = source[i + 1];
		if (/\s/.test(c)) i++;
		else if (c === "/" && next === "/") {
			while (i < n && source[i] !== "\n") i++;
		} else if (c === "/" && next === "*") {
			const end = source.indexOf("*/", i + 2);
			i = end === -1 ? n : end + 2;
		} else if (c === '"' || c === "'") {
			tokens.push({ kind: "string", value: readString(c) });
		} else if (c === "`") {
			skipTemplate();
			tokens.push({ kind: "string", value: "" }); // opaque, never a specifier
		} else if (c === "/" && regexAllowed()) {
			i++;
			let inClass = false;
			while (i < n && source[i] !== "\n") {
				const d = source[i];
				if (d === "\\") i++;
				else if (d === "[") inClass = true;
				else if (d === "]") inClass = false;
				else if (d === "/" && !inClass) break;
				i++;
			}
			i++;
			while (i < n && ID_PART.test(source[i] as string)) i++;
			tokens.push({ kind: "punct", value: "regex" });
		} else if (ID_START.test(c)) {
			const start = i;
			while (i < n && ID_PART.test(source[i] as string)) i++;
			tokens.push({ kind: "word", value: source.slice(start, i) });
		} else {
			tokens.push({ kind: "punct", value: c });
			i++;
		}
	}
	return tokens;
}

/** Module specifiers of import / export-from / dynamic import / require, in source order. */
export function extractModuleSpecifiers(source: string): string[] {
	const tokens = tokenize(source);
	const found: string[] = [];
	const at = (index: number): Token | undefined => tokens[index];

	for (let index = 0; index < tokens.length; index++) {
		const token = tokens[index] as Token;
		if (token.kind !== "word") continue;
		const prev = at(index - 1);
		if (prev?.kind === "punct" && prev.value === ".") continue; // obj.import / obj.export

		if (token.value === "import" || token.value === "export") {
			const following = at(index + 1);
			if (token.value === "import" && following?.kind === "string") {
				found.push(following.value);
				continue;
			}
			if (token.value === "import" && following?.value === "(") {
				const arg = at(index + 2);
				if (arg?.kind === "string") found.push(arg.value);
				continue;
			}
			// import ... from "x"  |  export ... from "x": scan to `from <string>`.
			let depth = 0;
			for (let j = index + 1; j < tokens.length; j++) {
				const t = tokens[j] as Token;
				if (t.kind === "punct") {
					if (t.value === "{") depth++;
					else if (t.value === "}") depth--;
					else if (t.value === ";" && depth === 0) break;
				} else if (t.kind === "word" && depth === 0) {
					if (t.value === "from") {
						const spec = at(j + 1);
						if (spec?.kind === "string") found.push(spec.value);
						break;
					}
					if (
						token.value === "export" &&
						[
							"const",
							"let",
							"var",
							"function",
							"class",
							"default",
							"enum",
							"interface",
							"async",
							"declare",
							"abstract",
							"namespace",
						].includes(t.value)
					)
						break;
				}
			}
		} else if (token.value === "require") {
			const open = at(index + 1);
			const arg = at(index + 2);
			if (open?.value === "(" && arg?.kind === "string") found.push(arg.value);
		}
	}
	return found;
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

const DOMAIN_ALLOWED_PACKAGES = new Set(["zod", "libphonenumber-js", "yaml"]);
const VENDOR_PATTERNS: readonly RegExp[] = [
	/^@anthropic-ai\//,
	/^openai(\/|$)/,
	/^twilio(\/|$)/,
	/^telnyx(\/|$)/,
	/^livekit[^/]*(\/|$)/,
	/^@livekit\//,
	/^@deepgram\//,
	/^elevenlabs(\/|$)/,
	/^@elevenlabs\//,
	/^@cartesia\//,
	/^stripe(\/|$)/,
	/^@google\//,
	/^googleapis(\/|$)/,
];
const DB_PACKAGE_PATTERNS: readonly RegExp[] = [
	/^pg(\/|$)/,
	/^@electric-sql\/pglite(\/|$)/,
	/^drizzle-orm[^/]*(\/|$)/,
];
const BUILTINS = new Set(builtinModules);

type Target =
	| { readonly kind: "src"; readonly path: string } // src-relative posix, .ts
	| { readonly kind: "outside"; readonly path: string }
	| {
			readonly kind: "package";
			readonly name: string;
			readonly specifier: string;
	  };

const isUnder = (path: string, prefix: string): boolean =>
	path === prefix || path.startsWith(`${prefix}/`);

function packageName(specifier: string): string {
	const parts = specifier.split("/");
	return specifier.startsWith("@")
		? parts.slice(0, 2).join("/")
		: (parts[0] ?? specifier);
}

function resolveTarget(fileInSrc: string, specifier: string): Target {
	if (specifier.startsWith(".")) {
		const resolved = posix.normalize(
			posix.join(posix.dirname(fileInSrc), specifier),
		);
		const asTs = resolved.replace(/\.(js|mjs|cjs)$/, ".ts");
		return resolved.startsWith("..")
			? { kind: "outside", path: asTs }
			: { kind: "src", path: asTs };
	}
	if (specifier.startsWith("node:") || BUILTINS.has(specifier)) {
		return { kind: "package", name: specifier, specifier };
	}
	return { kind: "package", name: packageName(specifier), specifier };
}

const isAdapterPort = (path: string): boolean =>
	isUnder(path, "adapters") && /(^|\/)port\.ts$/.test(path);

function ruleViolations(fileInSrc: string, target: Target): string[] {
	const rules: string[] = [];
	const inDomain = isUnder(fileInSrc, "domain");
	const inServices = isUnder(fileInSrc, "services");
	const inTools = isUnder(fileInSrc, "tools");
	const inAdapters = isUnder(fileInSrc, "adapters");
	const inDbOrServices = isUnder(fileInSrc, "db") || inServices;

	if (inDomain) {
		const ok =
			target.kind === "src"
				? isUnder(target.path, "domain")
				: target.kind === "package" && DOMAIN_ALLOWED_PACKAGES.has(target.name);
		if (!ok) rules.push("domain-pure");
	}
	if (inServices && (target.kind === "src" || target.kind === "outside")) {
		const ok =
			target.kind === "src" &&
			(isUnder(target.path, "domain") ||
				isUnder(target.path, "db") ||
				isUnder(target.path, "services") ||
				isUnder(target.path, "config") ||
				isAdapterPort(target.path));
		if (!ok) rules.push("services-layer");
	}
	const publicSide =
		isUnder(fileInSrc, "tools/public") ||
		isUnder(fileInSrc, "receptionist") ||
		isUnder(fileInSrc, "http/brain") ||
		isUnder(fileInSrc, "simulator");
	if (
		publicSide &&
		target.kind === "src" &&
		(isUnder(target.path, "tools/owner") || isUnder(target.path, "owner"))
	) {
		rules.push("no-owner-from-public");
	}
	if (inTools && (target.kind === "src" || target.kind === "outside")) {
		const ok =
			target.kind === "src" &&
			(isUnder(target.path, "services") ||
				isUnder(target.path, "domain") ||
				isUnder(target.path, "tools") ||
				isUnder(target.path, "config") ||
				isAdapterPort(target.path));
		if (!ok) rules.push("tools-layer");
	}
	if (
		isUnder(fileInSrc, "http/admin") &&
		(target.kind === "src" || target.kind === "outside")
	) {
		// The inspection UI reads through services; it never touches tables or call-handling code.
		const ok =
			target.kind === "src" &&
			(isUnder(target.path, "services") ||
				isUnder(target.path, "domain") ||
				isUnder(target.path, "config") ||
				isUnder(target.path, "http/admin") ||
				isAdapterPort(target.path));
		if (!ok) rules.push("http-admin-layer");
	}
	if (
		isUnder(fileInSrc, "http/brain") &&
		(target.kind === "src" || target.kind === "outside")
	) {
		// The public brain API reaches the receptionist, its services and tools; never tables, vendors, the simulator or the admin UI.
		const ok =
			target.kind === "src" &&
			(isUnder(target.path, "services") ||
				isUnder(target.path, "domain") ||
				isUnder(target.path, "config") ||
				isUnder(target.path, "receptionist") ||
				isUnder(target.path, "tools") ||
				isUnder(target.path, "http/brain") ||
				isUnder(target.path, "http/shared") ||
				isAdapterPort(target.path));
		if (!ok) rules.push("http-brain-layer");
	}
	if (
		isUnder(fileInSrc, "http/shared") &&
		(target.kind === "src" || target.kind === "outside")
	) {
		// Helpers shared by the HTTP surfaces know nothing of either surface.
		const ok =
			target.kind === "src" &&
			(isUnder(target.path, "http/shared") || isAdapterPort(target.path));
		if (!ok) rules.push("http-shared-layer");
	}
	if (
		target.kind === "src" &&
		isUnder(target.path, "services/owner") &&
		!(
			isUnder(fileInSrc, "services/owner") ||
			isUnder(fileInSrc, "owner") ||
			isUnder(fileInSrc, "tools/owner") ||
			isUnder(fileInSrc, "cli")
		)
	) {
		// Owner-only services (policy activation): reachable from the owner side and commands only.
		rules.push("owner-services-only");
	}
	if (target.kind === "package") {
		if (!inAdapters && VENDOR_PATTERNS.some((p) => p.test(target.specifier))) {
			rules.push("vendor-sdk-only-in-adapters");
		}
		if (
			!inDbOrServices &&
			DB_PACKAGE_PATTERNS.some((p) => p.test(target.specifier))
		) {
			rules.push("db-packages-only-in-db-and-services");
		}
	}
	return rules;
}

function listTypeScriptFiles(dir: string): string[] {
	const files: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) files.push(...listTypeScriptFiles(full));
		else if (entry.isFile() && /\.(ts|mts|cts)$/.test(entry.name))
			files.push(full);
	}
	return files.sort();
}

/** Check every .ts file under <projectRoot>/src. A missing src directory is an error. */
export function checkImportBoundaries(projectRoot: string): Violation[] {
	const srcDir = join(projectRoot, "src");
	const violations: Violation[] = [];
	for (const absolute of listTypeScriptFiles(srcDir)) {
		const fileInSrc = relative(srcDir, absolute).split(sep).join("/");
		const file = `src/${fileInSrc}`;
		for (const specifier of extractModuleSpecifiers(
			readFileSync(absolute, "utf8"),
		)) {
			const target = resolveTarget(fileInSrc, specifier);
			const imported =
				target.kind === "src"
					? `src/${target.path}`
					: target.kind === "outside"
						? target.path
						: target.specifier;
			for (const rule of ruleViolations(fileInSrc, target)) {
				violations.push({ file, imported, rule });
			}
		}
	}
	return violations;
}

function main(): void {
	const root = resolve(
		process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), ".."),
	);
	const violations = checkImportBoundaries(root);
	if (violations.length === 0) {
		process.stdout.write("import boundaries: ok\n");
		return;
	}
	for (const violation of violations)
		process.stderr.write(`${formatViolation(violation)}\n`);
	process.stderr.write(
		`import boundaries: ${violations.length} violation(s)\n`,
	);
	process.exitCode = 1;
}

if (
	process.argv[1] !== undefined &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	main();
}
