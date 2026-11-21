// A small HTTP server on 127.0.0.1 at a port the system picks, which answers the brain's routes
// the way a broken brain, a proxy or a wrong server might. For the cases the real brain app
// never produces: a stream cut before turn_end, a body that echoes the bearer token.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export const CALL_ID = "00000000-0000-4000-8000-0000000000aa";
const METRICS = {
	llm_ttft_ms: 1,
	first_sentence_ms: 2,
	tool_ms: 0,
	llm_calls: 1,
	total_ms: 3,
};
export const sayLine = (turn: number, text: string) => ({
	type: "say",
	turn_id: `turn-${turn}`,
	text,
});
export const endLine = (turn: number) => ({
	type: "turn_end",
	turn_id: `turn-${turn}`,
	metrics: METRICS,
});

export interface Answer {
	status?: number;
	/** NDJSON lines (a stream) or one JSON body. */
	lines?: readonly unknown[];
	json?: unknown;
}

export interface Hostile {
	base: string;
	/** Every request seen, as "METHOD path". */
	seen: string[];
	close(): Promise<void>;
}

/**
 * Health and readiness answer as a ready brain does; a started call greets and ends its turn;
 * `/spoken` is 204 and `/end` a summary. `override` replaces the answer of any route (by its
 * last path segment: "calls", "input", "spoken", "end"); it is given the request's body too.
 */
export async function hostile(
	override: (route: string, turn: number, body: string) => Answer | undefined,
): Promise<Hostile> {
	const seen: string[] = [];
	let turn = 1;
	const defaults = (route: string): Answer => {
		if (route === "healthz") return { json: { status: "ok" } };
		if (route === "readyz")
			return {
				json: { status: "ready", database: "ok", llm_configured: true },
			};
		if (route === "calls")
			return {
				lines: [
					{ type: "call", call_id: CALL_ID },
					sayLine(turn, "Hello."),
					endLine(turn),
				],
			};
		if (route === "spoken") return { status: 204 };
		if (route === "end")
			return {
				json: {
					call_id: CALL_ID,
					end_reason: "provider_failure",
					contact_id: null,
					lead_ids: [],
					appointment_ids: [],
					task_ids: [],
					product_request_ids: [],
					is_urgent: false,
					turn_count: 0,
					metrics: [],
				},
			};
		return { lines: [sayLine(turn, "Yes."), endLine(turn)] };
	};
	const server: Server = createServer((request, response) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk: Buffer) => chunks.push(chunk));
		request.on("end", () => {
			const body = Buffer.concat(chunks).toString("utf8");
			const route = (request.url ?? "").split("/").at(-1) ?? "";
			seen.push(`${request.method} ${request.url}`);
			if (route === "input") turn += 1;
			const answer = override(route, turn, body) ?? defaults(route);
			if (answer.lines !== undefined) {
				response.writeHead(answer.status ?? 200, {
					"content-type": "application/x-ndjson; charset=utf-8",
				});
				response.end(
					answer.lines.map((line) => `${JSON.stringify(line)}\n`).join(""),
				);
			} else if (answer.json !== undefined) {
				response.writeHead(answer.status ?? 200, {
					"content-type": "application/json; charset=utf-8",
				});
				response.end(JSON.stringify(answer.json));
			} else {
				response.writeHead(answer.status ?? 204);
				response.end();
			}
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	return {
		base: `http://127.0.0.1:${port}`,
		seen,
		close: () =>
			new Promise<void>((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}
