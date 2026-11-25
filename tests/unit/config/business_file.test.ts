// A new version of the business file: whole, valid, the one before it kept, the client's refused.
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { DEFAULT_BUSINESS_CONFIG_PATH } from "../../../src/config/business.js";
import {
	factAt,
	factKeys,
	isClientFile,
	readBusinessFile,
	writeFacts,
} from "../../../src/config/business_file.js";

const NOW = new Date("2030-01-07T15:00:00.000Z");
const TEXT = "# kept\nbusiness:\n  name: Example # why\n";
let dir: string;
let file: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "facts-"));
	file = join(dir, "business.yaml");
	writeFileSync(file, TEXT);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("a fact is written with the comments kept, and the version before it is kept", () => {
	const before = readBusinessFile(file);
	const done = writeFacts(
		file,
		[
			{
				path: "topics.warranty",
				value: { answer: "One year.", approved_by: "owner" },
			},
		],
		{ now: NOW, base_sha256: before.sha256 },
	);
	expect(done.ok).toBe(true);
	const now = readBusinessFile(file);
	expect(now.text).toContain("# kept");
	expect(now.text).toContain("# why");
	expect(now.config.topics.warranty?.answer).toBe("One year.");
	expect(factAt(now.raw, "business.name")).toBe("Example");
	const kept = readdirSync(join(dir, "versions"));
	expect(kept).toHaveLength(1);
	expect(readFileSync(join(dir, "versions", String(kept[0])), "utf8")).toBe(
		TEXT,
	);
	expect(readdirSync(dir).sort()).toEqual(["business.yaml", "versions"]);
	// The same again writes nothing.
	const again = writeFacts(
		file,
		[{ path: "business.name", value: "Example" }],
		{ now: NOW },
	);
	expect(again).toEqual({ ok: true, sha256: now.sha256 });
});

test("what does not validate, a file that moved on, and a file being written change nothing", () => {
	const write = (path: string, value: unknown, base?: string) =>
		writeFacts(file, [{ path, value }], {
			now: NOW,
			...(base === undefined ? {} : { base_sha256: base }),
		});
	expect(write("locale.timezone", "Mars/Olympus")).toMatchObject({
		ok: false,
		code: "invalid",
	});
	expect(write("business.nickname", "x")).toMatchObject({ code: "invalid" });
	expect(write("business.name", "x", "0".repeat(64))).toMatchObject({
		code: "changed",
	});
	writeFileSync(`${file}.lock`, "");
	expect(write("business.name", "x")).toMatchObject({ code: "busy" });
	expect(readFileSync(file, "utf8")).toBe(TEXT);
	expect(writeFacts(join(dir, "none.yaml"), [], { now: NOW })).toMatchObject({
		code: "missing",
	});
});

test("an empty section or file can take a fact, and an invalid file is refused", () => {
	// A file that does not validate as it is stays as it is.
	writeFileSync(file, "business:\nlocale:\n");
	expect(
		writeFacts(file, [{ path: "business.name", value: "Example" }], {
			now: NOW,
		}),
	).toMatchObject({ ok: false, code: "invalid" });
	writeFileSync(file, "business: {}\n");
	expect(
		writeFacts(file, [{ path: "business.name", value: "Example" }], {
			now: NOW,
		}).ok,
	).toBe(true);
	expect(readBusinessFile(file).config.business.name).toBe("Example");
	writeFileSync(file, "");
	expect(
		writeFacts(file, [{ path: "business.name", value: "Example" }], {
			now: NOW,
		}).ok,
	).toBe(true);
});

test("the client's own file is refused unless it is named, and limits are not facts", () => {
	const before = readFileSync(DEFAULT_BUSINESS_CONFIG_PATH, "utf8");
	expect(isClientFile(DEFAULT_BUSINESS_CONFIG_PATH)).toBe(true);
	expect(
		writeFacts(
			DEFAULT_BUSINESS_CONFIG_PATH,
			[{ path: "business.name", value: "X" }],
			{ now: NOW },
		),
	).toMatchObject({ ok: false, code: "client_file" });
	expect(readFileSync(DEFAULT_BUSINESS_CONFIG_PATH, "utf8")).toBe(before);
	for (const path of [
		"limits.max_calls",
		"retention.call_days",
		"business",
		"a.__proto__",
		"business.name.b.c.d",
		"../x",
	])
		expect(factKeys(path), path).toBeUndefined();
});
