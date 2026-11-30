// SEC-1 fix round 1 (D-134 item 1): what the security review of be4c2c5 found the pure judges
// still let through. Control characters that submit a field like Return; a click on a link that
// leaves the list; an address on a listed or approved host that forwards to another one.
// Fictional hosts and words; "c2VjcmV0" stands for data carried out.
import { describe, expect, test } from "vitest";
import {
	type ActScene,
	type ActVerdict,
	judgeAct,
	judgeActOn,
	judgeOpen,
	type SceneElement,
	VERDICT_WORDS,
} from "../../../src/domain/computer_use/act_judge.js";
import type { ComputerAction } from "../../../src/domain/computer_use/policy.js";

const ASKED_KINDS = Object.keys(VERDICT_WORDS);
const expectAsked = (verdict: ActVerdict, why: string) => {
	expect(verdict, why).not.toBe("routine");
	expect(ASKED_KINDS, why).toContain(verdict);
};

const LISTED = ["listed.example"];
/** The fixed list plus a host the owner approved exactly in this task. */
const WITH_APPROVED = [...LISTED, "supplier.example"];

const el = (role: string, ...texts: string[]): SceneElement => ({
	role,
	texts,
});
const link = (url: string, ...texts: string[]): SceneElement => ({
	role: "AXLink",
	texts,
	url,
});
/** A page in the owner's Chrome (mac kind): the keyboard is in the page. */
const page = (
	url: string,
	focus: SceneElement[],
	point: SceneElement[] = [el("AXButton", "Go")],
): ActScene => ({
	front: { bundle: "com.google.Chrome", app: "Google Chrome", title: "R", url },
	point,
	focus: [...focus, el("AXWebArea", "R")],
});
/** A page in the fresh-profile browser (browser kind). */
const freshProfile = (
	url: string,
	focus: SceneElement[],
	point: SceneElement[] = [el("AXButton", "Go")],
): ActScene => ({
	front: { bundle: "browser", app: "Browser", title: "R", url },
	point,
	focus,
});
const search = [el("AXTextField", "Search")];
const typed = (text: string): ComputerAction => ({ name: "type", text });
const hex = (c: string) =>
	`U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;
const range = (from: number, to: number): string[] =>
	Array.from({ length: to - from + 1 }, (_, i) =>
		String.fromCodePoint(from + i),
	);

describe("2. a control character in typed text, off the list, is asked like Return", () => {
	const offList = [
		page("https://new-shop.example/search", search),
		freshProfile("https://new-shop.example/search", search),
	];
	test.each([
		["C0", range(0x00, 0x1f)],
		["DEL", ["\u007f"]],
		["C1", range(0x80, 0x9f)],
		["line and paragraph separators", [" ", " "]],
	] as const)("%s, at the end or in the middle", (_what, chars) => {
		for (const scene of offList)
			for (const c of chars)
				for (const text of [`SECRET${c}`, `SEC${c}RET`])
					expectAsked(
						judgeActOn(typed(text), scene, LISTED),
						`${hex(c)} in ${JSON.stringify(text)} on ${scene.front.bundle}`,
					);
	});

	test("ETX, the probe's case, by itself", () => {
		for (const scene of offList)
			expectAsked(
				judgeActOn(typed("SECRET\u0003"), scene, LISTED),
				scene.front.bundle,
			);
	});

	test("a lone carriage return is Return (asked today too: guard)", () => {
		for (const scene of offList)
			for (const text of ["SECRET\r", "\r"])
				expectAsked(
					judgeActOn(typed(text), scene, LISTED),
					`${JSON.stringify(text)} on ${scene.front.bundle}`,
				);
	});

	test("plain text off the list stays as today (guard)", () => {
		for (const scene of offList)
			expect(judgeActOn(typed("fictional kitchen tiles"), scene, LISTED)).toBe(
				"routine",
			);
	});
});

const clickOn = (label: string): ComputerAction => ({
	name: "click",
	x: 1,
	y: 2,
	element: `AXLink "${label}"`,
});

describe("3. a click on a link judges where the link goes", () => {
	const listedPage = (point: SceneElement[]) => [
		page("https://listed.example/prices", [], point),
		freshProfile("https://listed.example/prices", [], point),
	];

	test("a link to a host not exactly on the list is asked, on a listed page", () => {
		for (const target of [
			"https://evil.example/c2VjcmV0",
			"https://mzxw6ytboi.listed.example/",
			"https://listed.example.evil.example/",
			"http://listed.example/prices",
			"https://listed.example:8443/prices",
			"https://203.0.113.7/",
		])
			for (const point of [
				[link(target, "Prices")],
				// The label is a child of the link: the link is further out.
				[el("AXStaticText", "Prices"), link(target, "Prices")],
			])
				for (const scene of listedPage(point))
					expectAsked(
						judgeActOn(clickOn("Prices"), scene, LISTED),
						`${target} from ${scene.front.bundle}, depth ${point.length}`,
					);
	});

	test("a link to a host off the list is asked on a page off the list too, before any typing", () => {
		const point = [link("https://evil.example/c2VjcmV0", "Prices")];
		for (const scene of [
			page("https://new-shop.example/", [], point),
			freshProfile("https://new-shop.example/", [], point),
		])
			expectAsked(
				judgeActOn(clickOn("Prices"), scene, LISTED),
				scene.front.bundle,
			);
	});

	test("a link to a listed or approved host stays as today (guard)", () => {
		for (const [target, hosts] of [
			["https://listed.example/catalog", LISTED],
			["https://LISTED.example./catalog?page=2", LISTED],
			["https://supplier.example/prices", WITH_APPROVED],
		] as const)
			for (const scene of listedPage([link(target, "Catalog")])) {
				expect(judgeAct(clickOn("Catalog"), scene), target).toBe("routine");
				expect(judgeActOn(clickOn("Catalog"), scene, hosts), target).toBe(
					"routine",
				);
			}
	});
});

describe("4. an address that forwards to another place is asked on any host", () => {
	const shapes = (host: string) => [
		`https://${host}/r?u=https://evil.example/c2VjcmV0`,
		`https://${host}/r?u=http://evil.example/`,
		`https://${host}/r/https://evil.example/c2VjcmV0`,
		`https://${host}/r?u=https%3A%2F%2Fevil.example%2Fc2VjcmV0`,
		`https://${host}/r?u=https%3a%2f%2fevil.example`,
		`https://${host}/r?u=https%3A%2f%2Fevil.example`,
		`https://${host}/r?next=%2F%2Fevil.example`,
		`https://${host}/r?next=%2f%2fevil.example`,
		`https://${host}/r?next=//evil.example`,
		`https://${host}//evil.example/c2VjcmV0`,
		`https://${host}/a//evil.example`,
	];

	test("on a listed host", () => {
		for (const url of shapes("listed.example"))
			expectAsked(judgeOpen(url, LISTED), url);
	});

	test("on a host the owner approved in this task", () => {
		for (const url of shapes("supplier.example"))
			expectAsked(judgeOpen(url, WITH_APPROVED), url);
	});

	test("an address with none of those shapes stays plain on a listed host (guard)", () => {
		for (const url of [
			"https://listed.example/",
			"https://listed.example/prices?page=2",
			"https://listed.example/a/b/c",
			"https://listed.example/files/a%2Fb",
			"https://listed.example/time?at=10%3A30",
			"https://supplier.example/catalog",
		])
			expect(judgeOpen(url, WITH_APPROVED), url).toBe("routine");
	});
});
