// The transport client's NDJSON reader: bytes in, one parsed JSON value per line out. It fails
// closed (a typed BrainContractError, never a skipped line) and is bounded in line and total size.
import { describe, expect, test } from "vitest";
import { BrainContractError } from "../../../src/voice_loop/errors.js";
import { readNdjson } from "../../../src/voice_loop/ndjson_reader.js";

const LIMITS = { max_line_bytes: 64, max_response_bytes: 256 };
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

async function* chunksOf(parts: readonly Uint8Array[]) {
	for (const part of parts) yield part;
}

async function collect(
	parts: readonly Uint8Array[],
	limits = LIMITS,
): Promise<unknown[]> {
	const out: unknown[] = [];
	for await (const value of readNdjson(chunksOf(parts), limits))
		out.push(value);
	return out;
}

/** The values read before the failure, and the failure's reason. */
async function failure(parts: readonly Uint8Array[], limits = LIMITS) {
	const seen: unknown[] = [];
	try {
		for await (const value of readNdjson(chunksOf(parts), limits))
			seen.push(value);
	} catch (error) {
		expect(error).toBeInstanceOf(BrainContractError);
		return { seen, reason: (error as BrainContractError).reason };
	}
	throw new Error("the reader did not fail");
}

describe("readNdjson", () => {
	test("whole lines in one chunk", async () => {
		expect(await collect([bytes('{"a":1}\n{"b":2}\n')])).toEqual([
			{ a: 1 },
			{ b: 2 },
		]);
	});

	test("an empty body is no lines", async () => {
		expect(await collect([])).toEqual([]);
		expect(await collect([new Uint8Array(0)])).toEqual([]);
	});

	test("a line split across chunks, at every byte position", async () => {
		const whole = bytes('{"a":"xy"}\n{"b":[1,2]}\n');
		for (let cut = 0; cut <= whole.length; cut++) {
			const parts = [whole.slice(0, cut), whole.slice(cut)];
			expect(await collect(parts), `cut at ${cut}`).toEqual([
				{ a: "xy" },
				{ b: [1, 2] },
			]);
		}
	});

	test("one byte per chunk", async () => {
		const whole = bytes('{"a":1}\n{"b":2}\n');
		const parts = [...whole].map((b) => Uint8Array.of(b));
		expect(await collect(parts)).toEqual([{ a: 1 }, { b: 2 }]);
	});

	test("a multi-byte character split across chunks, at every byte position", async () => {
		// "é" is 2 bytes, "€" 3, the emoji 4 (a surrogate pair in UTF-16).
		const value = { text: "café €5 \u{1F600}" };
		const whole = bytes(`${JSON.stringify(value)}\n`);
		for (let cut = 0; cut <= whole.length; cut++) {
			const parts = [whole.slice(0, cut), whole.slice(cut)];
			expect(await collect(parts), `cut at ${cut}`).toEqual([value]);
		}
	});

	test("a trailing partial line fails closed after the whole lines before it", async () => {
		const { seen, reason } = await failure([bytes('{"a":1}\n{"b":2')]);
		expect(seen).toEqual([{ a: 1 }]);
		expect(reason).toBe("truncated_line");
	});

	test("a trailing partial line that is valid JSON is still refused", async () => {
		const { seen, reason } = await failure([bytes('{"a":1}')]);
		expect(seen).toEqual([]);
		expect(reason).toBe("truncated_line");
	});

	test("malformed JSON fails closed and is not skipped", async () => {
		const { seen, reason } = await failure([
			bytes('{"a":1}\n{not json}\n{"c":3}\n'),
		]);
		expect(seen).toEqual([{ a: 1 }]);
		expect(reason).toBe("malformed_json");
	});

	test("an empty line is malformed, not skipped", async () => {
		const { seen, reason } = await failure([bytes('{"a":1}\n\n{"c":3}\n')]);
		expect(seen).toEqual([{ a: 1 }]);
		expect(reason).toBe("malformed_json");
	});

	test("bytes that are not UTF-8 fail closed", async () => {
		const bad = Uint8Array.of(0x7b, 0x22, 0xff, 0x22, 0x7d, 0x0a);
		expect((await failure([bad])).reason).toBe("invalid_utf8");
	});

	test("a line of exactly the line bound is read; one byte more is refused", async () => {
		const pad = (n: number) => `"${"x".repeat(n - 2)}"`;
		expect(await collect([bytes(`${pad(64)}\n`)])).toEqual(["x".repeat(62)]);
		expect((await failure([bytes(`${pad(65)}\n`)])).reason).toBe(
			"line_too_long",
		);
	});

	test("an oversized line is refused before its line feed arrives", async () => {
		let pulled = 0;
		async function* endless() {
			for (;;) {
				pulled++;
				yield bytes("x".repeat(16));
			}
		}
		const read = async () => {
			for await (const _ of readNdjson(endless(), LIMITS)) {
				// never reached: no line feed is ever sent
			}
		};
		await expect(read()).rejects.toMatchObject({ reason: "line_too_long" });
		expect(pulled).toBeLessThanOrEqual(5);
	});

	test("a response over the total bound is refused, lines before it delivered", async () => {
		const line = bytes(`"${"y".repeat(60)}"\n`); // 63 bytes
		const { seen, reason } = await failure([line, line, line, line, line]);
		expect(seen).toHaveLength(4);
		expect(reason).toBe("response_too_large");
	});

	test("the error message carries the reason and never the line's text", async () => {
		try {
			await collect([bytes('{"secret":"caller words"\n')]);
			throw new Error("not reached");
		} catch (error) {
			expect(String((error as Error).message)).not.toContain("caller words");
			expect(String((error as Error).message)).toContain("malformed_json");
		}
	});

	test("a line ending in a carriage return is refused: the brain ends a line with a line feed alone", async () => {
		const { seen, reason } = await failure([bytes('{"a":1}\n{"b":2}\r\n')]);
		expect(seen).toEqual([{ a: 1 }]);
		expect(reason).toBe("malformed_json");
	});

	test("a leading byte-order mark is refused, not skipped", async () => {
		const marked = new Uint8Array([0xef, 0xbb, 0xbf, ...bytes('{"a":1}\n')]);
		expect((await failure([marked])).reason).toBe("malformed_json");
		// Not on a later line either.
		const later = [bytes('{"a":1}\n'), marked];
		expect(await failure(later)).toEqual({
			seen: [{ a: 1 }],
			reason: "malformed_json",
		});
	});

	test.each([
		['{"a":1,"a":2}', "at the top"],
		['{"x":{"b":1,"c":2,"b":3}}', "in a nested object"],
		['{"x":[{"k":1,"k":1}]}', "inside an array"],
		['{"a":1,"\\u0061":2}', "written with an escape"],
		['{"":1,"":2}', "an empty key"],
	])("a key named twice is duplicate_key: %s (%s)", async (line) => {
		expect((await failure([bytes(`${line}\n`)])).reason).toBe("duplicate_key");
	});

	test("the same key in different objects, and key-like text inside a string, are not duplicates", async () => {
		const lines = [
			'{"a":{"k":1},"b":{"k":2},"c":[{"k":3},{"k":4}]}',
			'{"text":"\\"a\\":1,\\"a\\":2","a":"{\\"a\\":1}"}',
			'{"a":"a","b":["a","a"]}',
			"[1,2]",
			'"a"',
		];
		const read = await collect([bytes(`${lines.join("\n")}\n`)], {
			max_line_bytes: 128,
			max_response_bytes: 1024,
		});
		expect(read).toEqual(lines.map((line) => JSON.parse(line)));
	});
});
