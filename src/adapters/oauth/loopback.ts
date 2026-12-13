import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { sameState } from "./pkce.js";
import type { CallbackResult, Loopback, LoopbackOptions } from "./port.js";

export type { CallbackResult, Loopback, LoopbackOptions } from "./port.js";

/*
 * The loopback redirect of an installed app (RFC 8252 section 7.3; Google "OAuth 2.0 for iOS &
 * Desktop Apps", loopback IP address): one listener on 127.0.0.1 only, on a random port unless the
 * provider needs a registered one (Intuit), for one sign-in. Only GET /callback with the state this
 * sign-in made ends it; a wrong state is answered 400 and the wait goes on (a page elsewhere cannot
 * end or steer it). The answer page echoes nothing it was sent.
 */

const PAGE = (title: string, text: string) =>
	`<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font-family:system-ui;margin:3em"><h1>${title}</h1><p>${text}</p></body>`;

const CODE = /^[\x21-\x7e]{1,2048}$/;
const REALM = /^[0-9]{1,30}$/;

export async function startLoopback(
	options: LoopbackOptions,
): Promise<Loopback> {
	let settle: (result: CallbackResult) => void = () => {};
	const done = new Promise<CallbackResult>((resolve) => {
		settle = resolve;
	});
	let finished = false;
	const finish = (result: CallbackResult) => {
		if (finished) return;
		finished = true;
		settle(result);
	};
	const answer = (
		res: ServerResponse,
		status: number,
		title: string,
		text: string,
	) => {
		res.writeHead(status, {
			"content-type": "text/html; charset=utf-8",
			"cache-control": "no-store",
			"content-security-policy":
				"default-src 'none'; style-src 'unsafe-inline'",
			"referrer-policy": "no-referrer",
			"x-content-type-options": "nosniff",
		});
		res.end(PAGE(title, text));
	};
	const server = createServer((req: IncomingMessage, res: ServerResponse) => {
		const url = new URL(req.url ?? "/", "http://127.0.0.1");
		if (req.method !== "GET" || url.pathname !== "/callback" || finished)
			return answer(res, 404, "Not here", "There is nothing at this address.");
		if (!sameState(options.state, url.searchParams.get("state")))
			return answer(
				res,
				400,
				"Not this sign-in",
				"This answer does not belong to the sign-in started on this computer. Nothing was changed.",
			);
		if (url.searchParams.get("error") !== null) {
			answer(
				res,
				200,
				"Not connected",
				"You said no, or the sign-in stopped. Nothing was connected. You can close this tab.",
			);
			return finish({ ok: false, reason: "denied" });
		}
		const code = url.searchParams.get("code") ?? "";
		const realm = url.searchParams.get("realmId");
		if (!CODE.test(code) || (realm !== null && !REALM.test(realm)))
			return answer(
				res,
				400,
				"Not understood",
				"The answer could not be read. Nothing was changed.",
			);
		answer(
			res,
			200,
			"Almost done",
			"Go back to the computer's terminal to finish. You can close this tab.",
		);
		finish({ ok: true, code, realm_id: realm });
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(options.port ?? 0, "127.0.0.1", () => resolve());
	});
	const port = (server.address() as AddressInfo).port;
	const timer = setTimeout(
		() => finish({ ok: false, reason: "timeout" }),
		options.timeout_ms ?? 5 * 60_000,
	);
	timer.unref();
	const close = async () => {
		clearTimeout(timer);
		finish({ ok: false, reason: "closed" });
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	};
	return {
		redirect_uri: `http://${options.redirect_host ?? "127.0.0.1"}:${port}/callback`,
		wait: () => done,
		close,
	};
}
