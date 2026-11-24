/**
 * Which workspace paths a tool may name. Text rules only: symlinks and what is really on
 * disk are the workspace adapter's check.
 */

/** Names of files and folders that hold secrets, one path segment at a time. */
const SECRET_SEGMENT: readonly RegExp[] = [
	/^\.env(\..*)?$/i,
	/^\.envrc$/i,
	/^\.(ssh|gnupg|aws|azure|kube|docker|config\.gcloud)$/i,
	/^id_(rsa|dsa|ecdsa|ed25519)(\..*)?$/i,
	/\.(pem|key|p12|pfx|jks|keystore|kdbx|ppk|asc)$/i,
	/^\.(npmrc|pypirc|netrc|pgpass|git-credentials|htpasswd)$/i,
	/^(credentials?|secrets?)(\..*)?$/i,
	/^admin_login(\..*)?$/i,
	/^owner_login(\..*)?$/i,
];

export function isSecretPath(path: string): boolean {
	return path
		.split("/")
		.some((segment) => SECRET_SEGMENT.some((rule) => rule.test(segment)));
}

/**
 * The same rules as one regular expression over an absolute path, for the sandbox profile
 * (POSIX-style, no lookaround). Kept beside the list above; a test compares the two.
 */
export const SECRET_PATH_PATTERNS: readonly string[] = [
	"/\\.[eE][nN][vV]($|/|\\.)",
	"/\\.[eE][nN][vV][rR][cC]($|/)",
	"/\\.([sS][sS][hH]|[gG][nN][uU][pP][gG]|[aA][wW][sS]|[aA][zZ][uU][rR][eE]|[kK][uU][bB][eE]|[dD][oO][cC][kK][eE][rR])($|/)",
	"/[iI][dD]_([rR][sS][aA]|[dD][sS][aA]|[eE][cC][dD][sS][aA]|[eE][dD]25519)($|/|\\.)",
	"\\.([pP][eE][mM]|[kK][eE][yY]|[pP]12|[pP][fF][xX]|[jJ][kK][sS]|[kK][dD][bB][xX]|[pP][pP][kK]|[aA][sS][cC])($|/)",
	"/\\.([nN][pP][mM][rR][cC]|[pP][yY][pP][iI][rR][cC]|[nN][eE][tT][rR][cC]|[pP][gG][pP][aA][sS][sS]|[gG][iI][tT]-[cC][rR][eE][dD][eE][nN][tT][iI][aA][lL][sS]|[hH][tT][pP][aA][sS][sS][wW][dD])($|/)",
	"/([cC][rR][eE][dD][eE][nN][tT][iI][aA][lL][sS]?|[sS][eE][cC][rR][eE][tT][sS]?)($|/|\\.)",
	"/([aA][dD][mM][iI][nN]|[oO][wW][nN][eE][rR])_[lL][oO][gG][iI][nN]($|/|\\.)",
];

/** Files a later, unconfined git command of the owner would obey. */
const PROTECTED_WRITE = /(^|\/)\.git\/(hooks|config|modules)(\/|$)/i;

export type PathCheck =
	| { readonly ok: true; readonly path: string }
	| {
			readonly ok: false;
			readonly code: "bad_path" | "outside" | "secret_path" | "protected_path";
	  };

/** Normalises a workspace-relative path ("." is the workspace itself) or says why not. */
export function checkRelativePath(
	raw: string,
	use: "read" | "write" = "read",
): PathCheck {
	if (
		raw.length > 1024 ||
		raw.includes("\\") ||
		/\p{Cc}/u.test(raw) ||
		raw.startsWith("~")
	)
		return { ok: false, code: "bad_path" };
	if (raw.startsWith("/")) return { ok: false, code: "outside" };
	const segments = raw.split("/").filter((s) => s !== "" && s !== ".");
	if (segments.includes("..")) return { ok: false, code: "outside" };
	const path = segments.join("/");
	if (isSecretPath(path)) return { ok: false, code: "secret_path" };
	if (use === "write" && PROTECTED_WRITE.test(path))
		return { ok: false, code: "protected_path" };
	return { ok: true, path: path === "" ? "." : path };
}
