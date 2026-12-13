import { randomBytes } from "node:crypto";
import { FakeBusinessProfile } from "../../../src/adapters/google_business/fake.js";
import { FakeCalendar } from "../../../src/adapters/google_calendar/fake.js";
import { FakeGmail } from "../../../src/adapters/google_gmail/fake.js";
import { FakeOAuthProvider } from "../../../src/adapters/oauth/fake.js";
import { makePkce, makeState } from "../../../src/adapters/oauth/pkce.js";
import type {
	Loopback,
	LoopbackOptions,
	OAuthClient,
} from "../../../src/adapters/oauth/port.js";
import { MemoryGrantVault } from "../../../src/adapters/oauth/vault_file.js";
import { FakeQuickBooks } from "../../../src/adapters/quickbooks/fake.js";
import type { ConnectionName } from "../../../src/domain/connections/index.js";
import {
	type ConnectOutcome,
	connect,
} from "../../../src/services/connections/connect.js";
import type { ConnectionsKit } from "../../../src/services/connections/kit.js";
import type { ServiceDeps } from "../../../src/services/deps.js";

export const random = (n: number) => new Uint8Array(randomBytes(n));

/** Made-up client ids for the fakes; never a real client. */
export const GOOGLE_CLIENT: OAuthClient = {
	client_id: "test-client.apps.example.test",
	client_secret: null,
};
export const INTUIT_CLIENT: OAuthClient = {
	client_id: "test-intuit-client",
	client_secret: "made-up-not-secret",
};

export interface FakeWorld {
	readonly kit: ConnectionsKit;
	readonly vault: MemoryGrantVault;
	readonly google: FakeOAuthProvider;
	readonly intuit: FakeOAuthProvider;
	readonly gmail: FakeGmail;
	readonly calendar: FakeCalendar;
	readonly quickbooks: FakeQuickBooks;
	readonly business: FakeBusinessProfile;
	/** The access tokens each API was called with, in order. */
	readonly tokensSeen: string[];
	/** QuickBooks companies asked for. */
	readonly realms: string[];
	clients: { google: OAuthClient | undefined; intuit: OAuthClient | undefined };
}

export function fakeWorld(): FakeWorld {
	const vault = new MemoryGrantVault();
	const google = new FakeOAuthProvider("google");
	const intuit = new FakeOAuthProvider("intuit");
	intuit.rotate = true;
	const gmail = new FakeGmail();
	const calendar = new FakeCalendar();
	const quickbooks = new FakeQuickBooks();
	const business = new FakeBusinessProfile();
	const tokensSeen: string[] = [];
	const realms: string[] = [];
	const world: FakeWorld = {
		vault,
		google,
		intuit,
		gmail,
		calendar,
		quickbooks,
		business,
		tokensSeen,
		realms,
		clients: { google: GOOGLE_CLIENT, intuit: INTUIT_CLIENT },
		kit: undefined as unknown as ConnectionsKit,
	};
	const spy = <T extends object>(target: T, token: () => Promise<string>): T =>
		new Proxy(target, {
			get(obj, prop, receiver) {
				const value = Reflect.get(obj, prop, receiver);
				if (typeof value !== "function") return value;
				return async (...args: unknown[]) => {
					tokensSeen.push(await token());
					return value.apply(obj, args);
				};
			},
		});
	(world as { kit: ConnectionsKit }).kit = {
		vault,
		google: { provider: google, client: () => world.clients.google },
		intuit: { provider: intuit, client: () => world.clients.intuit },
		gmail: (token) => spy(gmail, token),
		calendar: (token) => spy(calendar, token),
		quickbooks: (token, where) => {
			realms.push(`${where.environment}:${where.realm_id}`);
			return spy(quickbooks, token);
		},
		business_profile: (token) => spy(business, token),
	};
	return world;
}

/** A loopback that, once the address is shown, plays the owner's browser saying yes (or not). */
export function browser(
	world: FakeWorld,
	vendor: "google" | "intuit",
	behaviour: {
		answer?: "yes" | "no" | "wrong_state" | "none";
		realm?: string | null;
	} = {},
) {
	const seen: LoopbackOptions[] = [];
	let settle: (value: Awaited<ReturnType<Loopback["wait"]>>) => void = () => {};
	const start = async (options: LoopbackOptions): Promise<Loopback> => {
		seen.push(options);
		const done = new Promise<Awaited<ReturnType<Loopback["wait"]>>>(
			(resolve) => {
				settle = resolve;
			},
		);
		return {
			redirect_uri: `http://${options.redirect_host ?? "127.0.0.1"}:${options.port ?? 49152}/callback`,
			wait: () => done,
			close: async () => {},
		};
	};
	const show = (_url: string) => {
		const provider = vendor === "google" ? world.google : world.intuit;
		const client =
			vendor === "google" ? world.clients.google : world.clients.intuit;
		const answer = behaviour.answer ?? "yes";
		if (answer === "no") return settle({ ok: false, reason: "denied" });
		if (answer === "none") return settle({ ok: false, reason: "timeout" });
		if (client === undefined) throw new Error("no client");
		const given = provider.consent(client);
		// A wrong state never reaches the flow: the real listener answers it 400 and keeps waiting.
		if (answer === "wrong_state")
			return settle({ ok: false, reason: "timeout" });
		settle({
			ok: true,
			code: given.code,
			realm_id:
				behaviour.realm === undefined
					? vendor === "intuit"
						? "9130"
						: null
					: behaviour.realm,
		});
	};
	return { start, show, seen };
}

export async function connectNow(
	deps: ServiceDeps,
	world: FakeWorld,
	name: ConnectionName,
	uses: readonly string[],
	behaviour: Parameters<typeof browser>[2] = {},
): Promise<ConnectOutcome> {
	const b = browser(
		world,
		name === "quickbooks" ? "intuit" : "google",
		behaviour,
	);
	return connect(deps, world.kit, {
		name,
		uses,
		pkce: makePkce(random),
		state: makeState(random),
		start_loopback: b.start,
		show: b.show,
		...(name === "quickbooks"
			? { environment: "sandbox" as const, redirect_port: 8765 }
			: {}),
	});
}
