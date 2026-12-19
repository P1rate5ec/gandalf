import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { parseForm } from "../adapters/carrier/twilio/form.js";
import { twilioProtocol } from "../adapters/carrier/twilio/protocol.js";
import { SystemClock } from "../adapters/clock/system.js";
import { RandomIdGenerator } from "../adapters/ids/random.js";
import { createLogger } from "../adapters/logging/logger.js";
import { readEmailEvent } from "../adapters/messaging/svix_webhook.js";
import { paymentWebhookOf } from "../adapters/payments/from_settings.js";
import { FileLeadSpool } from "../adapters/spool/file_spool.js";
import {
	DEFAULT_BUSINESS_CONFIG_PATH,
	loadBusinessConfig,
} from "../config/business.js";
import { carrierServerProblems } from "../config/carrier_env.js";
import { type EnvWith, loadEnv } from "../config/env.js";
import { paymentsSettingsOf } from "../config/payments_env.js";
import type { DatabaseHandle } from "../db/client.js";
import { buildCarrierApp, type CarrierAppDeps } from "../http/carrier/app.js";
import { HttpBrain } from "../http/carrier/brain.js";
import type { CarrierSettings } from "../http/carrier/settings.js";
import { allDelivered, sendReply } from "../services/delivery/replies.js";
import { recordDeliveryStatus } from "../services/delivery/status.js";
import type { ServiceDeps } from "../services/deps.js";
import { recordInboundMessage } from "../services/follow_ups/inbound_messages.js";
import { recordPaymentEvent } from "../services/payments/events.js";
import { deliverySender, deliverySettings } from "./carrier_settings.js";
import { isDirectRun, openDatabase } from "./open_database.js";
import { runCli } from "./run_cli.js";
import { DEFAULT_SPOOL_DIR } from "./spool_replay.js";

type Env = EnvWith<"BRAIN_API_TOKEN">;

/** Why the carrier server cannot start, names only. */
export function carrierProblems(env: Env): string[] {
	const brainSpool = resolve(process.env.SPOOL_DIR || DEFAULT_SPOOL_DIR);
	return [
		...carrierServerProblems(env),
		...(env.CARRIER_TEXTS && env.DATABASE_URL === undefined
			? ["DATABASE_URL is required with CARRIER_TEXTS on"]
			: []),
		...(env.PAYMENTS_PROVIDER !== "off" &&
		env.STRIPE_WEBHOOK_SECRET !== undefined &&
		env.DATABASE_URL === undefined
			? ["DATABASE_URL is required to take payment events"]
			: []),
		...(resolve(env.CARRIER_SPOOL_DIR) === brainSpool
			? ["CARRIER_SPOOL_DIR must not be the brain's spool directory"]
			: []),
	];
}

export function carrierSettings(env: Env): CarrierSettings {
	const { CARRIER_PUBLIC_URL, TWILIO_ACCOUNT_SID, TWILIO_PHONE_NUMBER } = env;
	if (
		CARRIER_PUBLIC_URL === undefined ||
		TWILIO_ACCOUNT_SID === undefined ||
		TWILIO_PHONE_NUMBER === undefined
	)
		throw new Error("carrier settings are incomplete");
	return {
		public_url: CARRIER_PUBLIC_URL,
		account_id: TWILIO_ACCOUNT_SID,
		phone_number: TWILIO_PHONE_NUMBER,
		whatsapp_number: env.TWILIO_WHATSAPP_NUMBER,
		voice: env.CARRIER_VOICE,
		texts: env.CARRIER_TEXTS,
		voicemail: env.CARRIER_VOICEMAIL,
		language: env.CARRIER_LANGUAGE,
		tts_provider: env.CARRIER_TTS_PROVIDER,
		tts_voice: env.CARRIER_TTS_VOICE,
		transfer_number: env.CARRIER_TRANSFER_NUMBER,
		fallback_message: env.CARRIER_FALLBACK_MESSAGE,
		max_calls: env.CARRIER_MAX_CALLS,
		silence_ms: 8_000,
	};
}

/**
 * The database, opened when it is first needed and tried again after a failure: a call is
 * answered, and a lead kept, whether it is there or not.
 */
export function lazyDatabase(open: () => Promise<DatabaseHandle>) {
	let opening: Promise<DatabaseHandle> | undefined;
	return {
		async get(): Promise<DatabaseHandle> {
			opening ??= open();
			try {
				return await opening;
			} catch (error) {
				opening = undefined;
				throw error;
			}
		},
		async close(): Promise<void> {
			const handle = await opening?.catch(() => undefined);
			await handle?.close();
		},
	};
}

/** Everything the server's routes need from this repository's own database and senders. */
export function databasePorts(
	env: Env,
	services: () => Promise<ServiceDeps>,
	sender = deliverySender(env),
	now: () => Date = () => new Date(),
): Pick<
	CarrierAppDeps,
	"record" | "reply" | "delivered" | "delivery_status" | "payment_events"
> {
	const settings = deliverySettings(env);
	// D-182: off unless PAYMENTS_PROVIDER and STRIPE_WEBHOOK_SECRET are both set (by Bobby).
	const webhook = paymentWebhookOf(paymentsSettingsOf(env), now);
	return {
		...(webhook === undefined
			? {}
			: {
					payment_events: {
						webhook,
						record: async (event) =>
							recordPaymentEvent(await services(), event),
					},
				}),
		record: async (message) =>
			recordInboundMessage(await services(), {
				channel: "sms",
				provider: message.channel === "sms" ? "twilio" : "twilio_whatsapp",
				provider_message_id: message.id,
				from: message.from,
				body: message.body,
			}),
		// Off reads nothing and writes nothing.
		reply: async (request) =>
			settings.text_replies
				? sendReply(await services(), settings, sender, request)
				: undefined,
		delivered: async (ids) => allDelivered(await services(), ids),
		delivery_status: {
			update: async (status) => {
				await recordDeliveryStatus(await services(), status);
			},
		},
	};
}

/** `pnpm carrier`: where the phone company's requests arrive. Off until its switches are on. */
async function main(): Promise<void> {
	const env = loadEnv(process.env, { required: ["BRAIN_API_TOKEN"] });
	const problems = carrierProblems(env);
	if (problems.length > 0) {
		for (const problem of problems)
			process.stderr.write(`carrier: refusing to start. ${problem}\n`);
		process.exitCode = 1;
		return;
	}
	const spool = new FileLeadSpool(env.CARRIER_SPOOL_DIR);
	const spoolProblem = await spool.startupProblem();
	if (spoolProblem !== undefined) {
		process.stderr.write(`carrier: refusing to start. ${spoolProblem}\n`);
		process.exitCode = 1;
		return;
	}
	const logger = createLogger({ level: env.LOG_LEVEL });
	const clock = new SystemClock();
	const ids = new RandomIdGenerator();
	const config = loadBusinessConfig(DEFAULT_BUSINESS_CONFIG_PATH);
	const database = lazyDatabase(() => {
		// Never the embedded database: the brain has that one open.
		if (env.DATABASE_URL === undefined)
			return Promise.reject(new Error("no database is configured"));
		return openDatabase(
			{ ...process.env, DATABASE_MIGRATE: "off" },
			{ logger },
		);
	});
	const secret = env.RESEND_WEBHOOK_SECRET;
	const app = buildCarrierApp({
		settings: carrierSettings(env),
		protocol: twilioProtocol({ auth_token: String(env.TWILIO_AUTH_TOKEN) }),
		brain: new HttpBrain({
			base_url: env.CARRIER_BRAIN_URL ?? `http://127.0.0.1:${env.BRAIN_PORT}`,
			token: env.BRAIN_API_TOKEN,
		}),
		timer: {
			set: (ms, run) => setTimeout(run, ms),
			clear: (handle) => clearTimeout(handle as NodeJS.Timeout),
			now: () => performance.now(),
		},
		ticket: () => randomBytes(24).toString("base64url"),
		parse_form: parseForm,
		clock,
		ids,
		spool,
		log: (event, fields) => logger.info({ event, ...fields }),
		...databasePorts(
			env,
			async () => ({
				db: (await database.get()).db,
				clock,
				ids,
				config,
			}),
			undefined,
			() => clock.now(),
		),
		...(secret === undefined
			? {}
			: {
					email_status: {
						read: (input) => readEmailEvent(secret, () => clock.now(), input),
					},
				}),
	});
	let stopping = false;
	for (const signal of ["SIGINT", "SIGTERM"] as const)
		process.once(signal, () => {
			if (stopping) return;
			stopping = true;
			logger.info({ event: "carrier_shutdown", signal });
			void app
				.close()
				.then(() => database.close())
				.then(() => process.exit(0));
		});
	const url = await app.listen({
		host: env.CARRIER_HOST,
		port: env.CARRIER_PORT,
	});
	logger.info({ event: "carrier_listening", url });
}

if (isDirectRun(import.meta.url)) await runCli("carrier", main);
