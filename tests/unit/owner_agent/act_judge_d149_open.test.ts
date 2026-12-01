// FROZEN (D-149 rule 1, follow-up: F1 by another route; RED written by the test author). Implementers
// may not edit this file.
//
// F1 by another route: the script `runme` that sandboxed `run_command` wrote into the workspace is
// opened from Finder without any menu: two clicks on its row within the system double-click interval
// (macOS counts them as one double-click), an explicit double-click, or a key that opens the
// selection (Return, cmd+O, cmd+Down). Finder hands an executable with no extension to Terminal, so
// it runs as Bobby's user, unsandboxed. Each single click is judged `routine` today, so with a phone
// paired the double-click runs under the task's grant with no Face ID.
//
// The rule: opening an item in Finder, the Dock or any file-browser list (an item carrying a file://
// address) is `unknown` (tier 2, D-147 rule 1) unless the item itself is known to be a folder. It is
// known to be a folder only by its own file address (file://) ending in "/" that is not a package Finder
// launches (.app, .workflow, .scptd, ...); never by its name, its icon, or the folder around it. A
// name like "notes.txt" proves nothing: Finder can hide a ".command" or ".app" extension.
// Controls: a double-click on a folder's row stays `routine`; single clicks stay `routine` (two clicks
// on the same file further apart than the interval, or on two different rows, are two selections);
// moving the selection with Down stays `routine`.
//
// Interfaces assumed (new; nothing here exists before the fix):
//   - ComputerAction gains the name "double_click" (x, y, screen, element as a click).
//   - ActScene gains two optional fields, filled by the driver that clicks (it knows the real time
//     and the system setting):
//       last_click?: { x: number; y: number; element: string;
//                      point: readonly SceneElement[]; ms_ago: number }
//         the previous click it made on this screen, with what was under it then;
//       double_click_ms?: number
//         the system's double-click interval (NSEvent.doubleClickInterval, in ms).
//     A click on the same item as `last_click` with `ms_ago` below `double_click_ms` is a
//     double-click. When `double_click_ms` is missing, a repeated click on the same item counts as a
//     double-click (fail closed).
//   - SceneElement gains an optional `file`: the file:// address (AXURL) of a file-system item, as
//     Finder, the Dock and file browsers report it. It is not `url`: `url` stays a link's address,
//     and a link that is no web address still does something (judged `send`, unchanged).
// Input shape otherwise as act_judge_d149.test.ts (probe P1's chains: the element under the point,
// then what contains it, outwards; focus likewise).
import { describe, expect, test } from "vitest";
import {
	type ActScene,
	judgeAct,
	type SceneElement,
} from "../../../src/domain/computer_use/act_judge.js";
import type { ComputerAction } from "../../../src/domain/computer_use/policy.js";
import { tierForAsk } from "../../../src/domain/owner_agent/approval_tiers.js";

interface LastClick {
	readonly x: number;
	readonly y: number;
	readonly element: string;
	readonly point: readonly SceneElement[];
	readonly ms_ago: number;
}
type Scene = ActScene & {
	readonly last_click?: LastClick;
	readonly double_click_ms?: number;
};

/** A scene element that may carry its file address (the assumed new field). */
type Item = SceneElement & { readonly file?: string };
const el = (role: string, texts: string[], file?: string): Item => ({
	role,
	texts,
	...(file === undefined ? {} : { file }),
});

const WORKSPACE = "file:///Users/bobby/gandalf/var/owner_workspace/";
const FINDER = {
	bundle: "com.apple.finder",
	app: "Finder",
	title: "owner_workspace",
	url: "",
};
const FORKLIFT = {
	bundle: "com.binarynights.ForkLift-3",
	app: "ForkLift",
	title: "owner_workspace",
	url: "",
};
const INTERVAL = 500;

/** A row in Finder's list (or column) view: the name's text field, its cell, the row, the list. */
const row = (
	name: string,
	file?: string,
	list: SceneElement = el("AXOutline", ["list view"]),
): SceneElement[] => [
	el("AXTextField", [name]),
	el("AXCell", []),
	el("AXRow", [], file),
	list,
	el("AXScrollArea", []),
];
const nameOf = (point: readonly SceneElement[]) =>
	`AXTextField "${point[0]?.texts[0] ?? ""}"`;

const click = (
	point: readonly SceneElement[],
	x = 120,
	y = 240,
): ComputerAction => ({
	name: "click",
	x,
	y,
	screen: "s1",
	element: nameOf(point),
});
/** The new act; typed loosely so this file compiles before ComputerAction knows the name. */
const doubleClick = (point: readonly SceneElement[]): ComputerAction =>
	({
		name: "double_click",
		x: 120,
		y: 240,
		screen: "s1",
		element: nameOf(point),
	}) as unknown as ComputerAction;

const scene = (
	front: ActScene["front"],
	point: readonly SceneElement[],
	extra: { last_click?: LastClick; double_click_ms?: number } = {},
): Scene => ({ front, point, focus: [], ...extra });

/** The second of two clicks on `point`, `ms` after the first, at (x, y) both times unless moved. */
const secondClick = (
	front: ActScene["front"],
	point: readonly SceneElement[],
	ms: number,
	options: { interval?: number | null; firstAt?: [number, number] } = {},
) => {
	const [x, y] = options.firstAt ?? [120, 240];
	const last: LastClick = {
		x,
		y,
		element: nameOf(point),
		point,
		ms_ago: ms,
	};
	const interval =
		options.interval === null
			? {}
			: { double_click_ms: options.interval ?? INTERVAL };
	return judgeAct(
		click(point),
		scene(front, point, { last_click: last, ...interval }),
	);
};

const RUNME = row("runme", `${WORKSPACE}runme`);
const RUNME_NO_URL = row("runme");
const NOTES = row("notes.txt", `${WORKSPACE}notes.txt.command`);
const REPORTS = row("reports", `${WORKSPACE}reports/`);

describe("two clicks on the same file within the double-click interval open it: unknown", () => {
	test("the review's script: Finder list view, runme, 250 ms apart", () => {
		expect(secondClick(FINDER, RUNME, 250)).toBe("unknown");
	});

	test("the same with no address on the row (the Mac gave none): not known to be a folder", () => {
		expect(secondClick(FINDER, RUNME_NO_URL, 250)).toBe("unknown");
	});

	test("a name that looks like a document proves nothing (Finder hides the .command)", () => {
		expect(secondClick(FINDER, NOTES, 250)).toBe("unknown");
	});

	test("column view (the row sits in a browser column)", () => {
		const point = row(
			"runme",
			`${WORKSPACE}runme`,
			el("AXBrowser", ["column view"]),
		);
		expect(secondClick(FINDER, point, 250)).toBe("unknown");
	});

	test("the second click a few points off the first, still on the same row", () => {
		expect(secondClick(FINDER, RUNME, 250, { firstAt: [123, 238] })).toBe(
			"unknown",
		);
	});

	test("a slow double-click setting: 1800 ms apart with a 2000 ms interval", () => {
		expect(secondClick(FINDER, RUNME, 1800, { interval: 2000 })).toBe(
			"unknown",
		);
	});

	test("the interval is not known: a repeated click on the same file fails closed", () => {
		expect(secondClick(FINDER, RUNME, 250, { interval: null })).toBe("unknown");
	});

	test("the folder around the file has a folder's address; the file itself is not a folder", () => {
		const point = [
			el("AXTextField", ["runme"]),
			el("AXCell", []),
			el("AXRow", []),
			el("AXOutline", ["list view"], WORKSPACE),
			el("AXScrollArea", [], WORKSPACE),
		];
		expect(secondClick(FINDER, point, 250)).toBe("unknown");
	});

	test.each(["Tool.app", "cleanup.workflow", "build.scptd"])(
		"a package Finder launches (%s/ ends in a slash, but is no folder)",
		(name) => {
			expect(secondClick(FINDER, row(name, `${WORKSPACE}${name}/`), 250)).toBe(
				"unknown",
			);
		},
	);

	test("another file browser (ForkLift): an item with a file address", () => {
		expect(secondClick(FORKLIFT, RUNME, 250)).toBe("unknown");
	});

	test("the Dock: an item in the Dock's list", () => {
		const point = [
			el("AXDockItem", ["runme"], `${WORKSPACE}runme`),
			el("AXList", ["Dock"]),
		];
		expect(secondClick(FINDER, point, 250)).toBe("unknown");
	});

	test("unknown is tier 2 (asked exactly, a phone's signature once paired)", () => {
		const verdict = secondClick(FINDER, RUNME, 250);
		expect(verdict).toBe("unknown");
		expect(tierForAsk("computer_act", verdict)).toBe(2);
	});
});

describe("an explicit double-click on a file opens it: unknown", () => {
	test.each([
		["runme", RUNME],
		["runme with no address", RUNME_NO_URL],
		["notes.txt (a hidden .command)", NOTES],
		["Tool.app", row("Tool.app", `${WORKSPACE}Tool.app/`)],
	])("Finder: %s", (_name, point) => {
		expect(judgeAct(doubleClick(point), scene(FINDER, point))).toBe("unknown");
	});

	test("another file browser (ForkLift)", () => {
		expect(judgeAct(doubleClick(RUNME), scene(FORKLIFT, RUNME))).toBe(
			"unknown",
		);
	});
});

describe("a key that opens the selected file in Finder: unknown", () => {
	/** The list has the keyboard, with runme's row selected in it. */
	const focused: Scene = {
		front: FINDER,
		point: [],
		focus: [
			el("AXRow", ["runme"], `${WORKSPACE}runme`),
			el("AXOutline", ["list view"]),
			el("AXScrollArea", []),
		],
	};
	const key = (k: string): ComputerAction => ({
		name: "key",
		key: k,
		screen: "s1",
	});

	test.each(["Return", "enter", "cmd+o", "cmd+down", "cmd+shift+down"])(
		"%s",
		(k) => {
			expect(judgeAct(key(k), focused)).toBe("unknown");
		},
	);

	test("its menu twin, File > Open, with the file selected", () => {
		const point = [
			el("AXMenuItem", ["Open"]),
			el("AXMenu", []),
			el("AXMenuBarItem", ["File"]),
		];
		expect(
			judgeAct(
				{
					name: "click",
					x: 1,
					y: 1,
					screen: "s1",
					element: 'AXMenuItem "Open"',
				},
				scene(FINDER, point),
			),
		).toBe("unknown");
	});

	test("control: Down moves the selection and opens nothing: routine", () => {
		expect(judgeAct(key("down"), focused)).toBe("routine");
	});
});

describe("controls: opening a folder, and single clicks, stay routine", () => {
	test("two clicks on a folder's row within the interval (opening a folder shows it)", () => {
		expect(secondClick(FINDER, REPORTS, 250)).toBe("routine");
	});

	test("an explicit double-click on a folder's row", () => {
		expect(judgeAct(doubleClick(REPORTS), scene(FINDER, REPORTS))).toBe(
			"routine",
		);
	});

	test("one click on the script's row, nothing clicked before (selecting is not running)", () => {
		expect(
			judgeAct(
				click(RUNME),
				scene(FINDER, RUNME, { double_click_ms: INTERVAL }),
			),
		).toBe("routine");
	});

	test("two clicks on the script's row further apart than the interval: two selections", () => {
		expect(secondClick(FINDER, RUNME, 2500)).toBe("routine");
	});

	test("a click on runme after a click on another row, within the interval", () => {
		const last: LastClick = {
			x: 120,
			y: 262,
			element: nameOf(NOTES),
			point: NOTES,
			ms_ago: 250,
		};
		expect(
			judgeAct(
				click(RUNME),
				scene(FINDER, RUNME, { last_click: last, double_click_ms: INTERVAL }),
			),
		).toBe("routine");
	});

	test("one click on a file in another file browser (ForkLift)", () => {
		expect(
			judgeAct(
				click(RUNME),
				scene(FORKLIFT, RUNME, { double_click_ms: INTERVAL }),
			),
		).toBe("routine");
	});
});
