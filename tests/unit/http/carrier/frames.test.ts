import { describe, expect, test } from "vitest";
import {
	CLOSE,
	closeFrame,
	FrameError,
	FrameReader,
	textFrame,
} from "../../../../src/http/carrier/frames.js";

const MASK = Buffer.from([0x11, 0x22, 0x33, 0x44]);
/** A client's frame, every part adjustable. */
function client(
	payload: Buffer | string,
	o: { b0?: number; masked?: boolean; width?: 0 | 2 | 8; length?: bigint } = {},
): Buffer {
	const body = Buffer.from(payload as string);
	const n = o.length ?? BigInt(body.length);
	const width = o.width ?? (n < 126n ? 0 : n < 65536n ? 2 : 8);
	const head = Buffer.alloc(2 + width);
	head[0] = o.b0 ?? 0x81;
	const m = o.masked === false ? 0 : 0x80;
	head[1] = m | (width === 0 ? Number(n) : width === 2 ? 126 : 127);
	if (width === 2) head.writeUInt16BE(Number(n), 2);
	if (width === 8) head.writeBigUInt64BE(n, 2);
	if (o.masked === false) return Buffer.concat([head, body]);
	const masked = Buffer.from(body.map((b, i) => b ^ (MASK[i & 3] as number)));
	return Buffer.concat([head, MASK, masked]);
}
const codeOf = (run: () => unknown): number => {
	try {
		run();
	} catch (error) {
		if (error instanceof FrameError) return error.code;
		throw error;
	}
	throw new Error("not refused");
};
const refused = (
	bytes: Buffer,
	limits?: ConstructorParameters<typeof FrameReader>[0],
) => codeOf(() => new FrameReader(limits).push(bytes));

describe("reading", () => {
	test("one masked text frame, whole or byte by byte", () => {
		const bytes = client('{"a":"é"}');
		expect(new FrameReader().push(bytes)).toEqual([
			{ kind: "text", text: '{"a":"é"}' },
		]);
		const reader = new FrameReader();
		const got = [...bytes].flatMap((b) => reader.push(Buffer.from([b])));
		expect(got).toEqual([{ kind: "text", text: '{"a":"é"}' }]);
	});
	test("several frames in one chunk, and the 126 and 65,536 lengths", () => {
		const long = "x".repeat(126);
		const longer = "y".repeat(65_536);
		const got = new FrameReader({
			max_message_bytes: 70_000,
			max_fragments: 4,
		}).push(Buffer.concat([client("a"), client(long), client(longer)]));
		expect(got.map((e) => (e.kind === "text" ? e.text.length : 0))).toEqual([
			1, 126, 65_536,
		]);
	});
	test("a message in fragments, with a control frame between them, a character split across two", () => {
		const e = Buffer.from("é");
		const got = new FrameReader().push(
			Buffer.concat([
				client(e.subarray(0, 1), { b0: 0x01 }),
				client("p", { b0: 0x89 }),
				client(e.subarray(1), { b0: 0x80 }),
			]),
		);
		expect(got).toEqual([
			{ kind: "ping", payload: Buffer.from("p") },
			{ kind: "text", text: "é" },
		]);
	});
	test("a close frame, with and without a code; nothing after it is read", () => {
		const code = Buffer.from([0x03, 0xe8]);
		expect(
			new FrameReader().push(
				Buffer.concat([client(code, { b0: 0x88 }), client("late")]),
			),
		).toEqual([{ kind: "close", code: 1000 }]);
		expect(new FrameReader().push(client("", { b0: 0x88 }))).toEqual([
			{ kind: "close", code: null },
		]);
	});
});

describe("refused", () => {
	test("an unmasked frame", () => {
		expect(refused(client("a", { masked: false }))).toBe(CLOSE.protocol);
	});
	test.each([0xc1, 0xa1, 0x91])("a reserved bit (%i)", (b0) => {
		expect(refused(client("a", { b0 }))).toBe(CLOSE.protocol);
	});
	test.each([0x83, 0x87, 0x8b, 0x8f])("an unknown opcode (%i)", (b0) => {
		expect(refused(client("a", { b0 }))).toBe(CLOSE.protocol);
	});
	test("a binary message", () => {
		expect(refused(client("a", { b0: 0x82 }))).toBe(CLOSE.unsupported);
	});
	test("a fragmented or long control frame", () => {
		expect(refused(client("a", { b0: 0x09 }))).toBe(CLOSE.protocol);
		expect(refused(client("a".repeat(126), { b0: 0x89 }))).toBe(CLOSE.protocol);
	});
	test("a continuation of nothing, and a new message inside a message", () => {
		expect(refused(client("a", { b0: 0x80 }))).toBe(CLOSE.protocol);
		expect(
			refused(Buffer.concat([client("a", { b0: 0x01 }), client("b")])),
		).toBe(CLOSE.protocol);
	});
	test("a length not in its shortest form", () => {
		expect(refused(client("a", { width: 2 }))).toBe(CLOSE.protocol);
		expect(refused(client("a", { width: 8 }))).toBe(CLOSE.protocol);
		expect(refused(client("a".repeat(200), { width: 8 }))).toBe(CLOSE.protocol);
	});
	test("an oversized frame, before its payload arrives", () => {
		const limits = { max_message_bytes: 1000, max_fragments: 4 };
		const head = client("", { length: 1001n }).subarray(0, 4);
		expect(refused(head, limits)).toBe(CLOSE.too_big);
		const huge = client("", { length: 1n << 62n, width: 8 }).subarray(0, 10);
		expect(refused(huge, limits)).toBe(CLOSE.too_big);
	});
	test("an oversized message over fragments, and too many fragments", () => {
		const limits = { max_message_bytes: 10, max_fragments: 3 };
		expect(
			refused(
				Buffer.concat([
					client("123456", { b0: 0x01 }),
					client("123456", { b0: 0x80 }),
				]),
				limits,
			),
		).toBe(CLOSE.too_big);
		expect(
			refused(
				Buffer.concat([
					client("", { b0: 0x01 }),
					client("", { b0: 0x00 }),
					client("", { b0: 0x00 }),
				]),
				limits,
			),
		).toBe(CLOSE.policy);
	});
	test("text that is not UTF-8", () => {
		expect(refused(client(Buffer.from([0xff])))).toBe(CLOSE.invalid_data);
		expect(refused(client(Buffer.from([0xed, 0xa0, 0x80])))).toBe(
			CLOSE.invalid_data,
		);
	});
	test("a close frame with one byte, a code no endpoint sends, or a bad reason", () => {
		for (const payload of [
			Buffer.from([3]),
			Buffer.from([0x03, 0xed]),
			Buffer.from([0x03, 0xee]),
			Buffer.from([0x03, 0xe7]),
		])
			expect(refused(client(payload, { b0: 0x88 }))).toBe(CLOSE.protocol);
		expect(refused(client(Buffer.from([0x03, 0xe8, 0xff]), { b0: 0x88 }))).toBe(
			CLOSE.invalid_data,
		);
	});
	test("after a refusal the reader reads nothing more", () => {
		const reader = new FrameReader();
		expect(() => reader.push(client("a", { masked: false }))).toThrow();
		expect(reader.push(client("b"))).toEqual([]);
	});
});

describe("writing", () => {
	test("a server's frames are whole and unmasked, in the shortest length form", () => {
		expect(textFrame("hi")).toEqual(Buffer.from([0x81, 2, 0x68, 0x69]));
		expect(textFrame("x".repeat(126)).subarray(0, 4)).toEqual(
			Buffer.from([0x81, 126, 0, 126]),
		);
		expect(textFrame("x".repeat(65_536)).subarray(0, 2)).toEqual(
			Buffer.from([0x81, 127]),
		);
		expect(closeFrame(1008)).toEqual(Buffer.from([0x88, 2, 0x03, 0xf0]));
	});
});
