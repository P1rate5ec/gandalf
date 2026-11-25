import { describe, expect, test } from "vitest";
import {
	boundaryOf,
	parseMultipart,
} from "../../../src/http/site/multipart.js";

const B = "----x7";
const part = (head: string, body: string | Buffer) =>
	Buffer.concat([
		Buffer.from(`--${B}\r\n${head}\r\n\r\n`),
		Buffer.from(body as string),
		Buffer.from("\r\n"),
	]);
const end = Buffer.from(`--${B}--\r\n`);
const field = (name: string, value: string) =>
	part(`Content-Disposition: form-data; name="${name}"`, value);
const file = (name: string, value: Buffer) =>
	part(
		`Content-Disposition: form-data; name="${name}"; filename="../../a.jpg"\r\nContent-Type: image/jpeg`,
		value,
	);

describe("multipart/form-data", () => {
	test("fields and files, with bytes that look like line ends", () => {
		const bytes = Buffer.from([0xff, 0xd8, 13, 10, 45, 45, 13, 10, 0]);
		const out = parseMultipart(
			Buffer.concat([
				field("name", "Zoë\r\nline"),
				file("photos", bytes),
				file("photos", Buffer.alloc(0)),
				end,
			]),
			B,
		);
		expect(out?.fields.get("name")).toBe("Zoë\r\nline");
		expect(out?.files).toHaveLength(1);
		expect(out?.files[0]?.data.equals(bytes)).toBe(true);
		expect(Object.keys(out?.files[0] ?? {})).toEqual(["field", "data"]);
	});
	test.each([
		["no end", Buffer.concat([field("a", "b")])],
		[
			"no name",
			Buffer.concat([part("Content-Disposition: form-data", "x"), end]),
		],
		[
			"a field sent twice",
			Buffer.concat([field("a", "1"), field("a", "2"), end]),
		],
		[
			"too many parts",
			Buffer.concat([...Array(60).fill(file("p", Buffer.from("x"))), end]),
		],
		["a huge field", Buffer.concat([field("a", "x".repeat(20_000)), end])],
		[
			"a huge header",
			Buffer.concat([
				part(
					`Content-Disposition: form-data; name="a"; x="${"y".repeat(3000)}"`,
					"x",
				),
				end,
			]),
		],
		[
			"text before",
			Buffer.concat([Buffer.from("hello"), field("a", "b"), end]),
		],
		["empty", Buffer.alloc(0)],
	])("refuses %s", (_name, body) => {
		expect(parseMultipart(body, B)).toBeNull();
	});
	test("a __proto__ field is only a name", () => {
		const out = parseMultipart(
			Buffer.concat([field("__proto__", "x"), end]),
			B,
		);
		expect(out?.fields.get("__proto__")).toBe("x");
	});
	test("the boundary", () => {
		expect(boundaryOf(`multipart/form-data; boundary=${B}`)).toBe(B);
		expect(boundaryOf('multipart/form-data; boundary="a b"')).toBe("a b");
		expect(boundaryOf("multipart/form-data")).toBeNull();
		expect(
			boundaryOf(`multipart/form-data; boundary=${"a".repeat(71)}`),
		).toBeNull();
	});
});
