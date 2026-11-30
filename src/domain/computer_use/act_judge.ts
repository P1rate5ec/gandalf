import {
	foldLabel,
	isAmbiguous,
	judgeWords,
	type RiskClass,
} from "./act_words.js";
import { CONSOLES, parseKey } from "./mac_policy.js";
import type { ComputerAction } from "./policy.js";

export { judgeWords } from "./act_words.js";

/**
 * Inside a task the owner allowed to control the computer, whether ONE act may run or must be
 * asked exactly. Judged from what the computer says is under the point and has the focus at
 * that moment, never from the model's words. Only what is known to be plain is "routine":
 * everything risky, unnamed, unreadable or not listed asks. It reads labels, so a page that
 * mislabels a button can fool it; docs/sessions/2026-11-24-owner-agent.md says how.
 */

export interface SceneElement {
	readonly role: string;
	/** Title, description, help, placeholder, identifier, inner text. */
	readonly texts: readonly string[];
	readonly url?: string;
}

export interface ActScene {
	readonly front: {
		readonly bundle: string;
		readonly app: string;
		readonly title: string;
		readonly url: string;
	};
	/** What is under the point, then what contains it, outwards. */
	readonly point: readonly SceneElement[];
	/** What has the keyboard, then what contains it. */
	readonly focus: readonly SceneElement[];
}

export type ActVerdict = "routine" | RiskClass | "terminal" | "unknown";

export const VERDICT_WORDS: Readonly<
	Record<Exclude<ActVerdict, "routine">, string>
> = {
	send: "it looks like sending or publishing",
	spend: "it looks like spending",
	delete: "it looks like deleting or replacing",
	permission: "it looks like giving a permission",
	terminal: "it is in a terminal, where text can run as a command",
	unknown: "I cannot tell what it would do",
};

const CONTROLS =
	/^AX(Button|Link|MenuItem|MenuBarItem|MenuButton|PopUpButton|CheckBox|RadioButton|Switch|Tab|TabButton|DisclosureTriangle|Row|Cell|ComboBox|TextField|TextArea|SearchField)$/;
const TEXT_ROLES = /^AX(TextField|TextArea|ComboBox|SearchField)$/;
/** Containers whose own name says nothing about a click inside them. */
const FRAMES = /^AX(Window|WebArea|Application|ScrollArea)$/;
const MAX_LABEL = 300;

const lower = (ids: readonly string[]): ReadonlySet<string> =>
	new Set(ids.map((id) => id.toLowerCase()));
const BROWSERS =
	/^(browser$|com\.google\.chrome|com\.apple\.safari|org\.mozilla\.|com\.microsoft\.edgemac|com\.brave\.|company\.thebrowser\.|com\.vivaldi\.|com\.operasoftware\.|org\.chromium\.|ai\.perplexity\.|com\.openai\.atlas|com\.duckduckgo\.|com\.kagi\.)/;
/** Opening one of these shows it and does nothing else; other kinds ask. */
const DOCUMENTS =
	/\.(txt|md|rtf|pdf|docx?|xlsx?|pptx?|pages|numbers|key|csv|tsv|png|jpe?g|gif|heic|webp|tiff?|mp3|m4a|wav|mp4|mov)$/i;
/** Editors with a terminal inside: which part has the keyboard is not reliable. */
const EDITORS =
	/^(com\.microsoft\.vscode|com\.visualstudio|com\.vscodium|com\.todesktop\.|com\.exafunction\.|com\.jetbrains\.|com\.google\.android\.studio|com\.apple\.dt\.xcode|dev\.zed\.|com\.sublimetext\.|org\.gnu\.emacs|org\.vim\.|com\.qvacua\.vimr|com\.panic\.nova)/;
const TERMINAL_WORDS =
	/\b(terminal|console|shell|tty|bash|zsh|ssh|powershell|command line|command prompt|jupyter|colab|terminale|consola|konsole)\b/i;
const DOCUMENT_APPS = lower([
	"com.apple.TextEdit",
	"com.apple.Notes",
	"com.apple.iWork.Pages",
	"com.microsoft.Word",
]);
const SPENDING_PLACE =
	/\b(check ?out|cart|basket|payments?|billing|pay|wire|transfer|purchase|carrito|pago|panier|paiement|kasse|warenkorb|carrello|winkelwagen)\b/;

const isWeb = (scene: ActScene): boolean => /^https?:/i.test(scene.front.url);
/** The keyboard is in a page, not in the browser's own address bar. */
const inPage = (scene: ActScene): boolean =>
	scene.front.bundle === "browser" ||
	scene.focus.some((element) => element.role === "AXWebArea");
const inBrowserBar = (scene: ActScene): boolean =>
	(isWeb(scene) || BROWSERS.test(scene.front.bundle.toLowerCase())) &&
	!inPage(scene);

const readable = (element: SceneElement): boolean => {
	const named = element.texts.filter((text) => text.trim() !== "");
	return (
		named.length > 0 &&
		named.every((text) => text.length < MAX_LABEL) &&
		// The first text is what the owner sees; all of it must be plain.
		foldLabel(named[0] ?? "").readable &&
		named.every((text) => foldLabel(text).readable || text === named[0])
	);
};

const decoded = (url: string): string => {
	try {
		return decodeURIComponent(url);
	} catch {
		return url;
	}
};

const risk = (element: SceneElement): RiskClass | undefined => {
	for (const text of element.texts) {
		const found = judgeWords(text);
		if (found !== undefined) return found;
	}
	if (element.url === undefined || element.url === "") return undefined;
	const path = /^[a-z][a-z0-9+.-]*:\/\/[^/]*(.*)$/i.exec(element.url)?.[1];
	// A link that is no web address (mailto:, tel:, javascript:) does something.
	if (path === undefined || !/^https?:/i.test(element.url)) return "send";
	return judgeWords(decoded(path));
};

function atSpendingPlace(scene: ActScene): boolean {
	const { url, title } = scene.front;
	const path = /^https?:\/\/[^/]*(.*)$/i.exec(url)?.[1] ?? "";
	return (
		SPENDING_PLACE.test(foldLabel(decoded(path)).text) ||
		(isWeb(scene) && SPENDING_PLACE.test(foldLabel(title).text))
	);
}

/** As if the first control of this chain were clicked. */
function judgeControl(
	chain: readonly SceneElement[],
	scene: ActScene,
): ActVerdict {
	const inside = chain.filter((element) => !FRAMES.test(element.role));
	for (const element of inside) {
		const found = risk(element);
		if (found !== undefined) return found;
	}
	const at = inside.findIndex((element) => CONTROLS.test(element.role));
	const control = inside[at];
	if (control === undefined) return "unknown";
	// A slider or a picture between the point and the control is not the control.
	if (
		inside
			.slice(0, at)
			.some((element) => /Slider|Image|Incrementor|Canvas/.test(element.role))
	)
		return "unknown";
	if (isDocument(control, scene)) return "routine";
	const shown = inside
		.slice(0, at + 1)
		.filter((e) => e.texts.some((t) => t.trim() !== ""));
	if (shown.length === 0 || !shown.every(readable)) return "unknown";
	if (shown.some((element) => element.texts.some(isAmbiguous)))
		return "unknown";
	if (!TEXT_ROLES.test(control.role) && atSpendingPlace(scene)) return "spend";
	return "routine";
}

/** The page of a known document editor: it has no label, and needs none. */
const isDocument = (element: SceneElement, scene: ActScene): boolean =>
	element.role === "AXTextArea" &&
	DOCUMENT_APPS.has(scene.front.bundle.toLowerCase()) &&
	element.texts.every((text) => text.trim() === "" || foldLabel(text).readable);

function isTerminal(scene: ActScene): boolean {
	const { bundle, app, title } = scene.front;
	const id = bundle.toLowerCase();
	return (
		CONSOLES.has(id) ||
		EDITORS.test(id) ||
		/term(inal)?$|\bterm|console|shell|\btty/i.test(app) ||
		(isWeb(scene) && TERMINAL_WORDS.test(title)) ||
		scene.focus.some((element) =>
			element.texts.some((text) => TERMINAL_WORDS.test(text)),
		)
	);
}

function judgeReturn(scene: ActScene): ActVerdict {
	const focus = scene.focus[0];
	if (focus === undefined) return "unknown";
	if (isDocument(focus, scene)) return "routine";
	if (!TEXT_ROLES.test(focus.role)) {
		const verdict = judgeControl(scene.focus, scene);
		// Return presses the window's default button, not always the focused one.
		return verdict === "routine" ? "unknown" : verdict;
	}
	const found = risk(focus);
	if (found !== undefined) return found;
	const isSearch =
		inPage(scene) &&
		focus.role !== "AXTextArea" &&
		readable(focus) &&
		focus.texts.some((text) =>
			/\b(search|find|buscar|busqueda|rechercher|suche|suchen|cerca|zoeken)\b/.test(
				foldLabel(text).text,
			),
		);
	return isSearch && !atSpendingPlace(scene) ? "routine" : "send";
}

function judgeTyped(text: string, scene: ActScene): ActVerdict {
	const focus = scene.focus[0];
	if (focus === undefined || !TEXT_ROLES.test(focus.role)) return "unknown";
	if (text.includes("\t") || inBrowserBar(scene)) return "unknown";
	if (!isDocument(focus, scene) && !readable(focus)) return "unknown";
	return text.includes("\n") ? judgeReturn(scene) : "routine";
}

const PLAIN_KEYS: ReadonlySet<string> = new Set(
	"tab escape up down left right home end pageup pagedown".split(" "),
);
const PLAIN_SHORTCUTS: ReadonlySet<string> = new Set([
	"cmd+c",
	"cmd+a",
	"cmd+f",
]);

function judgeKey(raw: string, scene: ActScene): ActVerdict {
	// The browser driver's names: ArrowDown, PageUp, Enter.
	const parsed = parseKey(raw.replace(/arrow/i, ""));
	if (parsed === undefined) return "unknown";
	const { key, modifiers } = parsed;
	const bare = modifiers.every((modifier) => modifier === "shift");
	const inText = TEXT_ROLES.test(scene.focus[0]?.role ?? "");
	if (key === "enter")
		return modifiers.some((m) => m !== "shift") ? "send" : judgeReturn(scene);
	if (key === "backspace" || key === "delete")
		return bare && inText ? "routine" : "delete";
	if (bare && PLAIN_KEYS.has(key)) return "routine";
	if (PLAIN_SHORTCUTS.has([...modifiers, key].join("+"))) return "routine";
	if (!bare)
		return inText && raw.toLowerCase() === "cmd+z" ? "routine" : "unknown";
	if (inText && (key === "space" || key.length === 1))
		return judgeTyped("a", scene);
	return key === "space" ? judgeControl(scene.focus, scene) : "unknown";
}

export function judgeAct(action: ComputerAction, scene: ActScene): ActVerdict {
	const typing = action.name === "type" || action.name === "key";
	if (typing && isTerminal(scene)) return "terminal";
	switch (action.name) {
		case "mouse_move":
		// What may be opened at all is decided before: no settings, secrets or programs.
		case "open_app":
			return "routine";
		case "open_file":
			return DOCUMENTS.test(action.path ?? "") ||
				/^\/(.*\/)?[^/.]+$/.test(action.path ?? "")
				? "routine"
				: "unknown";
		case "scroll":
			return scene.point.length === 0 ||
				scene.point.some((e) => /Slider|Incrementor|Stepper|PopUp/.test(e.role))
				? "unknown"
				: "routine";
		case "click":
			if ((action.element ?? "").trim() === "") return "unknown";
			// A click in a terminal may paste or run.
			if (CONSOLES.has(scene.front.bundle.toLowerCase())) return "terminal";
			return judgeControl(scene.point, scene);
		case "type":
			return judgeTyped(action.text ?? "", scene);
		case "key":
			return judgeKey(action.key ?? "", scene);
		default:
			return "unknown";
	}
}

/** Opening a page is covered, unless the address itself acts or carries much data out. */
export function judgeUrl(raw: string): ActVerdict {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return "unknown";
	}
	const rest = `${url.pathname}${url.search}${url.hash}`;
	const found = judgeWords(decoded(rest));
	if (found !== undefined) return found;
	if (SPENDING_PLACE.test(foldLabel(decoded(rest)).text)) return "spend";
	return rest.length > 160 || /@|%40/.test(rest) || url.username !== ""
		? "send"
		: "routine";
}

/*
 * D-134 (1): under the task's one yes, where data may go. A page opens by itself only on a host
 * on a list (the fixed one in config, plus the hosts the owner approved exactly in this task);
 * any other host can receive data in its name, path or query, so opening it is asked. A field
 * submitted on a page off the list is asked too. A list entry is one exact host name: no
 * wildcard, no parent, no subdomain, no address literal, no punycode.
 */

/** A plain host name: lower-case letters, digits and hyphens, two labels or more. */
const PLAIN_HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
/** A last label that is a number in any spelling makes the name an address (WHATWG URL). */
const NUMERIC_LABEL = /^(\d+|0x[0-9a-f]*)$/i;

/** The exact host a list entry or an address names, or undefined if it is no plain name. */
function plainHost(name: string): string | undefined {
	const host = name.toLowerCase().replace(/\.$/, "");
	if (!PLAIN_HOST.test(host)) return undefined;
	const labels = host.split(".");
	if (labels.some((label) => label === "" || label.startsWith("xn--")))
		return undefined;
	return NUMERIC_LABEL.test(labels.at(-1) ?? "") ? undefined : host;
}

/**
 * The one host an address opens, when the address can be plain at all: https on its default
 * port, no user name or password, a plain host name. Anything else (http, another port, an
 * address literal in any spelling, punycode, a space, a back slash, an unreadable address) is
 * undefined: never plain, whatever the list says.
 */
export function exactHost(raw: string): string | undefined {
	// Parsers disagree on these; the one that opens the page may read another host.
	if (
		/[\s\\]/.test(raw) ||
		[...raw].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)
	)
		return undefined;
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return undefined;
	}
	if (url.protocol !== "https:" || url.port !== "") return undefined;
	if (url.username !== "" || url.password !== "") return undefined;
	return plainHost(url.hostname);
}

/** The list as exact plain hosts; an entry that is no plain host name matches nothing. */
const listed = (hosts: readonly string[]): ReadonlySet<string> =>
	new Set(
		hosts.flatMap((entry) => {
			const host = typeof entry === "string" ? plainHost(entry) : undefined;
			return host === undefined ? [] : [host];
		}),
	);

/** Whether this address opens a host on the list, exactly. */
export function onList(raw: string, hosts: readonly string[]): boolean {
	const host = exactHost(raw);
	return host !== undefined && listed(hosts).has(host);
}

/** At most this many rounds of percent-decoding are read; an address that needs more is asked. */
const DECODE_ROUNDS = 6;

/**
 * What a browser drops from an address before it reads it: tab, line feed and carriage return
 * anywhere, and C0 controls or spaces at the start of a value (the whole text, or what follows
 * ?, &, =, #, ; or ,), which it trims when the page hands the value on as an address.
 */
const stripped = (text: string): string => {
	let out = "";
	let leading = true;
	for (const char of text) {
		const code = char.codePointAt(0) ?? 0;
		if (char === "\t" || char === "\n" || char === "\r") continue;
		if (leading && code <= 0x20) continue;
		out += char;
		leading = "?&=#;,".includes(char);
	}
	return out;
};

/**
 * Whether the path, query or fragment of an address holds another address the page may forward
 * to: "://", "//" or a back slash pair after the host, "scheme:/", "http:" or "https:", raw or
 * percent-encoded any number of times (%3A%2F%2F, %2F%2F, %253A%252F%252F), and split or led by
 * what a browser strips (/%09/, ht%09tp:, %20%01//). The fragment counts: the page's own script
 * can forward to it. Every decoding round, the first included, is read as the browser reads it.
 * An address that cannot be read counts as one.
 */
export function forwardsElsewhere(raw: string): boolean {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return true;
	}
	let text = `${url.pathname}${url.search}${url.hash}`;
	for (let round = 0; round < DECODE_ROUNDS; round++) {
		// Stripped before it is tested and before it is decoded again: %2%09F is %2F.
		text = stripped(text);
		if (/[/\\]{2}|:[/\\]|\bhttps?:/i.test(text)) return true;
		// Byte by byte: a malformed sequence must not hide the rest.
		const next = text.replace(/%([0-9a-f]{2})/gi, (_all, hex: string) =>
			String.fromCharCode(Number.parseInt(hex, 16)),
		);
		if (next === text) return false;
		text = next;
	}
	return true;
}

/**
 * Opening a page under the task's one yes: on a listed host, judged as judgeUrl judges it
 * today; on any other host, at an address that cannot be plain, or at one that holds another
 * address it may forward to (on any host, listed or approved), asked.
 */
export function judgeOpen(raw: string, hosts: readonly string[]): ActVerdict {
	if (typeof raw !== "string" || exactHost(raw) === undefined) return "unknown";
	const verdict = judgeUrl(raw);
	if (verdict !== "routine") return verdict;
	if (forwardsElsewhere(raw)) return "send";
	return onList(raw, hosts) ? "routine" : "send";
}

/** A browser, or a page with a web address: where a submitted field can leave the machine. */
const inBrowser = (scene: ActScene): boolean =>
	isWeb(scene) || BROWSERS.test(scene.front.bundle.toLowerCase());

/**
 * A character that can end or submit a field as Return does, or that a page may read as one:
 * C0 (line breaks and tab among them), DEL, C1, and the line and paragraph separators.
 */
const endsLikeReturn = (char: string): boolean => {
	const code = char.codePointAt(0) ?? 0;
	return (
		code < 0x20 ||
		(code >= 0x7f && code <= 0x9f) ||
		code === 0x2028 ||
		code === 0x2029
	);
};

/** Return, or typed text with any character that ends a field like it: what submits a field. */
function pressesReturn(action: ComputerAction): boolean {
	if (action.name === "type")
		return [...(action.text ?? "")].some(endsLikeReturn);
	if (action.name !== "key") return false;
	return parseKey((action.key ?? "").replace(/arrow/i, ""))?.key === "enter";
}

/** The addresses a click lands on: every link in the chain under the point (frames aside). */
export function linkTargets(
	action: ComputerAction,
	scene: ActScene,
): readonly string[] {
	if (action.name !== "click") return [];
	return scene.point.flatMap((element) =>
		!FRAMES.test(element.role) &&
		typeof element.url === "string" &&
		element.url !== ""
			? [element.url]
			: [],
	);
}

/** The keyboard is in the browser's own address bar, not in a page. */
export const inAddressBar = (scene: ActScene): boolean => inBrowserBar(scene);

/**
 * Where text typed in the address bar goes when it is submitted: the address it names, or
 * undefined for words, which go to the browser's search engine. A bare host gets https. The
 * browser opens as an address, not as words: a dotted name, a host with a port (evil:8443, a
 * single label too, never read as a scheme named "evil"), a single label with a path (evil/x,
 * intranet/?q=...), localhost and an address literal in brackets ([::1]/x). What it names is
 * always a parseable address; text that cannot be one is words.
 */
export function barDestination(text: string): string | undefined {
	const typed = [...text]
		.map((char) => (endsLikeReturn(char) ? " " : char))
		.join("")
		.trim();
	if (typed === "" || /\s/.test(typed)) return undefined;
	const bare = (): string | undefined => {
		const address = `https://${typed}`;
		try {
			return new URL(address).hostname === "" ? undefined : address;
		} catch {
			return undefined;
		}
	};
	const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(typed)?.[1]?.toLowerCase();
	if (scheme !== undefined && KNOWN_SCHEMES.has(scheme)) return typed;
	// A host and a port: "evil:8443" opens the host evil, not a scheme named "evil".
	if (/^(\[[^\]/?#]*\]|[^/?#:[\]]+):\d{1,5}(?=$|[/?#])/.test(typed))
		return bare();
	if (/^(localhost|\[[^\]/?#]*\])(?=$|[/?#:])/i.test(typed)) return bare();
	if (scheme !== undefined) return typed;
	// A dotted name (kept even when it cannot be read: it is then never plain), or a single
	// label with a path after it.
	if (/^[^/?#]+\.[^/?#]+/.test(typed)) return `https://${typed}`;
	return /^[^/?#.]+\//.test(typed) ? bare() : undefined;
}

/** Schemes a browser opens as themselves, whatever follows the colon. */
const KNOWN_SCHEMES: ReadonlySet<string> = new Set(
	"http https file ftp ws wss mailto tel sms javascript data about blob filesystem view-source chrome chrome-extension edge brave opera vivaldi safari-extension intent market news nntp".split(
		" ",
	),
);

/**
 * One act under the task's one yes, knowing the list; every act is first judged as judgeAct
 * judges it. Then: a click on a link is judged as opening where the link goes; typing an address
 * in the address bar is judged by where it goes; and Return, or any character that ends a field
 * like it, typed in a field on a page whose host is off the list is asked.
 */
export function judgeActOn(
	action: ComputerAction,
	scene: ActScene,
	hosts: readonly string[],
): ActVerdict {
	const verdict = judgeAct(action, scene);
	if (action.name === "type" && inBrowserBar(scene)) {
		const to = barDestination(action.text ?? "");
		const where = to === undefined ? "routine" : judgeOpen(to, hosts);
		return where === "routine" ? verdict : where;
	}
	if (verdict !== "routine") return verdict;
	for (const target of linkTargets(action, scene)) {
		const where = judgeOpen(target, hosts);
		if (where !== "routine") return where;
	}
	if (!pressesReturn(action) || !inBrowser(scene)) return verdict;
	return onList(scene.front.url, hosts) ? verdict : "send";
}

/**
 * Whether this act can send what is already typed in a field of the page: Return, a line break,
 * a click, or a space on a control that is not a text field.
 */
export function submitsTyped(action: ComputerAction, scene: ActScene): boolean {
	if (action.name === "click" || pressesReturn(action)) return true;
	if (action.name !== "key") return false;
	const parsed = parseKey((action.key ?? "").replace(/arrow/i, ""));
	return (
		parsed === undefined ||
		(parsed.key === "space" && !TEXT_ROLES.test(scene.focus[0]?.role ?? ""))
	);
}

/** The text this act puts in a text field, if it does. */
export function typedBy(
	action: ComputerAction,
	scene: ActScene,
): string | undefined {
	if (!TEXT_ROLES.test(scene.focus[0]?.role ?? "")) return undefined;
	if (action.name === "type") return action.text ?? "";
	if (action.name !== "key") return undefined;
	const parsed = parseKey(action.key ?? "");
	if (parsed === undefined || parsed.modifiers.some((m) => m !== "shift"))
		return undefined;
	if (parsed.key === "space") return " ";
	return parsed.key.length === 1 ? parsed.key : undefined;
}

/**
 * The page an act is on, for remembering what was typed there: its origin (scheme, host and
 * port) and the host as shown to the owner. Undefined outside a browser.
 */
export function pageOf(
	scene: ActScene,
): { readonly key: string; readonly host: string } | undefined {
	if (!inBrowser(scene)) return undefined;
	const raw = scene.front.url;
	try {
		const url = new URL(raw);
		if (/^https?:$/.test(url.protocol)) {
			const host = url.host.toLowerCase().replace(/\.(?=:|$)/, "");
			return { key: `${url.protocol}//${host}`, host };
		}
	} catch {
		// Not a web address: the page is named by what the browser says.
	}
	const shown = raw.trim() === "" ? "a page with no web address" : raw;
	return { key: `page:${raw}`, host: shown.slice(0, 120) };
}

const CAPTCHA =
	/captcha|not a robot|no soy un robot|pas un robot|kein roboter|non sono un robot|geen robot|you are human|youre human|are you human|verify.{0,12}human|human verification|turnstile|arkose|funcaptcha/;

/** Never acted on, approved or not. */
export const showsCaptcha = (scene: ActScene): boolean =>
	[
		scene.front.title,
		...[...scene.point, ...scene.focus].flatMap((element) => [
			...element.texts,
			element.url ?? "",
		]),
	].some((text) => CAPTCHA.test(foldLabel(text).text));
