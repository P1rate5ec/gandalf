// FROZEN (fix round 2, security review F5; D-146 rule 3). RED written by the test author; implementers
// may not edit this file. Pure.
//
// gandalf's own pages (the assistant, OWNER_PORT 4320, and the inspection UI, ADMIN_PORT 4301) are
// approval surfaces whatever spelling of this machine the address uses. The probe found
// `a.localhost` and `<name>.local` (this Mac's Bonjour name) not matched. Both reach this machine:
// every `*.localhost` name is loopback (RFC 6761), and `<name>.local` is how the Mac names itself.
// `127.0.0.2` (all of 127/8) and `[::1]` already match: controls.
// NOT pinned here (a named limit): a custom port other than the configured ones, and the DevTools
// window (its console is judged `terminal`, now tier 2 by D-147 rule 1).
//
// Interfaces: isOwnPage(front, ports) in src/domain/computer_use/mac_policy.ts and
// touchesApprovalSurface(action, scene, url?, ports?) in src/domain/computer_use/approval_surface.ts,
// both as they are today.
import { describe, expect, test } from "vitest";
import type { ActScene } from "../../../src/domain/computer_use/act_judge.js";
import {
	DEFAULT_OWN_PORTS,
	touchesApprovalSurface,
} from "../../../src/domain/computer_use/approval_surface.js";
import { isOwnPage } from "../../../src/domain/computer_use/mac_policy.js";
import type { ComputerAction } from "../../../src/domain/computer_use/policy.js";

const scene = (url: string): ActScene => ({
	front: { bundle: "com.google.Chrome", app: "Google Chrome", title: "", url },
	point: [{ role: "AXButton", texts: ["Approve"] }],
	focus: [],
});
const click: ComputerAction = {
	name: "click",
	screen: "s1",
	element: 'AXButton "Approve"',
};
const OPEN: ComputerAction = { name: "open_app" };

const NEW = [
	"http://a.localhost:4301/desk/approvals/1",
	"http://approvals.localhost:4320/",
	"http://studio.local:4301/desk",
	"http://Bobbys-MacBook-Pro.local:4320/api/approvals/1",
];
const KNOWN = [
	"http://127.0.0.2:4320/",
	"http://[::1]:4301/desk",
	"http://localhost:4301/desk",
];

describe("own pages by any loopback or local spelling of this machine", () => {
	test.each(NEW)("%s is one of gandalf's own pages (isOwnPage)", (url) => {
		expect(isOwnPage({ url, title: "" }, DEFAULT_OWN_PORTS)).toBe(true);
	});

	test.each(NEW)("%s in front: a click is on an approval surface", (url) => {
		expect(touchesApprovalSurface(click, scene(url))).toBe(true);
	});

	test.each(NEW)("opening %s touches an approval surface", (url) => {
		expect(
			touchesApprovalSurface(OPEN, scene("https://example.com/"), url),
		).toBe(true);
	});

	test.each(KNOWN)("%s already matches (control)", (url) => {
		expect(isOwnPage({ url, title: "" }, DEFAULT_OWN_PORTS)).toBe(true);
		expect(touchesApprovalSurface(click, scene(url))).toBe(true);
	});
});

describe("controls: other pages are not own pages", () => {
	test.each([
		"https://example.com/",
		"https://example.local.com:4301/",
		"https://localhost.example.com:4301/",
		"http://localhost:8080/",
		"http://a.localhost:8080/",
	])("%s is not gandalf's own page", (url) => {
		expect(isOwnPage({ url, title: "" }, DEFAULT_OWN_PORTS)).toBe(false);
	});
});
