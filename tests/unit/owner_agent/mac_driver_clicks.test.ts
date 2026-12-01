// The real Mac driver's scene pieces for D-149's follow-up (opening a file by double-click):
// pure functions only; nothing is clicked and no helper runs.
import { describe, expect, test } from "vitest";
import {
	chainOf,
	doubleClickMs,
	withClicks,
} from "../../../src/adapters/computer/mac_driver.js";
import type { ActScene } from "../../../src/domain/computer_use/act_judge.js";

const SCENE: ActScene = {
	front: { bundle: "com.apple.finder", app: "Finder", title: "w", url: "" },
	point: [{ role: "AXRow", texts: [] }],
	focus: [],
};

describe("the system double-click interval", () => {
	test("seconds as `defaults` prints them become ms", () => {
		expect(doubleClickMs("0.5\n")).toBe(500);
		expect(doubleClickMs("1.4")).toBe(1400);
		expect(doubleClickMs("2")).toBe(2000);
	});

	test("anything unreadable stays unset (the judge then fails closed)", () => {
		for (const odd of [
			"",
			"\n",
			"0",
			"-1",
			"abc",
			"1e3",
			"0.5 0.6",
			"The domain/default pair of (kCFPreferencesAnyApplication, x) does not exist",
		])
			expect(doubleClickMs(odd)).toBeUndefined();
	});
});

describe("the scene the judge sees for a click", () => {
	test("the previous click, with the time since it, and the interval", () => {
		const point = [{ role: "AXTextField", texts: ["runme"] }];
		const scene = withClicks(
			SCENE,
			{ x: 1, y: 2, element: 'AXTextField "runme"', point, at_ms: 1000 },
			1250,
			500,
		);
		expect(scene.last_click).toEqual({
			x: 1,
			y: 2,
			element: 'AXTextField "runme"',
			point,
			ms_ago: 250,
		});
		expect(scene.double_click_ms).toBe(500);
		expect(scene.point).toBe(SCENE.point);
	});

	test("no previous click and no interval: neither field, nothing else changed", () => {
		expect(withClicks(SCENE, undefined, 5, undefined)).toEqual(SCENE);
	});

	test("a clock that went back counts as no gap", () => {
		const scene = withClicks(
			SCENE,
			{ x: 0, y: 0, element: "e", point: [], at_ms: 2000 },
			1000,
			500,
		);
		expect(scene.last_click?.ms_ago).toBe(0);
	});
});

describe("an item's file address from the helper", () => {
	test("a file:// AXURL on an item is its file, not a link address", () => {
		expect(
			chainOf([
				{ role: "AXRow", texts: [], url: "file:///w/runme" },
				{ role: "AXDockItem", texts: ["x"], url: "FILE:///w/x/" },
			]),
		).toEqual([
			{ role: "AXRow", texts: [], file: "file:///w/runme" },
			{ role: "AXDockItem", texts: ["x"], file: "FILE:///w/x/" },
		]);
	});

	test("AXDocument comes as `file`; anything not file:// there is dropped", () => {
		expect(
			chainOf([
				{ role: "AXWindow", texts: [], file: "file:///w/a.txt" },
				{ role: "AXWindow", texts: [], file: "https://x.test/" },
			]),
		).toEqual([
			{ role: "AXWindow", texts: [], file: "file:///w/a.txt" },
			{ role: "AXWindow", texts: [] },
		]);
	});

	test("a link keeps its address as url, file:// or not; web addresses stay url", () => {
		expect(
			chainOf([
				{ role: "AXLink", texts: ["a"], url: "file:///etc/passwd" },
				{ role: "AXButton", texts: ["b"], url: "https://x.test/" },
			]),
		).toEqual([
			{ role: "AXLink", texts: ["a"], url: "file:///etc/passwd" },
			{ role: "AXButton", texts: ["b"], url: "https://x.test/" },
		]);
	});

	test("a shape the helper should not send is nothing at all", () => {
		expect(chainOf([{ role: "AXRow" }])).toEqual([]);
		expect(chainOf("x")).toEqual([]);
	});
});
