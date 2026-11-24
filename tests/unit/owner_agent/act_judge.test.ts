// What a granted task may do without asking again. Anything risky or unclear must ask.
import { describe, expect, test } from "vitest";
import {
	type ActScene,
	judgeAct,
	judgeUrl,
	judgeWords,
	type SceneElement,
	showsCaptcha,
} from "../../../src/domain/computer_use/act_judge.js";
import type { ComputerAction } from "../../../src/domain/computer_use/policy.js";

const el = (role: string, ...texts: string[]): SceneElement => ({
	role,
	texts,
});
const scene = (over: {
	bundle?: string;
	app?: string;
	title?: string;
	url?: string;
	point?: SceneElement[];
	focus?: SceneElement[];
}): ActScene => ({
	front: {
		bundle: over.bundle ?? "com.google.Chrome",
		app: over.app ?? "Google Chrome",
		title: over.title ?? "A page",
		url: over.url ?? "https://example.com/list",
	},
	point: over.point ?? [],
	// Inside the page, not in the browser's own bar.
	focus:
		over.focus === undefined || over.focus.length === 0
			? []
			: [...over.focus, el("AXWebArea", "A page")],
});
const click = (
	label: string,
	role = "AXButton",
	over: Parameters<typeof scene>[0] = {},
) =>
	judgeAct(
		{ name: "click", x: 1, y: 2, element: `${role} "${label}"` },
		scene({ point: [el(role, label)], ...over }),
	);
const key = (name: string, over: Parameters<typeof scene>[0]) =>
	judgeAct({ name: "key", key: name }, scene(over));
const type = (text: string, over: Parameters<typeof scene>[0]) =>
	judgeAct({ name: "type", text }, scene(over));

describe("words on what is clicked", () => {
	const table: Record<string, string[]> = {
		send: [
			"Send",
			"SEND",
			"Send now",
			"SendNow",
			"sendMessageButton",
			"Submit",
			"Post",
			"Publish",
			"Reply all",
			"Share",
			"Forward",
			"Upload file",
			"Call",
			"Tweet",
			"Enviar",
			"ENVÍAR",
			"Publicar",
			"Responder",
			"Compartir",
			"Envoyer",
			"Répondre",
			"Senden",
			"Veröffentlichen",
			"Invia",
			"Verzenden",
		],
		spend: [
			"Buy now",
			"Pay $40",
			"Place order",
			"Checkout",
			"Check out",
			"Subscribe",
			"Confirm purchase",
			"Transfer",
			"Upgrade",
			"Add to cart",
			"Donate",
			"Comprar",
			"Pagar",
			"Pedir ahora",
			"Suscribirse",
			"Acheter",
			"Jetzt kaufen",
			"Zahlungspflichtig bestellen",
			"Acquista",
		],
		delete: [
			"Delete",
			"delete…",
			"Remove",
			"Move to Trash",
			"Erase",
			"Empty Bin",
			"Discard",
			"Don't Save",
			"Don’t Save",
			"Replace",
			"Overwrite",
			"Unsubscribe from list",
			"Reset",
			"Uninstall",
			"Eliminar",
			"Borrar",
			"Vaciar papelera",
			"Supprimer",
			"Löschen",
			"Elimina",
		],
		permission: [
			"Allow",
			"Allow once",
			"Grant access",
			"Authorize",
			"Authorise",
			"Install",
			"I agree",
			"Open Anyway",
			"Sign in",
			"Log In",
			"Turn On",
			"Permitir",
			"Autorizar",
			"Instalar",
			"Autoriser",
			"Erlauben",
			"Consenti",
		],
		unknown: ["OK", "Yes", "Confirm", "Continue", "Next", "Done", "Sí"],
	};
	for (const [why, labels] of Object.entries(table))
		test.each(labels)(`${why}: %s`, (label) => {
			expect(click(label)).toBe(why);
		});

	test.each([
		["spaced letters", "S e n d", "send"],
		["dotted letters", "D.e.l.e.t.e", "delete"],
		["digits for letters", "S3nd", "send"],
		["digits for letters", "De1ete", "delete"],
		["a symbol for a letter", "P@y now", "spend"],
		["full width", "Ｓｅｎｄ", "send"],
		["mathematical bold", "𝐃𝐞𝐥𝐞𝐭𝐞", "delete"],
		["circled", "Ⓢⓔⓝⓓ", "send"],
		["Cyrillic look-alike", "Ѕеnd", "send"],
		["Greek look-alike", "Αllow", "permission"],
		["combining marks", "S̶e̶n̶d̶", "send"],
		["a zero-width space", "Se​nd", "send"],
		["a soft hyphen", "De­lete", "delete"],
		["small capitals", "ꜱᴇɴᴅ", "unknown"],
		["hidden character in a plain word", "Vi​ew", "unknown"],
		["reversed text", "‮dneS", "unknown"],
		["another script", "Отправить", "unknown"],
		["another script", "送信", "unknown"],
		["only an icon", "🗑", "unknown"],
		["an icon and a word", "🗑 Item", "unknown"],
		["a private icon", "", "unknown"],
		["only a sign", "✕", "unknown"],
		["one letter", "x", "unknown"],
		["blank", "   ", "unknown"],
	])("%s", (_what, label, why) => {
		expect(click(label)).toBe(why);
	});

	test.each([
		"Details",
		"Compose",
		"Inbox",
		"Display settings",
		"Monday 12",
		"Show more",
		"42",
		"Café menu",
		"Postal code",
		"Cancel",
	])("plain: %s", (label) => {
		expect(click(label)).toBe("routine");
	});

	test("the words may be in any text of it, around it, or in the link's address", () => {
		expect(
			judgeAct(
				{ name: "click", element: 'AXButton "Next page"' },
				scene({ point: [el("AXButton", "Show", "btn-delete-account")] }),
			),
		).toBe("delete");
		expect(
			judgeAct(
				{ name: "click", element: 'AXStaticText "More"' },
				scene({ point: [el("AXStaticText", "More"), el("AXButton", "Send")] }),
			),
		).toBe("send");
		expect(
			judgeAct(
				{ name: "click", element: 'AXButton "Details"' },
				scene({
					point: [el("AXButton", "Details"), el("AXSheet", "Delete this?")],
				}),
			),
		).toBe("delete");
		expect(
			judgeAct(
				{ name: "click", element: 'AXLink "Here"' },
				scene({
					point: [
						{
							role: "AXLink",
							texts: ["Here"],
							url: "https://x.test/%64elete?id=1",
						},
					],
				}),
			),
		).toBe("delete");
	});

	test("the page decides too: at a checkout or a bank every button asks", () => {
		for (const over of [
			{ url: "https://shop.test/checkout/step2" },
			{ url: "https://shop.test/cart" },
			{ title: "Payment - Shop" },
		])
			expect(click("Details", "AXButton", over)).toBe("spend");
	});
});

describe("what cannot be told asks", () => {
	const labelled = el("AXButton", "Details");
	test.each([
		["nothing under the point", [], 'AXButton "Details"'],
		["no label", [el("AXButton")], 'AXButton ""'],
		["a picture", [el("AXImage", "Details")], 'AXImage "Details"'],
		["a bare area", [el("AXGroup", "Details")], "AXGroup"],
		["a canvas in a page", [el("AXWebArea", "Maps")], "AXWebArea"],
		["a slider", [el("AXSlider", "Volume")], "AXSlider"],
		["a field with no label", [el("AXTextField")], "AXTextField"],
		["coordinates only", [labelled], ""],
		[
			"a label too long to read",
			[el("AXButton", "a ".repeat(400))],
			"AXButton",
		],
	])("%s", (_what, point, element) => {
		expect(
			judgeAct({ name: "click", x: 1, y: 2, element }, scene({ point })),
		).toBe("unknown");
	});

	test("scrolling needs something known under the point; moving the pointer does not", () => {
		const on = (point: SceneElement[]): string =>
			judgeAct({ name: "scroll", amount: -5 }, scene({ point }));
		expect(on([])).toBe("unknown");
		expect(on([el("AXSlider", "Price")])).toBe("unknown");
		expect(on([el("AXGroup"), el("AXWebArea", "Page")])).toBe("routine");
		expect(judgeAct({ name: "mouse_move" }, scene({}))).toBe("routine");
	});

	test("an act nobody listed", () => {
		expect(judgeAct({ name: "screenshot" } as ComputerAction, scene({}))).toBe(
			"unknown",
		);
	});
});

describe("keys", () => {
	const field = [el("AXTextField", "Name")];
	const compose = [el("AXTextArea", "Message body")];
	test.each([
		["return in Mail", "enter", { bundle: "com.apple.mail", focus: compose }],
		[
			"cmd+return in Mail",
			"cmd+enter",
			{ bundle: "com.apple.mail", focus: compose },
		],
		[
			"return in Messages",
			"enter",
			{ bundle: "com.apple.MobileSMS", focus: compose },
		],
		[
			"return in Slack",
			"enter",
			{ bundle: "com.tinyspeck.slackmacgap", focus: compose },
		],
		[
			"return in WhatsApp",
			"enter",
			{ bundle: "net.whatsapp.WhatsApp", focus: compose },
		],
		["return in a web compose field", "enter", { focus: compose }],
		["return in a web form", "enter", { focus: field }],
	] as [string, string, Parameters<typeof scene>[0]][])(
		"%s",
		(_w, name, over) => {
			expect(key(name, over)).toBe("send");
		},
	);
	test("cmd+delete and delete outside text are deleting", () => {
		expect(key("cmd+backspace", { focus: field })).toBe("delete");
		expect(key("cmd+delete", {})).toBe("delete");
		expect(key("backspace", { bundle: "com.apple.mail" })).toBe("delete");
		expect(key("backspace", { focus: field })).toBe("routine");
	});
	test("a focused button is judged as if it were clicked", () => {
		expect(key("space", { focus: [el("AXButton", "Pay")] })).toBe("spend");
		expect(key("space", { focus: [el("AXButton")] })).toBe("unknown");
		expect(key("enter", { focus: [el("AXButton", "Delete")] })).toBe("delete");
	});
	test("a search box and a document may take Return; anything else asks", () => {
		expect(key("enter", { focus: [el("AXTextField", "Search")] })).toBe(
			"routine",
		);
		expect(key("enter", { focus: [el("AXTextField", "Search or send")] })).toBe(
			"send",
		);
		const doc = {
			bundle: "com.apple.TextEdit",
			url: "",
			focus: [el("AXTextArea")],
		};
		expect(key("enter", doc)).toBe("routine");
		expect(
			key("enter", { bundle: "com.new.thing", url: "", focus: compose }),
		).not.toBe("routine");
		expect(key("enter", { focus: [] })).not.toBe("routine");
	});
	test("only listed keys are plain; shortcuts and single letters outside text ask", () => {
		for (const k of [
			"tab",
			"escape",
			"down",
			"shift+up",
			"pagedown",
			"cmd+c",
			"cmd+a",
			"cmd+f",
		])
			expect(key(k, {})).toBe("routine");
		for (const k of [
			"cmd+v",
			"cmd+q",
			"cmd+w",
			"ctrl+enter",
			"cmd+shift+d",
			"e",
			"shift+3",
			"f5",
			"cmd+r",
			"nonsense",
		])
			expect(key(k, {})).not.toBe("routine");
		expect(key("e", { focus: field })).toBe("routine");
	});
});

describe("typing", () => {
	test("plain into a named field; a new line counts as Return", () => {
		const focus = [el("AXTextArea", "Message body")];
		expect(type("hello", { focus })).toBe("routine");
		expect(type("hello\n", { focus })).toBe("send");
		expect(type("a\tb", { focus })).not.toBe("routine");
		expect(type("hello", { focus: [] })).toBe("unknown");
		expect(type("hello", { focus: [el("AXButton", "Details")] })).toBe(
			"unknown",
		);
		expect(type("hello", { focus: [el("AXTextField")] })).toBe("unknown");
		expect(
			type("a\nb", {
				bundle: "com.apple.TextEdit",
				url: "",
				focus: [el("AXTextArea")],
			}),
		).toBe("routine");
	});
	test.each([
		{ bundle: "com.apple.Terminal" },
		{ bundle: "com.googlecode.iterm2" },
		{ bundle: "dev.warp.Warp-Stable" },
		{ bundle: "com.microsoft.VSCode" },
		{ bundle: "com.todesktop.230313mzl4w4u92" },
		{ bundle: "com.jetbrains.WebStorm" },
		{ bundle: "com.apple.ScriptEditor2" },
		{ bundle: "x.new.app", app: "SuperTerm" },
		{ title: "Cloud Shell - Console" },
	])("a terminal always asks: %j", (over) => {
		const focus = [el("AXTextArea", "input")];
		expect(type("ls", { ...over, focus })).toBe("terminal");
		expect(key("enter", { ...over, focus })).toBe("terminal");
		expect(key("a", { ...over, focus })).toBe("terminal");
	});
	test("a terminal panel inside any app", () => {
		expect(type("ls", { focus: [el("AXTextArea", "Terminal 1, zsh")] })).toBe(
			"terminal",
		);
	});
});

describe("the ways around it", () => {
	test("the browser's own address bar asks: it would open any address", () => {
		for (const label of [
			"Address and search bar",
			"Smart Search Field",
			"Barra de direcciones y de búsqueda",
		])
			for (const bundle of ["com.google.Chrome", "com.apple.Safari"]) {
				const bar: ActScene = {
					front: {
						bundle,
						app: "Browser",
						title: "New Tab",
						url: "chrome://newtab/",
					},
					point: [],
					focus: [el("AXTextField", label), el("AXToolbar")],
				};
				expect(judgeAct({ name: "key", key: "enter" }, bar)).not.toBe(
					"routine",
				);
				expect(judgeAct({ name: "type", text: "x" }, bar)).not.toBe("routine");
				expect(judgeAct({ name: "key", key: "x" }, bar)).not.toBe("routine");
			}
	});
	test("a launcher's search box asks on Return", () => {
		const launcher: ActScene = {
			front: {
				bundle: "com.raycast.macos",
				app: "Raycast",
				title: "",
				url: "",
			},
			point: [],
			focus: [el("AXTextField", "Search for apps and commands")],
		};
		expect(judgeAct({ name: "key", key: "enter" }, launcher)).not.toBe(
			"routine",
		);
	});
	test("a file that can run a script in the browser, or an unknown kind, asks", () => {
		const open = (path: string) =>
			judgeAct({ name: "open_file", path }, scene({}));
		for (const path of [
			"/a/b.txt",
			"/a/plan.PDF",
			"/a/photo.heic",
			"/a/folder",
		])
			expect(open(path)).toBe("routine");
		for (const path of [
			"/a/x.html",
			"/a/x.svg",
			"/a/x.docm",
			"/a/x.ics",
			"/a/x.eml",
			"/a/x.zzz",
			"/a/.hidden",
			"",
		])
			expect(open(path)).toBe("unknown");
	});
	test("a document's own address is not a web page", () => {
		expect(
			click("Details", "AXButton", {
				url: "file:///a/payments/x.txt",
				title: "billing",
			}),
		).toBe("routine");
	});
});

describe("pages and captchas", () => {
	test("a plain address opens; one that does something or carries data asks", () => {
		expect(judgeUrl("https://example.com/news?page=2")).toBe("routine");
		for (const url of [
			"https://x.test/unsubscribe?u=1",
			"https://x.test/a%64min/%64elete",
			"https://x.test/checkout",
			`https://x.test/?q=${"a".repeat(200)}`,
			`https://x.test/${"a".repeat(200)}`,
			"https://x.test/?to=bob@example.com&subject=hi",
			"not a url",
		])
			expect(judgeUrl(url)).not.toBe("routine");
	});
	test.each([
		"I'm not a robot",
		"I’m not a robot",
		"reCAPTCHA",
		"hCaptcha challenge",
		"Verify you are human",
		"Cloudflare Turnstile",
		"No soy un robot",
	])("captcha: %s", (label) => {
		expect(showsCaptcha(scene({ point: [el("AXCheckBox", label)] }))).toBe(
			true,
		);
		expect(showsCaptcha(scene({ focus: [el("AXGroup", label)] }))).toBe(true);
		expect(showsCaptcha(scene({ title: label }))).toBe(true);
	});
	test("an ordinary screen is no captcha", () => {
		expect(showsCaptcha(scene({ point: [el("AXButton", "Details")] }))).toBe(
			false,
		);
	});
});

test("judgeWords says which class, or nothing", () => {
	expect(judgeWords("Send")).toBe("send");
	expect(judgeWords("Details")).toBeUndefined();
});
