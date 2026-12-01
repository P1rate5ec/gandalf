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
	/** A file-system item's own file:// address (AXURL), as Finder, the Dock and file browsers give it. */
	readonly file?: string;
}

/** The previous click the driver made, with what was under it then (D-149, opening by double-click). */
export interface LastClick {
	readonly x: number;
	readonly y: number;
	readonly element: string;
	readonly point: readonly SceneElement[];
	readonly ms_ago: number;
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
	/** The driver's previous click; with the next one inside the interval it is a double-click. */
	readonly last_click?: LastClick;
	/** The system's double-click interval in ms; missing, a repeated click counts as double. */
	readonly double_click_ms?: number;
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

/**
 * D-149 rule 1a: the submenus that open a file in another app or run a service or workflow on it.
 * Finder's Open With > Terminal runs a script written in the workspace, unsandboxed. Any item in
 * them, whatever it is called, asks.
 */
const LAUNCH_MENUS =
	/^(open with|open in|services|quick actions|abrir con|ouvrir avec|offnen mit|apri con|openen met|servicios|dienste|servizi|diensten|acciones rapidas|actions rapides|schnellaktionen|azioni rapide|snelle taken)\b/;
/**
 * D-149 rule 1b: a menu item naming an app that runs what it opens: a terminal, a script runner or
 * a code editor (folded, so "iTerm2" is "i term2").
 */
const LAUNCHER_APPS =
	/\b(terminal|i ?term ?2?|script editor|automator|shortcuts|visual studio|vs ?code|vscodium|cursor|python|launcher|xcode|warp|ghostty|alacritty|kitty|hyper|wez ?term|tabby|console|shell|bash|zsh|sublime|zed|py ?charm|intelli ?j|webstorm|android studio|emacs|vim|nova|bb ?edit|text ?mate|jupyter)\b/;

/**
 * D-149 follow-up: apps whose lists open files (a double-click, or File > Open on the selection).
 * Finder hands an executable with no extension to Terminal, which runs it unsandboxed.
 */
const FILE_BROWSERS =
	/^(com\.apple\.finder$|com\.apple\.dock$|com\.binarynights\.forklift|com\.cocoatech\.pathfinder|com\.eltima\.cmd1|org\.yanex\.marta|com\.jinghaoshe\.qspace|info\.filesmanager\.|com\.mucommander\.|com\.fiplab\.)/;
/** A menu item that opens the selection. */
const OPEN_WORDS = /^(open|abrir|ouvrir|offnen|apri|openen)\b/;
/** Where an item ends and the list that holds it begins. */
const LISTS =
	/^AX(Outline|Table|List|Browser|ScrollArea|SplitGroup|Window|Sheet|Drawer|WebArea|Application|Menu|MenuBar|Toolbar)$/;
/** Directories Finder launches or hands to an app rather than showing as a folder. */
const PACKAGES =
	/\.(app|workflow|scptd|action|bundle|framework|plugin|prefpane|saver|appex|xpc|kext|mpkg|pkg|qlgenerator|mdimporter|wdgt|component|service|osax|systemextension|playground|xcodeproj|xcworkspace|command|terminal|tool)$/i;
/** macOS counts a second click as a double-click only near the first; a few points is near. */
const SAME_PLACE_PX = 4;

/** The file addresses the item itself carries, not the list or the folder around it. */
function itemFiles(point: readonly SceneElement[]): string[] {
	const end = point.findIndex((element) => LISTS.test(element.role));
	return (end === -1 ? point : point.slice(0, end)).flatMap((element) =>
		element.file === undefined ? [] : [element.file],
	);
}

const isFolderAddress = (file: string): boolean => {
	if (!/^file:\/\/[^?#]*\/$/i.test(file)) return false;
	const name = decoded(file.slice(0, -1)).split("/").pop() ?? "";
	return !PACKAGES.test(name.trim());
};

/** Known to be a folder only by its own address, never by its name or icon. */
const isKnownFolder = (point: readonly SceneElement[]): boolean => {
	const files = itemFiles(point);
	return files.length > 0 && files.every(isFolderAddress);
};

/** A double-click here may open a file: a file browser, the Dock, or an item with a file address. */
const opensItems = (scene: ActScene): boolean =>
	FILE_BROWSERS.test(scene.front.bundle.toLowerCase()) ||
	scene.point.some((element) => element.role === "AXDockItem") ||
	itemFiles(scene.point).length > 0;

/** Opening what is under the point: `unknown` unless it is known to be a folder (D-149). */
const judgeOpen = (scene: ActScene): ActVerdict | undefined =>
	opensItems(scene) && !isKnownFolder(scene.point) ? "unknown" : undefined;

/** This click and the driver's previous one make a double-click (fail closed when unsure). */
function repeatsClick(action: ComputerAction, scene: ActScene): boolean {
	const last = scene.last_click;
	if (last === undefined) return false;
	const interval = scene.double_click_ms;
	if (
		typeof interval === "number" &&
		Number.isFinite(interval) &&
		interval > 0 &&
		Number.isFinite(last.ms_ago) &&
		last.ms_ago >= interval
	)
		return false;
	const near =
		Math.abs(last.x - (action.x ?? Number.NaN)) <= SAME_PLACE_PX &&
		Math.abs(last.y - (action.y ?? Number.NaN)) <= SAME_PLACE_PX;
	const before = itemFiles(last.point);
	const now = itemFiles(scene.point);
	const sameFile = before.some((file) => now.includes(file));
	return last.element === (action.element ?? "") || near || sameFile;
}

/** The clicked menu item opens through a launch submenu or names a launcher app (D-149). */
function launchesFromMenu(inside: readonly SceneElement[]): boolean {
	const item = inside.findIndex((element) => element.role === "AXMenuItem");
	if (item === -1) return false;
	const folded = (element: SceneElement) =>
		element.texts.map((text) => foldLabel(text).text);
	if (folded(inside[item] as SceneElement).some((t) => LAUNCHER_APPS.test(t)))
		return true;
	// Every menu item above the clicked one, up to the menu bar.
	return inside
		.slice(item + 1)
		.some(
			(element) =>
				element.role === "AXMenuItem" &&
				folded(element).some((t) => LAUNCH_MENUS.test(t)),
		);
}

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
	// D-149 rule 1: what opens a file in a terminal, script runner or editor asks.
	if (control.role === "AXMenuItem" && launchesFromMenu(inside))
		return "unknown";
	// D-149 follow-up: File > Open (or the context menu's Open) on a file browser's selection.
	if (
		control.role === "AXMenuItem" &&
		FILE_BROWSERS.test(scene.front.bundle.toLowerCase()) &&
		control.texts.some((text) => OPEN_WORDS.test(foldLabel(text).text))
	)
		return "unknown";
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
		case "double_click": {
			if ((action.element ?? "").trim() === "") return "unknown";
			// A click in a terminal may paste or run.
			if (CONSOLES.has(scene.front.bundle.toLowerCase())) return "terminal";
			// D-149 follow-up: a double-click, or a click that makes one, opens the item.
			const opening =
				action.name === "double_click" || repeatsClick(action, scene);
			return (
				(opening ? judgeOpen(scene) : undefined) ??
				judgeControl(scene.point, scene)
			);
		}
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
