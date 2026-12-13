import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { VoiceAdapterError } from "../../adapters/voice/port.js";
import {
	dropToken,
	isExpoToken,
	registerToken,
	setUrgentOnly,
	tokenState,
} from "../../services/owner/phone_push.js";
import { baselineNoticed } from "../push/notifier.js";
import { type PhoneContext, send } from "./app.js";
import { MULTIPART } from "./routes_v2_stock.js";
import { idParam } from "./schemas.js";
import { clean } from "./shapes.js";
import {
	MAX_VOICE_BYTES,
	MAX_VOICE_SECONDS,
	readClip,
	speechType,
} from "./voice_clip.js";

/*
 * Lane pushvoice (D-158, docs/mobile/api-contract.md "pushvoice"): push alerts and the phone's
 * hold-to-talk.
 *
 * Push: the phone registers its Expo push token after the owner turns alerts on; the computer
 * pushes only when PHONE_PUSH=expo (ctx.push), in fixed words with no customer data or money.
 *
 * Voice: a recording is heard through the voice adapter port (ctx.voice; off unless set) and only
 * the words come back. Nothing is done with them here: the phone shows them for the owner to check
 * or change, and he sends them as an ordinary `POST /ask`. Nothing heard here answers an approval
 * or a question (the owner voice desk is never asked): approvals stay a tap and Face ID.
 */

/** Speech in and out: how long the voice adapter is given. */
export const VOICE_TIMEOUT_MS = 30_000;
/** Per phone: one recording at a time, and at most this many in ten minutes. */
export const HEAR_PER_10_MIN = 20;
export const SPEAK_PER_10_MIN = 30;
/** The longest answer read aloud, in characters. */
export const MAX_SPOKEN = 1_500;
const WINDOW_MS = 10 * 60_000;

const tokenBody = z.strictObject({
	token: z.string().min(1).max(256),
	platform: z.enum(["ios", "android"]),
	urgent_only: z.boolean().optional(),
});
const settingsBody = z.strictObject({ urgent_only: z.boolean() });

/** Counts per phone in a sliding window, in memory (one phone API process). */
class Window {
	private readonly seen = new Map<string, number[]>();
	constructor(
		private readonly limit: number,
		private readonly ms: number,
	) {}
	take(key: string, now: number): boolean {
		const recent = (this.seen.get(key) ?? []).filter((t) => now - t < this.ms);
		if (recent.length >= this.limit) {
			this.seen.set(key, recent);
			return false;
		}
		recent.push(now);
		this.seen.set(key, recent);
		return true;
	}
}

/** A spoken answer cut at a sentence end where one is near, never mid-word where avoidable. */
export function spokenText(text: string): string {
	const words = clean(text).replace(/\s+/g, " ").trim();
	if (words.length <= MAX_SPOKEN) return words;
	const cut = words.slice(0, MAX_SPOKEN);
	const end = Math.max(
		cut.lastIndexOf(". "),
		cut.lastIndexOf("? "),
		cut.lastIndexOf("! "),
	);
	const at = end > MAX_SPOKEN / 2 ? end + 1 : cut.lastIndexOf(" ");
	return `${cut.slice(0, at > 0 ? at : MAX_SPOKEN).trim()} The rest is on the screen.`;
}

/** The one `audio` file of a multipart body, or why there is none. */
async function audioOf(
	req: FastifyRequest,
): Promise<Uint8Array | "bad_request" | "too_big"> {
	const type = req.headers["content-type"] ?? "";
	if (!MULTIPART.test(type) || !Buffer.isBuffer(req.body)) return "bad_request";
	try {
		const form = await new Response(new Uint8Array(req.body), {
			headers: { "content-type": type },
		}).formData();
		const names = [...form.keys()];
		const files = form.getAll("audio");
		const file = files[0];
		if (
			names.some((n) => n !== "audio") ||
			files.length !== 1 ||
			file === undefined ||
			typeof file === "string" ||
			file.size === 0
		)
			return "bad_request";
		if (file.size > MAX_VOICE_BYTES) return "too_big";
		return new Uint8Array(await file.arrayBuffer());
	} catch {
		return "bad_request";
	}
}

const TOO_BIG = "The recording is too big. Keep it under a minute.";

export function registerPushVoice(
	app: FastifyInstance,
	ctx: PhoneContext,
): void {
	const { services } = ctx;
	const sources = { services, surface: ctx.surface, messages: ctx.messages };
	const now = () => services.clock.now().getTime();
	const hearing = new Set<string>();
	const hears = new Window(HEAR_PER_10_MIN, WINDOW_MS);
	const speaks = new Window(SPEAK_PER_10_MIN, WINDOW_MS);
	const deviceOf = (req: FastifyRequest): string => req.device?.id ?? "";

	const pushStatus = async (device_id: string) => {
		const state = await tokenState(services, device_id);
		return {
			sending: ctx.push === undefined ? ("off" as const) : ("on" as const),
			registered: state.registered,
			urgent_only: state.urgent_only,
			platform: state.platform,
			dropped: state.dropped,
		};
	};

	// --- push ---------------------------------------------------------------------------------
	app.get("/push", async (req) => pushStatus(deviceOf(req)));

	app.post("/push/token", async (req, reply) => {
		const body = tokenBody.safeParse(req.body);
		if (!body.success || !isExpoToken(body.data.token))
			return send(
				reply,
				400,
				"bad_request",
				"Send the phone's Expo push token and its platform (ios or android).",
			);
		const device_id = deviceOf(req);
		const { changed } = await registerToken(services, {
			device_id,
			token: body.data.token,
			platform: body.data.platform,
			urgent_only: body.data.urgent_only ?? false,
		});
		if (changed) await baselineNoticed(sources, device_id);
		return pushStatus(device_id);
	});

	app.post("/push/settings", async (req, reply) => {
		const body = settingsBody.safeParse(req.body);
		if (!body.success)
			return send(
				reply,
				400,
				"bad_request",
				"Say whether only urgent alerts come.",
			);
		const device_id = deviceOf(req);
		if (!(await setUrgentOnly(services, device_id, body.data.urgent_only)))
			return send(
				reply,
				409,
				"not_registered",
				"Alerts are not on for this phone. Turn them on first.",
			);
		return pushStatus(device_id);
	});

	app.post("/push/off", async (req) => {
		const device_id = deviceOf(req);
		await dropToken(services, device_id, "turned_off");
		return pushStatus(device_id);
	});

	app.post("/push/test", async (req, reply) => {
		if (ctx.push === undefined)
			return send(
				reply,
				503,
				"push_off",
				"The computer is not sending alerts yet. See the app's guide to turn them on.",
			);
		const tested = await ctx.push.test(deviceOf(req));
		if (tested.ok) return { sent: true as const };
		switch (tested.code) {
			case "not_registered":
				return send(
					reply,
					409,
					"not_registered",
					"Alerts are not on for this phone. Turn them on first.",
				);
			case "too_soon":
				return send(
					reply,
					429,
					"too_soon",
					"A test was just sent. Wait a minute.",
				);
			default:
				return send(
					reply,
					502,
					"push_failed",
					"The push service did not take the test. Try again later.",
				);
		}
	});

	// --- voice --------------------------------------------------------------------------------
	app.get("/voice", async () => ({
		hear: ctx.voice !== undefined,
		speak: ctx.voice !== undefined,
		max_seconds: MAX_VOICE_SECONDS,
		max_bytes: MAX_VOICE_BYTES,
		formats: ["audio/wav", "audio/mp4"],
	}));

	app.post(
		"/voice/hear",
		{
			bodyLimit: MAX_VOICE_BYTES + 64 * 1024,
			errorHandler: (error, _req, reply: FastifyReply) => {
				if ((error as { statusCode?: number }).statusCode === 413)
					return send(reply, 413, "too_big", TOO_BIG);
				throw error;
			},
		},
		async (req, reply) => {
			const voice = ctx.voice;
			if (voice === undefined)
				return send(
					reply,
					503,
					"voice_off",
					"Voice is off on the computer. Type instead.",
				);
			const audio = await audioOf(req);
			if (audio === "too_big") return send(reply, 413, "too_big", TOO_BIG);
			if (audio === "bad_request")
				return send(
					reply,
					400,
					"bad_request",
					"Send one recording, as the field audio.",
				);
			const read = readClip(audio);
			if (!read.ok)
				return read.why === "not_audio"
					? send(
							reply,
							415,
							"not_audio",
							"That recording could not be read. Try again.",
						)
					: read.why === "too_long"
						? send(
								reply,
								422,
								"too_long",
								`Keep it under ${MAX_VOICE_SECONDS} seconds.`,
							)
						: send(
								reply,
								422,
								"too_short",
								"That was too short to hear. Hold the button while you talk.",
							);
			const device_id = deviceOf(req);
			if (hearing.has(device_id) || !hears.take(device_id, now()))
				return send(
					reply,
					429,
					"busy",
					"Still hearing the last one. Wait a moment, then try again.",
				);
			hearing.add(device_id);
			let heard: string;
			try {
				heard = await voice.transcribe({
					audio,
					media_type: read.clip.media_type,
					signal: AbortSignal.timeout(VOICE_TIMEOUT_MS),
				});
			} catch (error) {
				const bad =
					error instanceof VoiceAdapterError && error.kind === "bad_audio";
				return send(
					reply,
					bad ? 422 : 502,
					bad ? "not_heard" : "voice_failed",
					bad
						? "The computer could not hear that recording. Try again, or type."
						: "The computer's voice did not answer. Try again, or type.",
				);
			} finally {
				hearing.delete(device_id);
			}
			// Words only, never kept here: a card number is taken out before anything shows them.
			const text = clean(heard.replace(/\s+/g, " ").trim()).slice(0, 4000);
			return {
				text,
				seconds: Math.round(read.clip.duration_ms / 100) / 10,
			};
		},
	);

	app.get<{ Params: { task_id: string } }>(
		"/voice/reply/:task_id",
		async (req, reply) => {
			const voice = ctx.voice;
			if (voice === undefined)
				return send(reply, 503, "voice_off", "Voice is off on the computer.");
			const id = idParam.safeParse({ id: req.params.task_id });
			const task = id.success ? await ctx.surface.task(id.data.id) : undefined;
			if (task === undefined)
				return send(reply, 404, "not_found", "There is no such request.");
			if (
				task.state !== "done" ||
				task.final_text === null ||
				task.final_text.trim() === ""
			)
				return send(reply, 409, "not_ready", "There is no answer to read yet.");
			if (!speaks.take(deviceOf(req), now()))
				return send(
					reply,
					429,
					"busy",
					"Too many answers read aloud. Wait a few minutes.",
				);
			let audio: Uint8Array;
			try {
				audio = await voice.synthesize({
					text: spokenText(task.final_text),
					signal: AbortSignal.timeout(VOICE_TIMEOUT_MS),
				});
			} catch {
				return send(
					reply,
					502,
					"voice_failed",
					"The computer's voice did not answer. Read it on the screen.",
				);
			}
			const type = speechType(audio);
			if (type === undefined)
				return send(
					reply,
					502,
					"voice_failed",
					"The computer's voice did not answer. Read it on the screen.",
				);
			return reply.header("content-type", type).send(Buffer.from(audio));
		},
	);
}
