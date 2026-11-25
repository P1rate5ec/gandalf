/**
 * The server side of WebSocket framing (RFC 6455 section 5), text messages only. Node has a
 * client and no server, and no package is added for one: this file is the whole reader and
 * writer of frames, strict and bounded. Anything the RFC forbids of a client ends the
 * connection with the RFC's close code; nothing is repaired.
 */

export interface FrameLimits {
	/** One frame's payload, and one message over all its fragments. */
	readonly max_message_bytes: number;
	readonly max_fragments: number;
}

export const DEFAULT_FRAME_LIMITS: FrameLimits = {
	max_message_bytes: 64 * 1024,
	max_fragments: 64,
};

export const CLOSE = {
	normal: 1000,
	going_away: 1001,
	protocol: 1002,
	unsupported: 1003,
	invalid_data: 1007,
	policy: 1008,
	too_big: 1009,
	internal: 1011,
} as const;

/** A client that broke the protocol; `code` is what the close frame says. */
export class FrameError extends Error {
	constructor(readonly code: number) {
		super(`websocket protocol error ${code}`);
		this.name = "FrameError";
	}
}

export type FrameEvent =
	| { readonly kind: "text"; readonly text: string }
	| { readonly kind: "ping"; readonly payload: Buffer }
	| { readonly kind: "pong" }
	| { readonly kind: "close"; readonly code: number | null };

const OP = { continuation: 0, text: 1, binary: 2, close: 8, ping: 9, pong: 10 };
const MAX_CONTROL_BYTES = 125;

/** Close codes an endpoint may send (RFC 6455 section 7.4). */
const validCloseCode = (code: number): boolean =>
	(code >= 1000 &&
		code <= 1014 &&
		code !== 1004 &&
		code !== 1005 &&
		code !== 1006) ||
	(code >= 3000 && code <= 4999);

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
function textOf(bytes: Buffer): string {
	try {
		return utf8.decode(bytes);
	} catch {
		throw new FrameError(CLOSE.invalid_data);
	}
}

interface Header {
	readonly fin: boolean;
	readonly opcode: number;
	readonly length: number;
	readonly header_bytes: number;
}

export class FrameReader {
	private pending: Buffer[] = [];
	private pendingBytes = 0;
	private fragments: Buffer[] | undefined;
	private fragmentBytes = 0;
	private closed = false;

	constructor(private readonly limits: FrameLimits = DEFAULT_FRAME_LIMITS) {}

	/** The events these bytes complete. Throws FrameError; the reader is then finished. */
	push(chunk: Buffer): FrameEvent[] {
		const events: FrameEvent[] = [];
		if (this.closed) return events;
		this.pending.push(chunk);
		this.pendingBytes += chunk.length;
		try {
			for (;;) {
				const event = this.next();
				if (event === undefined) return events;
				if (event !== "none") events.push(event);
				// Nothing after a close frame is read.
				if (event !== "none" && event.kind === "close") {
					this.closed = true;
					this.pending = [];
					return events;
				}
			}
		} catch (error) {
			this.closed = true;
			this.pending = [];
			this.fragments = undefined;
			throw error;
		}
	}

	/** The first `count` bytes held, joined, without taking them. */
	private peek(count: number): Buffer {
		const first = this.pending[0];
		if (first !== undefined && first.length >= count)
			return first.subarray(0, count);
		const whole = Buffer.concat(this.pending);
		this.pending = [whole];
		return whole.subarray(0, count);
	}

	private take(count: number): void {
		const whole =
			this.pending.length === 1
				? (this.pending[0] as Buffer)
				: Buffer.concat(this.pending);
		this.pending = whole.length === count ? [] : [whole.subarray(count)];
		this.pendingBytes -= count;
	}

	/** The header, checked before any payload is waited for. */
	private header(): Header | undefined {
		if (this.pendingBytes < 2) return undefined;
		const start = this.peek(2);
		const b0 = start[0] as number;
		const b1 = start[1] as number;
		const fin = (b0 & 0x80) !== 0;
		const opcode = b0 & 0x0f;
		// No extension is ever negotiated, so every reserved bit must be clear.
		if ((b0 & 0x70) !== 0) throw new FrameError(CLOSE.protocol);
		// A client must mask every frame.
		if ((b1 & 0x80) === 0) throw new FrameError(CLOSE.protocol);
		const short = b1 & 0x7f;
		const control = opcode >= 8;
		if (control && (!fin || short > MAX_CONTROL_BYTES))
			throw new FrameError(CLOSE.protocol);
		if (opcode === OP.binary) throw new FrameError(CLOSE.unsupported);
		if (
			opcode !== OP.continuation &&
			opcode !== OP.text &&
			opcode !== OP.close &&
			opcode !== OP.ping &&
			opcode !== OP.pong
		)
			throw new FrameError(CLOSE.protocol);
		if (opcode === OP.text && this.fragments !== undefined)
			throw new FrameError(CLOSE.protocol);
		if (opcode === OP.continuation && this.fragments === undefined)
			throw new FrameError(CLOSE.protocol);
		const extended = short === 126 ? 2 : short === 127 ? 8 : 0;
		if (this.pendingBytes < 2 + extended) return undefined;
		const head = this.peek(2 + extended);
		let length = short;
		if (extended === 2) {
			length = head.readUInt16BE(2);
			if (length < 126) throw new FrameError(CLOSE.protocol);
		} else if (extended === 8) {
			const wide = head.readBigUInt64BE(2);
			if (wide < 65_536n) throw new FrameError(CLOSE.protocol);
			if (wide > BigInt(this.limits.max_message_bytes))
				throw new FrameError(CLOSE.too_big);
			length = Number(wide);
		}
		if (!control && this.fragmentBytes + length > this.limits.max_message_bytes)
			throw new FrameError(CLOSE.too_big);
		return { fin, opcode, length, header_bytes: 2 + extended + 4 };
	}

	private next(): FrameEvent | "none" | undefined {
		const header = this.header();
		if (header === undefined) return undefined;
		const total = header.header_bytes + header.length;
		if (this.pendingBytes < total) return undefined;
		const frame = this.peek(total);
		const mask = frame.subarray(header.header_bytes - 4, header.header_bytes);
		const payload = Buffer.from(frame.subarray(header.header_bytes));
		for (let i = 0; i < payload.length; i++)
			payload[i] = (payload[i] as number) ^ (mask[i & 3] as number);
		this.take(total);
		switch (header.opcode) {
			case OP.ping:
				return { kind: "ping", payload };
			case OP.pong:
				return { kind: "pong" };
			case OP.close:
				return { kind: "close", code: closeCode(payload) };
			default:
				return this.data(header.fin, payload);
		}
	}

	private data(fin: boolean, payload: Buffer): FrameEvent | "none" {
		const parts = this.fragments ?? [];
		parts.push(payload);
		this.fragmentBytes += payload.length;
		if (!fin) {
			if (parts.length >= this.limits.max_fragments)
				throw new FrameError(CLOSE.policy);
			this.fragments = parts;
			return "none";
		}
		this.fragments = undefined;
		this.fragmentBytes = 0;
		return { kind: "text", text: textOf(Buffer.concat(parts)) };
	}
}

function closeCode(payload: Buffer): number | null {
	if (payload.length === 0) return null;
	if (payload.length === 1) throw new FrameError(CLOSE.protocol);
	const code = payload.readUInt16BE(0);
	if (!validCloseCode(code)) throw new FrameError(CLOSE.protocol);
	textOf(payload.subarray(2));
	return code;
}

function frame(opcode: number, payload: Buffer): Buffer {
	const length = payload.length;
	const extended = length < 126 ? 0 : length < 65_536 ? 2 : 8;
	const head = Buffer.alloc(2 + extended);
	head[0] = 0x80 | opcode;
	head[1] = extended === 0 ? length : extended === 2 ? 126 : 127;
	if (extended === 2) head.writeUInt16BE(length, 2);
	if (extended === 8) head.writeBigUInt64BE(BigInt(length), 2);
	return Buffer.concat([head, payload]);
}

/** A server's frames are never masked and never fragmented. */
export const textFrame = (text: string): Buffer =>
	frame(OP.text, Buffer.from(text, "utf8"));
export const pingFrame = (): Buffer => frame(OP.ping, Buffer.alloc(0));
export const pongFrame = (payload: Buffer): Buffer => frame(OP.pong, payload);
export function closeFrame(code: number): Buffer {
	const payload = Buffer.alloc(2);
	payload.writeUInt16BE(code, 0);
	return frame(OP.close, payload);
}
