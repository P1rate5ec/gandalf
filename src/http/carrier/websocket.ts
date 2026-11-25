import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import {
	CLOSE,
	closeFrame,
	DEFAULT_FRAME_LIMITS,
	FrameError,
	type FrameLimits,
	FrameReader,
	pingFrame,
	pongFrame,
	textFrame,
} from "./frames.js";

/**
 * The handshake (RFC 6455 section 4.2) over node:http's `upgrade` event, and one open socket. No
 * extension and no subprotocol is ever agreed to.
 */

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const KEY = /^[A-Za-z0-9+/]{22}==$/;

const tokens = (header: string | undefined): string[] =>
	(header ?? "").split(",").map((part) => part.trim().toLowerCase());

/** The accept value, or undefined when the request is not a WebSocket handshake. */
export function handshakeAccept(
	request: Pick<IncomingMessage, "method" | "headers" | "httpVersion">,
): string | undefined {
	const { headers } = request;
	const key = headers["sec-websocket-key"];
	if (
		request.method !== "GET" ||
		request.httpVersion !== "1.1" ||
		!tokens(headers.upgrade).includes("websocket") ||
		!tokens(headers.connection).includes("upgrade") ||
		headers["sec-websocket-version"] !== "13" ||
		typeof key !== "string" ||
		!KEY.test(key)
	)
		return undefined;
	return createHash("sha1").update(`${key}${GUID}`).digest("base64");
}

const REASONS: Readonly<Record<number, string>> = {
	400: "Bad Request",
	403: "Forbidden",
	404: "Not Found",
	503: "Service Unavailable",
};

/** Answers an upgrade that is not taken, and ends the connection. */
export function refuseUpgrade(socket: Duplex, status: number): void {
	socket.on("error", () => undefined);
	socket.end(
		`HTTP/1.1 ${status} ${REASONS[status] ?? "Error"}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`,
	);
	// A client that never closes its side does not hold the connection.
	socket.once("finish", () => socket.destroy());
}

export interface SocketTimer {
	set(ms: number, run: () => void): unknown;
	clear(handle: unknown): void;
}

export interface SocketOptions {
	readonly limits?: FrameLimits;
	/** Bytes waiting to be sent past which a client that does not read is dropped. */
	readonly max_unsent_bytes?: number;
	/** A ping this often; with no frame at all in two of them, the client is gone. */
	readonly ping_ms?: number;
	/** How long a close waits for the client's own close frame. */
	readonly close_wait_ms?: number;
	readonly timer: SocketTimer;
}

export interface SocketHandlers {
	message(text: string): void;
	/** Exactly once, however the connection ended. */
	closed(how: { readonly code: number | null }): void;
}

const DEFAULTS = {
	max_unsent_bytes: 1024 * 1024,
	ping_ms: 20_000,
	close_wait_ms: 2_000,
};

export class ServerSocket {
	private readonly reader: FrameReader;
	private readonly maxUnsent: number;
	private readonly pingMs: number;
	private readonly closeWaitMs: number;
	private handlers: SocketHandlers | undefined;
	private silent = 0;
	private pinger: unknown;
	private closing = false;
	private done = false;
	private closeCode: number | null = null;

	constructor(
		private readonly stream: Duplex,
		private readonly options: SocketOptions,
	) {
		this.reader = new FrameReader(options.limits ?? DEFAULT_FRAME_LIMITS);
		this.maxUnsent = options.max_unsent_bytes ?? DEFAULTS.max_unsent_bytes;
		this.pingMs = options.ping_ms ?? DEFAULTS.ping_ms;
		this.closeWaitMs = options.close_wait_ms ?? DEFAULTS.close_wait_ms;
	}

	/** Writes the 101 answer and starts reading; `head` is what came with the request. */
	open(accept: string, head: Buffer, handlers: SocketHandlers): void {
		this.handlers = handlers;
		this.stream.on("error", () => this.finish());
		this.stream.on("close", () => this.finish());
		this.stream.on("end", () => this.finish());
		this.stream.write(
			`HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: ${accept}\r\n\r\n`,
		);
		this.stream.on("data", (chunk: Buffer) => this.read(chunk));
		if (head.length > 0) this.read(head);
		this.schedulePing();
	}

	get isOpen(): boolean {
		return !this.closing && !this.done;
	}

	send(text: string): void {
		if (!this.isOpen) return;
		this.write(textFrame(text));
		if (this.stream.writableLength > this.maxUnsent) this.drop(CLOSE.policy);
	}

	/** Says why, waits a moment for the client's answer, then ends the connection. */
	close(code: number): void {
		if (!this.isOpen) return;
		this.closing = true;
		this.closeCode = code;
		this.write(closeFrame(code));
		this.options.timer.set(this.closeWaitMs, () => this.finish());
	}

	private drop(code: number): void {
		this.closeCode = code;
		this.finish();
	}

	private write(bytes: Buffer): void {
		if (this.done || this.stream.destroyed) return;
		this.stream.write(bytes);
	}

	private read(chunk: Buffer): void {
		if (this.done) return;
		this.silent = 0;
		let events: ReturnType<FrameReader["push"]>;
		try {
			events = this.reader.push(chunk);
		} catch (error) {
			this.close(error instanceof FrameError ? error.code : CLOSE.internal);
			return;
		}
		for (const event of events) {
			if (this.done) return;
			switch (event.kind) {
				case "ping":
					if (this.isOpen) this.write(pongFrame(event.payload));
					break;
				case "pong":
					break;
				case "close":
					if (this.isOpen) {
						this.closeCode = event.code;
						this.write(closeFrame(event.code ?? CLOSE.normal));
					}
					this.finish();
					return;
				case "text":
					// After our own close frame nothing the client says is acted on.
					if (this.isOpen) this.handlers?.message(event.text);
			}
		}
	}

	private schedulePing(): void {
		this.pinger = this.options.timer.set(this.pingMs, () => {
			if (this.done) return;
			if (this.silent >= 2) {
				this.drop(CLOSE.going_away);
				return;
			}
			this.silent++;
			if (this.isOpen) this.write(pingFrame());
			this.schedulePing();
		});
	}

	private finish(): void {
		if (this.done) return;
		this.done = true;
		this.options.timer.clear(this.pinger);
		this.stream.end();
		this.stream.once("finish", () => this.stream.destroy());
		this.handlers?.closed({ code: this.closeCode });
	}
}
