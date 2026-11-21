// Helpers for the voice harness tests: a REAL brain app (buildBrainApp, scripted model, embedded
// database, from ../http/brain_support.ts) listening on 127.0.0.1 at a port the system picks,
// and the transport client pointed at it. The server is closed by the fixture's close().
import type { AddressInfo } from "node:net";
import type { LlmEvent } from "../../../src/adapters/llm/port.js";
import type { BrainApp } from "../../../src/http/brain/app.js";
import type { TurnStream } from "../../../src/voice_loop/brain_client.js";
import {
	BrainClient,
	type BrainClientOptions,
} from "../../../src/voice_loop/brain_client.js";
import type { WireEvent } from "../../../src/voice_loop/wire.js";
import { BRAIN_TOKEN } from "../http/brain_support.js";

export const CA = { locale: { default_country: "CA" } };

/** Starts the app on loopback, port 0, and returns its origin. */
export async function listenOn(app: BrainApp): Promise<string> {
	await app.listen({ host: "127.0.0.1", port: 0 });
	const { port } = app.server.address() as AddressInfo;
	return `http://127.0.0.1:${port}`;
}

export function clientAt(
	base_url: string,
	extra: Partial<BrainClientOptions> = {},
): BrainClient {
	return new BrainClient({ base_url, token: BRAIN_TOKEN, ...extra });
}

export async function drain(events: TurnStream): Promise<WireEvent[]> {
	const out: WireEvent[] = [];
	for await (const event of events) out.push(event);
	return out;
}

/** The turn id and emitted text (say lines joined by one space) of a streamed turn. */
export function turnOf(events: readonly WireEvent[]): {
	id: string;
	text: string;
} {
	const says = events.flatMap((e) => (e.type === "say" ? [e] : []));
	const end = events.find((e) => e.type === "turn_end");
	return {
		id: end?.type === "turn_end" ? end.turn_id : (says[0]?.turn_id ?? ""),
		text: says.map((s) => s.text).join(" "),
	};
}

let toolCalls = 0;
/** One scripted tool call. Each gets its own id, as a real model's do (the brain keys proposals on it). */
export const toolCall = (
	name: string,
	args: Record<string, unknown>,
): { events: LlmEvent[] } => ({
	events: [
		{
			type: "tool_call",
			id: `call-${name}-${++toolCalls}`,
			name,
			arguments: args,
		},
	],
});

/** The caught rejection of a promise, or a failure when it resolved. */
export async function rejection(promise: Promise<unknown>): Promise<unknown> {
	try {
		await promise;
	} catch (error) {
		return error;
	}
	throw new Error("the promise resolved; a rejection was expected");
}
