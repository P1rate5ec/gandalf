/** The web page of `pnpm testdrive` (src/http/phone): a client of the brain, on loopback only. */
import { SystemClock } from "../adapters/clock/system.js";
import { RandomIdGenerator } from "../adapters/ids/random.js";
import { VoiceboxVoice } from "../adapters/voice/voicebox.js";
import { loadEnv } from "../config/env.js";
import { buildPhoneApp } from "../http/phone/app.js";
import { getCallRecord } from "../services/call_record.js";
import { isDirectRun, openDatabase } from "./open_database.js";
import { runCli } from "./run_cli.js";
import {
	loadTestdriveBusiness,
	testdriveRefusal,
} from "./testdrive_business.js";

/** A number from the fictional 555-01xx block. */
const TEST_CALLER_ID = "+14165550147";

async function main(): Promise<void> {
	const refusal = testdriveRefusal(process.env);
	if (refusal !== undefined) {
		process.stderr.write(`test phone: ${refusal}\n`);
		process.exitCode = 1;
		return;
	}
	const env = loadEnv(process.env, { required: ["BRAIN_API_TOKEN"] });
	const port = Number(process.env.PHONE_PORT ?? "4310");
	const config = loadTestdriveBusiness();
	// The brain migrates; this process only reads.
	const handle = await openDatabase({
		...process.env,
		DATABASE_MIGRATE: "off",
	});
	const services = {
		db: handle.db,
		clock: new SystemClock(),
		ids: new RandomIdGenerator(),
		config,
	};
	const app = buildPhoneApp({
		host: `127.0.0.1:${port}`,
		brain_url: `http://127.0.0.1:${env.BRAIN_PORT}`,
		brain_token: env.BRAIN_API_TOKEN,
		caller_id: TEST_CALLER_ID,
		business_name: config.business.spoken_name ?? "the business",
		timezone: config.locale.timezone ?? "UTC",
		model: process.env.PHONE_MODEL_LABEL ?? "unknown model",
		inspection_url: process.env.PHONE_INSPECTION_URL || undefined,
		...(process.env.VOICEBOX_PORT === undefined
			? {}
			: {
					voice: new VoiceboxVoice({
						baseUrl: `http://127.0.0.1:${process.env.VOICEBOX_PORT}`,
					}),
				}),
		record: (id) => getCallRecord(services, id),
	});
	for (const signal of ["SIGINT", "SIGTERM"] as const)
		process.once(signal, () => {
			void app
				.close()
				.then(() => handle.close())
				.then(() => process.exit(0));
		});
	await app.listen({ host: "127.0.0.1", port });
	process.stdout.write(`test phone: http://127.0.0.1:${port}\n`);
}

if (isDirectRun(import.meta.url)) await runCli("test phone", main);
