/**
 * What the owner's agent may never do on his real Mac, whatever was approved. Pure: the driver
 * asks the helper what is in front and refuses by these rules; the helper checks again that the
 * same window is still in front at the moment it acts.
 */

export interface MacFront {
	readonly pid: number;
	readonly bundle: string;
	readonly app: string;
	readonly title: string;
	readonly url: string;
	/** x, y, width, height of the front window. */
	readonly frame: readonly number[];
	/** The focused element is a password field, or macOS has secure input on. */
	readonly secure: boolean;
	/** A password, Touch ID or permission dialog is on the screen. */
	readonly auth_prompt: boolean;
}

export type MacRefusal =
	| "secure_field"
	| "auth_prompt"
	| "protected_app"
	| "own_page"
	| "no_front_window";

/** Settings, keychains and password managers, and the windows that ask for a password. */
const PROTECTED: ReadonlySet<string> = new Set(
	[
		"com.apple.systempreferences",
		"com.apple.systemsettings",
		"com.apple.keychainaccess",
		"com.apple.passwords",
		"com.apple.securityagent",
		"com.apple.loginwindow",
		"com.apple.localauthenticationremoteservice",
		"com.apple.coreautha",
		"com.apple.usernotificationcenter",
		"com.apple.accessibility.universalaccessauthwarn",
		"com.apple.systemuiserver",
		"com.1password.1password",
		"com.agilebits.onepassword7",
		"com.bitwarden.desktop",
		"com.dashlane.dashlanephonefinal",
		"com.lastpass.lastpassmacdesktop",
		"org.keepassxc.keepassxc",
	].map((id) => id.toLowerCase()),
);

/** Text here may run as a command outside the sandbox: the judge asks for every act. */
export const CONSOLES: ReadonlySet<string> = new Set(
	[
		"com.apple.Terminal",
		"com.googlecode.iterm2",
		"dev.warp.Warp-Stable",
		"com.mitchellh.ghostty",
		"net.kovidgoyal.kitty",
		"org.alacritty",
		"com.github.wez.wezterm",
		"com.apple.ScriptEditor2",
		"com.apple.Automator",
		"com.apple.shortcuts",
	].map((id) => id.toLowerCase()),
);

/** Passed to the helper: it opens none of these. */
export const NEVER_OPENED: readonly string[] = [...PROTECTED];

const NAMES =
	/^(system settings|system preferences|keychain access|passwords|securityagent|1password.*|bitwarden|keepassxc|lastpass|dashlane)$/i;

/** In the title of every page that can approve (the assistant and the inspection UI). */
export const OWN_NAME = "Nick AI OS";

/**
 * This machine by any spelling a browser accepts: all of 127/8, 0.0.0.0, [::1], [::],
 * IPv4-mapped IPv6, `localhost` and every `*.localhost` name (loopback, RFC 6761), and any
 * `<name>.local` (the Mac's own Bonjour name; security review F5). URL lower-cases the host.
 */
const THIS_MACHINE =
	/^(127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1?\]|\[::ffff:.*\]|([a-z0-9_-]+\.)*localhost|([a-z0-9_-]+\.)+local)\.?$/;

/**
 * Browsers drop the port's leading zeros and odd spellings of this machine; so does URL. Only
 * the given ports count: a custom port is a named limit (docs/limitations.md).
 */
export function isOwnPage(
	front: { readonly url: string; readonly title: string },
	ports: readonly number[],
): boolean {
	if (front.title.includes(OWN_NAME)) return true;
	try {
		const url = new URL(front.url);
		return ports.includes(Number(url.port)) && THIS_MACHINE.test(url.hostname);
	} catch {
		return false;
	}
}

export function refuseFront(
	front: MacFront,
	ports: readonly number[],
): MacRefusal | undefined {
	if (front.auth_prompt) return "auth_prompt";
	if (front.secure) return "secure_field";
	const bundle = front.bundle.toLowerCase();
	if (PROTECTED.has(bundle) || NAMES_PROTECTED.test(front.app))
		return "protected_app";
	if (isOwnPage(front, ports)) return "own_page";
	return front.pid > 0 && front.bundle !== "" ? undefined : "no_front_window";
}
const NAMES_PROTECTED =
	/^(system settings|system preferences|keychain access|passwords|securityagent|loginwindow)$/i;

/** Looking: also never at a password prompt or a password manager. Never at its own page. */
export const refuseLook = (
	front: MacFront,
	ports: readonly number[],
): MacRefusal | undefined => {
	const no = refuseFront(front, ports);
	// Secure fields are left out by the helper; the rest may be read.
	return no === "secure_field" ? undefined : no;
};

/** One app by its plain name, as it is in the Applications folder. */
export const isOpenableApp = (name: string): boolean =>
	/^[\p{L}\p{N}][\p{L}\p{N} ._+&'-]{0,79}$/u.test(name) &&
	!name.includes("..") &&
	!NAMES.test(name.replace(/\.app$/i, "").trim());

/** Opening one of these runs it. */
export const RUNS_WHEN_OPENED =
	/\.(app|command|tool|sh|bash|zsh|fish|py|rb|pl|js|scpt|scptd|applescript|terminal|workflow|action|shortcut|pkg|mpkg|dmg|iso|prefpane|mobileconfig|webloc|inetloc|fileloc|url|jar|osax|plugin|qlgenerator|safariextz|bundle|kext|service)$/i;

const MODIFIERS: ReadonlySet<string> = new Set(["cmd", "shift", "alt", "ctrl"]);
const KEYS =
	/^([a-z0-9]|enter|tab|escape|space|backspace|delete|up|down|left|right|home|end|pageup|pagedown|f[1-9]|f1[0-2]|[-=[\]\\;',./`])$/;

/** "cmd+shift+t" as its parts, or undefined. */
export function parseKey(
	raw: string,
): { key: string; modifiers: string[] } | undefined {
	const parts = raw.toLowerCase().split("+");
	const key = parts.pop() ?? "";
	if (!KEYS.test(key) || new Set(parts).size !== parts.length) return undefined;
	return parts.every((part) => MODIFIERS.has(part))
		? { key, modifiers: parts }
		: undefined;
}

/** Plain words for the owner; code's own, never a model's. */
export const MAC_HELP: Readonly<Record<string, string>> = {
	secure_field:
		"A password field has the focus. I never type there; please do that part yourself.",
	auth_prompt:
		"A password or permission window is open. Please deal with it yourself.",
	protected_app: "That app holds settings or passwords. I never act there.",
	own_page:
		"My own page is in front, and I never act on it. Bring the window you mean to the front and keep talking.",
	captcha:
		"The page asks whether a person is there. I never answer that; please do it yourself.",
	screen_changed:
		"The window in front is not the one you approved, so I did nothing.",
	element_changed:
		"What is under that point is not what you approved, so I did nothing.",
	focus_elsewhere: "The keyboard is in another app or panel, so I did nothing.",
	no_focus: "Nothing has the keyboard focus, so I did nothing.",
	no_front_window: "I cannot see a window in front.",
	not_built: "The Mac helper is not built. Run pnpm mac:build once.",
};

export const trustHelp = (app: string): string =>
	`I cannot see or use your Mac yet. Allow ${app === "" ? "the app you started this from" : app} in System Settings, Privacy and Security, Accessibility, then start this again.`;
