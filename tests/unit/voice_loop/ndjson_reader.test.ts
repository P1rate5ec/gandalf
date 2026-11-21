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
});
