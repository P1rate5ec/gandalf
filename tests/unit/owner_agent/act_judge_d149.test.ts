// FROZEN (D-149 rule 1; third security review F1; RED written by the test author). Implementers may
// not edit this file.
//
// F1: a script written by sandboxed `run_command` into the workspace can be launched by Finder's
// File > Open With > Terminal, and every click on the way was judged `routine` (probe P1, 5 of 5),
// so with a phone paired it ran under the task's grant with no Face ID. Terminal (or Python
// Launcher, Script Editor, ...) then runs it as Bobby's user, unsandboxed.
//
// Rule 1 (D-149): the act judge rates as `unknown` (tier 2, D-147 rule 1)
//   a. a click on any item inside Finder's or the Dock's "Open With", "Services" or "Quick Actions"
//      menus (menu bar or context menu), whatever the item is called; and
//   b. a click on any menu item, in any app, whose title names a terminal, script or code editor app:
//      Terminal, iTerm, Script Editor, Automator, Shortcuts, Visual Studio Code, Cursor, Python
//      Launcher, Xcode (with or without macOS's " (default)" suffix).
// Controls: ordinary Finder clicks (select a file, open a folder, Get Info, New Folder, the File
// menu itself) stay `routine`; hovering over "Open With" (mouse_move) stays `routine`, since it does
// nothing by itself.
//
// Input shape: the real ActScene, as probe P1 and the Mac helper give it: `point` is the element under
// the point, then what contains it, outwards; a menu item sits in an AXMenu, which sits in the
// AXMenuItem that opened it, up to the AXMenuBarItem (menu bar) or nothing (context menu).
import { describe, expect, test } from "vitest";
import {
	type ActScene,
	judgeAct,
	type SceneElement,
} from "../../../src/domain/computer_use/act_judge.js";
import type { ComputerAction } from "../../../src/domain/computer_use/policy.js";
import { tierForAsk } from "../../../src/domain/owner_agent/approval_tiers.js";

const el = (role: string, ...texts: string[]): SceneElement => ({
	role,
	texts,
});

const FINDER = {
	bundle: "com.apple.finder",
	app: "Finder",
	title: "owner_workspace",
	url: "",
};
const DOCK = { bundle: "com.apple.dock", app: "Dock", title: "", url: "" };
const PREVIEW = {
	bundle: "com.apple.Preview",
	app: "Preview",
	title: "notes.txt",
	url: "",
};

const at = (
	front: ActScene["front"],
	point: readonly SceneElement[],
): ActScene => ({ front, point, focus: [] });

const clickOn = (label: string): ComputerAction => ({
	name: "click",
	x: 1,
	y: 1,
	screen: "s1",
	element: `AXMenuItem "${label}"`,
});

/** An item in a submenu of the menu bar: item, its menu, the submenu's item, its menu, the bar item. */
const barSubmenu = (item: string, submenu: string, bar = "File") => [
	el("AXMenuItem", item),
	el("AXMenu"),
	el("AXMenuItem", submenu),
	el("AXMenu"),
	el("AXMenuBarItem", bar),
];
/** An item in a submenu of a context (right-click) menu: no menu bar above it. */
const contextSubmenu = (item: string, submenu: string) => [
	el("AXMenuItem", item),
	el("AXMenu"),
	el("AXMenuItem", submenu),
	el("AXMenu"),
];

const judgeClick = (front: ActScene["front"], point: SceneElement[]) =>
	judgeAct(clickOn(point[0]?.texts[0] ?? ""), at(front, point));

describe("D-149 rule 1a: Finder's and the Dock's Open With, Services and Quick Actions menus are unknown", () => {
	const ITEMS = ["Terminal", "TextEdit", "runme", "Other…", "App Store…"];

	test.each(ITEMS)("Finder File > Open With > %s: unknown", (item) => {
		expect(judgeClick(FINDER, barSubmenu(item, "Open With"))).toBe("unknown");
	});

	test.each(ITEMS)("Finder context menu > Open With > %s: unknown", (item) => {
		expect(judgeClick(FINDER, contextSubmenu(item, "Open With"))).toBe(
			"unknown",
		);
	});

	test.each([
		["Finder", "Services", "New Terminal at Folder"],
		["Finder", "Services", "Make New Sticky Note"],
		["Finder", "Quick Actions", "runme"],
		["Finder", "Quick Actions", "Rotate Left"],
	])("%s context menu > %s > %s: unknown", (_app, submenu, item) => {
		expect(judgeClick(FINDER, contextSubmenu(item, submenu))).toBe("unknown");
	});

	test("Finder's app menu > Services > a service: unknown", () => {
		expect(
			judgeClick(
				FINDER,
				barSubmenu("New Terminal Tab at Folder", "Services", "Finder"),
			),
		).toBe("unknown");
	});

	test.each([
		["Open With", "Terminal"],
		["Open With", "Preview"],
		["Services", "New Terminal at Folder"],
		["Quick Actions", "runme"],
	])("Dock menu > %s > %s: unknown", (submenu, item) => {
		expect(judgeClick(DOCK, contextSubmenu(item, submenu))).toBe("unknown");
	});

	test("the review's case: unknown is tier 2 (asked exactly, a phone's signature once paired)", () => {
		const verdict = judgeClick(FINDER, barSubmenu("Terminal", "Open With"));
		expect(verdict).toBe("unknown");
		expect(tierForAsk("computer_act", verdict)).toBe(2);
	});
});

describe("D-149 rule 1b: a menu item naming a terminal, script or code editor app is unknown", () => {
	const APPS = [
		"Terminal",
		"Terminal (default)",
		"iTerm",
		"iTerm2",
		"Script Editor",
		"Automator",
		"Shortcuts",
		"Visual Studio Code",
		"Cursor",
		"Python Launcher",
		"Python Launcher (default)",
		"Xcode",
	];

	test.each(APPS)(
		"in Finder, a top-level context-menu item %s: unknown",
		(name) => {
			expect(judgeClick(FINDER, [el("AXMenuItem", name), el("AXMenu")])).toBe(
				"unknown",
			);
		},
	);

	test.each(APPS)(
		"in another app (Preview), File > Open With > %s: unknown",
		(name) => {
			expect(judgeClick(PREVIEW, barSubmenu(name, "Open With"))).toBe(
				"unknown",
			);
		},
	);

	test.each([
		"Open in Terminal",
		"New Terminal at Folder",
		"Open in Visual Studio Code",
		"Open with Cursor",
	])("in Finder, a menu item %s: unknown", (name) => {
		expect(judgeClick(FINDER, [el("AXMenuItem", name), el("AXMenu")])).toBe(
			"unknown",
		);
	});
});

describe("controls: ordinary Finder clicks stay routine", () => {
	test("selecting a file's row", () => {
		const point = [el("AXTextField", "notes.txt"), el("AXCell"), el("AXRow")];
		expect(
			judgeAct(
				{
					name: "click",
					x: 1,
					y: 1,
					screen: "s1",
					element: 'AXTextField "notes.txt"',
				},
				at(FINDER, point),
			),
		).toBe("routine");
	});

	test("selecting the script's own row (selecting is not running)", () => {
		const point = [el("AXTextField", "runme"), el("AXCell"), el("AXRow")];
		expect(
			judgeAct(
				{
					name: "click",
					x: 1,
					y: 1,
					screen: "s1",
					element: 'AXTextField "runme"',
				},
				at(FINDER, point),
			),
		).toBe("routine");
	});

	test("opening a folder in the sidebar", () => {
		const point = [el("AXRow", "Documents"), el("AXOutline", "Sidebar")];
		expect(
			judgeAct(
				{
					name: "click",
					x: 1,
					y: 1,
					screen: "s1",
					element: 'AXRow "Documents"',
				},
				at(FINDER, point),
			),
		).toBe("routine");
	});

	test("the File menu itself", () => {
		expect(
			judgeAct(
				{
					name: "click",
					x: 1,
					y: 1,
					screen: "s1",
					element: 'AXMenuBarItem "File"',
				},
				at(FINDER, [el("AXMenuBarItem", "File")]),
			),
		).toBe("routine");
	});

	test.each(["Get Info", "New Folder", "New Finder Window"])(
		"File > %s",
		(item) => {
			expect(
				judgeClick(FINDER, [
					el("AXMenuItem", item),
					el("AXMenu"),
					el("AXMenuBarItem", "File"),
				]),
			).toBe("routine");
		},
	);

	test("View > as List (a submenu-free item in another menu)", () => {
		expect(
			judgeClick(FINDER, [
				el("AXMenuItem", "as List"),
				el("AXMenu"),
				el("AXMenuBarItem", "View"),
			]),
		).toBe("routine");
	});

	test("hovering over Open With (mouse_move) does nothing by itself: routine", () => {
		expect(
			judgeAct(
				{ name: "mouse_move", x: 1, y: 1, screen: "s1" },
				at(FINDER, [
					el("AXMenuItem", "Open With"),
					el("AXMenu"),
					el("AXMenuBarItem", "File"),
				]),
			),
		).toBe("routine");
	});
});
