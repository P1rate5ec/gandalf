import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import {
	CATALOG,
	type ConnectionName,
	isConnectionName,
} from "../../domain/connections/index.js";
import { disconnectConnection } from "../../services/connections/disconnect.js";
import {
	setUses,
	switchConnection,
} from "../../services/connections/records.js";
import { syncConnection } from "../../services/connections/sync.js";
import {
	type ConnectionView,
	connectionViews,
	quickBooksInvoices,
} from "../../services/connections/views.js";
import { type PhoneContext, send } from "./app.js";
import { clean, cleanOrNull, isoOrNull, money } from "./shapes.js";

/*
 * Connections (docs/mobile/api-contract.md, section "connections"; D-157): Gmail, Google Calendar
 * and QuickBooks Online, each listed with its state, account, uses, scopes and last read; switched
 * on or off; narrowed to fewer uses; read now; disconnected (revoked at the provider, deleted here).
 * Connecting itself is done on the computer (`pnpm connect ...`), never from the phone: the phone
 * shows the command. No token, secret or client id ever crosses this API.
 */

const HOW =
	"Connecting happens on the computer, where you sign in to Google or QuickBooks in your own browser: run the command shown for each connection. Everything starts off.";

const switchBody = z.strictObject({ on: z.boolean() });
const usesBody = z.strictObject({
	uses: z.array(z.string().min(1).max(40)).max(10),
});

function shape(v: ConnectionView) {
	return {
		name: v.name,
		title: v.title,
		about: v.about,
		state: v.state,
		account: cleanOrNull(v.account),
		uses: v.uses.map((u) => ({
			key: u.key,
			title: u.title,
			plain: u.plain,
			on: u.on,
			granted: u.granted,
		})),
		scopes: [...v.scopes],
		settings: {
			gmail_label: cleanOrNull(v.settings.gmail_label),
			calendars: v.settings.calendars.length,
			write_calendar: cleanOrNull(v.settings.write_calendar),
			environment: v.settings.environment,
			business: cleanOrNull(v.settings.business),
		},
		connected_at: isoOrNull(v.connected_at),
		last_sync_at: isoOrNull(v.last_sync_at),
		last_sync: v.last_sync,
		last_sync_note: cleanOrNull(v.last_sync_note),
		connect_command: v.connect_command,
		waiting: v.waiting,
	};
}

export function registerConnections(
	app: FastifyInstance,
	ctx: PhoneContext,
): void {
	const { services } = ctx;
	const one = async (name: ConnectionName) => {
		const found = (await connectionViews(services)).find(
			(v) => v.name === name,
		);
		if (found === undefined) throw new Error("connection view missing");
		return shape(found);
	};
	const named = (reply: FastifyReply, raw: string) => {
		if (isConnectionName(raw)) return raw;
		send(reply, 404, "not_found", "There is no such connection.");
		return undefined;
	};

	app.get("/connections", async () => ({
		connections: (await connectionViews(services)).map(shape),
		how_to_connect: HOW,
		// False: this computer's phone server cannot read, revoke or draft (no vault set up for it).
		can_reach_providers: ctx.connections !== undefined,
	}));

	app.get("/connections/quickbooks/invoices", async () => {
		const read = await quickBooksInvoices(services);
		return {
			invoices: read.invoices.map((i) => ({
				id: i.id,
				number: cleanOrNull(i.number),
				customer: cleanOrNull(i.customer),
				balance: money(i.balance_minor, i.currency),
				total: money(i.total_minor, i.currency),
				due_on: i.due_on,
				overdue: i.overdue,
			})),
			as_of: isoOrNull(read.as_of),
		};
	});

	app.post<{ Params: { name: string } }>(
		"/connections/:name/switch",
		async (req, reply) => {
			const name = named(reply, req.params.name);
			if (name === undefined) return reply;
			const body = switchBody.safeParse(req.body);
			if (!body.success)
				return send(reply, 400, "bad_request", "Say on or off.");
			const done = await switchConnection(services, name, body.data.on);
			if (!done.ok) {
				const words = {
					not_connected: `${CATALOG[name].title} is not connected. Connect it on the computer: ${CATALOG[name].command}`,
					needs_reconnect: `${CATALOG[name].title} needs connecting again on the computer: ${CATALOG[name].command}`,
					no_uses: "Turn on at least one use first.",
				}[done.code];
				return send(reply, 409, done.code, words);
			}
			return one(name);
		},
	);

	app.post<{ Params: { name: string } }>(
		"/connections/:name/uses",
		async (req, reply) => {
			const name = named(reply, req.params.name);
			if (name === undefined) return reply;
			const body = usesBody.safeParse(req.body);
			if (!body.success)
				return send(reply, 400, "bad_request", "Send the list of uses.");
			const known = CATALOG[name].uses.map((u) => u.key);
			const unknown = body.data.uses.find((u) => !known.includes(u));
			if (
				unknown !== undefined ||
				new Set(body.data.uses).size !== body.data.uses.length
			)
				return send(
					reply,
					422,
					"unknown_use",
					`${CATALOG[name].title} has these uses: ${known.join(", ")}.`,
				);
			const done = await setUses(services, name, body.data.uses);
			if (!done.ok)
				return done.code === "not_connected"
					? send(
							reply,
							409,
							"not_connected",
							`${CATALOG[name].title} is not connected.`,
						)
					: send(
							reply,
							422,
							"not_granted",
							`That use was not allowed when you connected. Connect again on the computer with it ticked: ${CATALOG[name].command}`,
						);
			return one(name);
		},
	);

	app.post<{ Params: { name: string } }>(
		"/connections/:name/sync",
		async (req, reply) => {
			const name = named(reply, req.params.name);
			if (name === undefined) return reply;
			if (ctx.connections === undefined)
				return send(
					reply,
					503,
					"connections_off",
					"This computer's phone server cannot reach the providers. Read it on the computer: pnpm connect sync",
				);
			const result = await syncConnection(services, ctx.connections, name);
			return {
				outcome: result.outcome,
				note: clean(result.note),
				connection: await one(name),
			};
		},
	);

	app.post<{ Params: { name: string } }>(
		"/connections/:name/disconnect",
		async (req, reply) => {
			const name = named(reply, req.params.name);
			if (name === undefined) return reply;
			const done = await disconnectConnection(services, ctx.connections, name);
			// V-3 (D-168): another program holds the sign-in; nothing changed. 409 with retry words.
			if (!done.ok && done.code === "busy") {
				reply.header("retry-after", "60");
				return send(reply, 409, "busy", done.message);
			}
			if (!done.ok)
				return done.code === "not_connected"
					? send(
							reply,
							409,
							"not_connected",
							`${CATALOG[name].title} is not connected.`,
						)
					: send(
							reply,
							503,
							"connections_off",
							`This computer's phone server cannot reach the providers. Disconnect on the computer: pnpm connect disconnect ${name}`,
						);
			return {
				disconnected: true as const,
				revoked: done.revoked,
				note: done.note,
			};
		},
	);
}
