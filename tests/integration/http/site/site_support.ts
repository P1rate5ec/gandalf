import { afterEach } from "vitest";
import {
	buildSiteApp,
	type SiteAppDeps,
} from "../../../../src/http/site/app.js";
import { createTestDeps, SCHEDULING_CONFIG } from "../../services/support.js";

export const HOST = "127.0.0.1:4330";
export const ORIGIN = `http://${HOST}`;
export const GET = { host: HOST };
export const FORM = {
	host: HOST,
	origin: ORIGIN,
	"content-type": "application/x-www-form-urlencoded",
};

export const SITE_CONFIG = {
	...SCHEDULING_CONFIG,
	business: { name: "Northline Carpentry Inc.", spoken_name: "Northline" },
	website: {
		address: ORIGIN,
		tagline: "Good stairs, well made.",
		services: [
			{ name: "Stairs", summary: "Oak and ash." },
			{ name: "Railings" },
		],
		areas: ["Guelph", "Fergus"],
		contact: { phone_e164: "+15195550110", email: "hi@northline.example" },
	},
};

const open: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
	for (const o of open.splice(0).reverse()) await o.close();
});
export const closeLater = (o: { close(): Promise<unknown> }): void =>
	void open.push(o);

export async function site(
	config: unknown = SITE_CONFIG,
	overrides: Partial<SiteAppDeps> = {},
) {
	const services = await createTestDeps(config);
	open.push(services);
	const app = buildSiteApp({ services, host: HOST, ...overrides });
	open.push(app);
	return { app, services };
}
export type Site = Awaited<ReturnType<typeof site>>;

/** A visitor's browser: keeps the cookie and the hidden fields of the last page. */
export class Visitor {
	cookie = "";
	body = "";
	status = 0;
	headers: Record<string, unknown> = {};
	constructor(
		readonly app: Site["app"],
		readonly ip = "203.0.113.7",
	) {}
	private take(res: {
		body: string;
		statusCode: number;
		headers: Record<string, unknown>;
	}) {
		const set = res.headers["set-cookie"];
		if (typeof set === "string") this.cookie = set.split(";")[0] ?? "";
		this.body = res.body;
		this.status = res.statusCode;
		this.headers = res.headers;
		return this;
	}
	async get(url: string) {
		return this.take(
			await this.app.inject({
				url,
				remoteAddress: this.ip,
				headers: { ...GET, ...(this.cookie ? { cookie: this.cookie } : {}) },
			}),
		);
	}
	/** Every hidden field of the last page, plus what is given. */
	fields(given: Record<string, string> = {}): Record<string, string> {
		const out: Record<string, string> = {};
		for (const m of this.body.matchAll(
			/<input type="hidden" name="([^"]+)" value="([^"]*)">/g,
		))
			out[m[1] as string] = (m[2] as string).replaceAll("&amp;", "&");
		return { ...out, ...given };
	}
	async post(url: string, fields: Record<string, string>, headers = {}) {
		return this.take(
			await this.app.inject({
				method: "POST",
				url,
				remoteAddress: this.ip,
				headers: {
					...FORM,
					...(this.cookie ? { cookie: this.cookie } : {}),
					...headers,
				},
				payload: new URLSearchParams(fields).toString(),
			}),
		);
	}
	async postRaw(url: string, payload: Buffer, type: string) {
		return this.take(
			await this.app.inject({
				method: "POST",
				url,
				remoteAddress: this.ip,
				headers: {
					...FORM,
					"content-type": type,
					...(this.cookie ? { cookie: this.cookie } : {}),
				},
				payload,
			}),
		);
	}
}
