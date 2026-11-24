import { SECRET_PATH_PATTERNS } from "../../domain/owner_agent/paths.js";

/**
 * The macOS sandbox profile of the agent's commands. Everything is denied, then: read the system
 * and the toolchain, read and write the workspace, fork and run. Not: the home folder, any other
 * folder, secrets files anywhere, git hooks and config, the network, other processes, or any
 * Mach service (so no keychain, clipboard, Apple events or app launch). Later rules win.
 */

/** Folders of tools. Never a home folder: a tool's home may hold credentials. */
const TOOLS = [
	"/System",
	"/usr/lib",
	"/usr/share",
	"/usr/bin",
	"/usr/sbin",
	"/usr/libexec",
	"/bin",
	"/sbin",
	"/Library/Developer/CommandLineTools",
	"/private/var/db/dyld",
	"/private/var/db/timezone",
	"/usr/local/bin",
	"/usr/local/lib",
	"/usr/local/Cellar",
	"/usr/local/opt",
	"/opt/homebrew/bin",
	"/opt/homebrew/lib",
	"/opt/homebrew/Cellar",
	"/opt/homebrew/opt",
	"/opt/homebrew/share",
];

const READ_FILES = [
	"/dev/null",
	"/dev/zero",
	"/dev/random",
	"/dev/urandom",
	"/private/etc/localtime",
	"/private/etc/passwd",
	"/private/etc/ssl/cert.pem",
	"/private/etc/ssl/openssl.cnf",
];

const each = (kind: string, values: readonly string[]): string =>
	values.map((value) => `  (${kind} ${JSON.stringify(value)})`).join("\n");

const SECRETS = SECRET_PATH_PATTERNS.map(
	(pattern) => `  (regex #"${pattern}")`,
).join("\n");

export function sandboxProfile(options: { network: boolean }): string {
	return `(version 1)
(deny default)
(allow process-fork)
(allow signal (target same-sandbox))
(allow sysctl-read)
(allow file-read-metadata (path-ancestors (param "WORKSPACE")) (path-ancestors (param "NODE")))
(allow file-read* (literal "/"))
(allow file-read-metadata (literal "/private/etc") (literal "/etc") (literal "/var") (literal "/tmp") (literal "/dev"))
(allow file-read*
${each("subpath", TOOLS)}
${each("literal", READ_FILES)}
  (subpath (param "NODE"))
  (subpath (param "WORKSPACE")))
(allow process-exec
${each("subpath", TOOLS)}
  (subpath (param "NODE"))
  (subpath (param "WORKSPACE")))
(allow file-write* (subpath (param "WORKSPACE")))
(allow file-write-data (literal "/dev/null") (literal "/dev/zero"))
(allow file-ioctl (literal "/dev/null"))
(deny file-write* (literal (param "WORKSPACE")))
(deny file-read* file-write*
  (require-all (subpath (param "WORKSPACE")) (require-any
${SECRETS})))
(deny file-write* (regex #"/\\.[gG][iI][tT]/(hooks|config|modules)($|/)"))
(deny process-exec (literal "/usr/bin/sandbox-exec") (literal "/usr/bin/sudo") (literal "/usr/bin/su") (literal "/usr/bin/security") (literal "/usr/bin/osascript") (literal "/usr/bin/open"))
${options.network ? NETWORK : "(deny network*)"}
`;
}

/** Only for a call the owner approved. This machine's own ports and sockets stay closed. */
const NETWORK = `(allow network-outbound (remote tcp "*:443") (remote tcp "*:80"))
(allow network-outbound (literal "/private/var/run/mDNSResponder"))
(allow system-socket)
(deny network-outbound (remote ip "localhost:*"))
(deny network-bind)
(deny network-inbound)`;
