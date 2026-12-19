import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder } from "expo-audio";
import { type MutableRefObject, useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Pressable, type StyleProp, StyleSheet, type ViewStyle } from "react-native";
import { isApiError } from "../../api/client";
import { haptic } from "../../lib/haptics";
import { levelOf, MAX_SECONDS, MIN_HOLD_MS, RECORDING, uploadOf, VOICE_WORDS, voiceOnThisPlatform } from "../../lib/voice";
import { useSession } from "../../session/SessionContext";
import { Icon } from "../../ui/components";
import { radius, TAP, useTheme } from "../../ui/theme";

export type TalkState = "idle" | "recording" | "hearing";

type Props = {
	/** The words heard. Never sent from here: the screen shows them for the owner to check. */
	onHeard: (text: string) => void;
	/** A plain sentence for the owner (no permission, too short, the computer's refusal). */
	onProblem: (message: string) => void;
	/** A tap (not a hold): Today opens Ask, Ask says to hold. */
	onTap?: () => void;
	/** Recording state, seconds so far, and the level 0..1 when the recorder meters (null otherwise). */
	onState?: (state: TalkState, seconds: number, level?: number | null) => void;
	/** Lets the voice screen's Stop end the recording (and hear it), for VoiceOver users and anyone. */
	control?: MutableRefObject<{ stop: () => void } | null>;
	size?: "composer" | "bar" | "pill";
	style?: StyleProp<ViewStyle>;
	testID?: string;
};

/**
 * The mic: hold while you talk, let go to hear it (lane pushvoice, D-158). With VoiceOver or TalkBack
 * on, holding is hard, so a double tap starts and a second one stops. The recording goes to the
 * computer to be heard and the words come back here; nothing is asked or approved by this button.
 */
export function HoldToTalk({ onHeard, onProblem, onTap, onState, control, size = "composer", style, testID = "ask-voice" }: Props) {
	const t = useTheme();
	const { api } = useSession();
	const recorder = useAudioRecorder(RECORDING);
	const [state, setState] = useState<TalkState>("idle");
	const [reader, setReader] = useState(false);
	const pressedAt = useRef<number | null>(null);
	const released = useRef(false);
	const recording = useRef(false);
	const timer = useRef<ReturnType<typeof setInterval> | null>(null);
	const startedAt = useRef(0);

	useEffect(() => {
		let alive = true;
		AccessibilityInfo.isScreenReaderEnabled()
			.then((on) => alive && setReader(on))
			.catch(() => undefined);
		const sub = AccessibilityInfo.addEventListener("screenReaderChanged", (on: boolean) => setReader(on));
		return () => {
			alive = false;
			sub?.remove?.();
			if (timer.current) clearInterval(timer.current);
		};
	}, []);

	const report = useCallback(
		(s: TalkState, seconds = 0) => {
			setState(s);
			onState?.(s, seconds);
		},
		[onState],
	);

	const finish = useCallback(
		async (send: boolean) => {
			if (!recording.current) return;
			recording.current = false;
			if (timer.current) clearInterval(timer.current);
			timer.current = null;
			try {
				await recorder.stop();
			} catch {
				// A recorder that already stopped itself at the minute: its file is still there.
			}
			await setAudioModeAsync({ allowsRecording: false }).catch(() => undefined);
			if (!send) {
				report("idle");
				return;
			}
			const clip = recorder.uri ? uploadOf(recorder.uri) : null;
			if (!clip) {
				report("idle");
				onProblem(VOICE_WORDS.failed);
				return;
			}
			report("hearing");
			try {
				const heard = await api.hear(clip);
				const words = heard.text.trim();
				if (words) onHeard(words);
				else onProblem(VOICE_WORDS.nothing);
			} catch (e) {
				if (isApiError(e) && e.kind === "unpaired") return;
				onProblem(
					isApiError(e) && e.kind === "server" && e.message
						? e.message
						: isApiError(e) && e.kind === "offline"
							? "Can't reach your computer. Nothing was sent. Type instead, or try again."
							: VOICE_WORDS.failed,
				);
			} finally {
				report("idle");
			}
		},
		[api, onHeard, onProblem, recorder, report],
	);

	const start = useCallback(async () => {
		if (state !== "idle" || recording.current) return;
		if (!voiceOnThisPlatform) {
			onProblem(VOICE_WORDS.web);
			return;
		}
		released.current = false;
		try {
			let p = await getRecordingPermissionsAsync();
			if (!p.granted && p.canAskAgain) p = await requestRecordingPermissionsAsync();
			if (!p.granted) {
				onProblem(VOICE_WORDS.denied);
				return;
			}
			await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
			await recorder.prepareToRecordAsync();
			recorder.record({ forDuration: MAX_SECONDS });
		} catch {
			onProblem(VOICE_WORDS.failed);
			return;
		}
		recording.current = true;
		startedAt.current = Date.now();
		haptic("tap");
		report("recording", 0);
		timer.current = setInterval(() => {
			const seconds = Math.floor((Date.now() - startedAt.current) / 1000);
			if (seconds >= MAX_SECONDS) void finish(true);
			else {
				let level: number | null = null;
				try {
					const st = (recorder as { getStatus?: () => { metering?: number } }).getStatus?.();
					level = levelOf(st?.metering);
				} catch {
					level = null;
				}
				onState?.("recording", seconds, level);
			}
		}, 120);
		// Let go while the recorder was still starting: stop now.
		if (released.current) void finish(Date.now() - (pressedAt.current ?? Date.now()) >= MIN_HOLD_MS);
	}, [finish, onProblem, onState, recorder, report, state]);

	useEffect(() => {
		if (!control) return;
		control.current = { stop: () => void finish(true) };
		return () => {
			control.current = null;
		};
	}, [control, finish]);

	const onPressIn = () => {
		if (reader) return;
		pressedAt.current = Date.now();
		void start();
	};
	const onPressOut = () => {
		if (reader) return;
		released.current = true;
		const held = Date.now() - (pressedAt.current ?? Date.now());
		void finish(held >= MIN_HOLD_MS);
	};
	const onPress = () => {
		if (reader) {
			if (recording.current) void finish(true);
			else void start();
			return;
		}
		const held = pressedAt.current === null ? 0 : Date.now() - pressedAt.current;
		pressedAt.current = null;
		if (held < MIN_HOLD_MS) (onTap ?? (() => onProblem(VOICE_WORDS.short)))();
	};

	const live = state === "recording";
	const big = size === "bar";
	const pill = size === "pill";
	const dim = big ? TAP - 6 : pill ? 40 : TAP - 4;
	return (
		<Pressable
			onPressIn={onPressIn}
			onPressOut={onPressOut}
			onPress={onPress}
			disabled={state === "hearing"}
			accessibilityRole="button"
			accessibilityLabel={live ? "Recording. Let go to stop." : "Hold to talk to Gandalf"}
			accessibilityHint={
				reader
					? "Double tap to start, double tap again to stop. You'll see the words before anything is sent."
					: "Hold while you speak, let go to see the words before anything is sent."
			}
			accessibilityState={{ busy: state === "hearing", selected: live }}
			style={[
				s.round,
				{ width: live ? dim + 8 : dim, height: live ? dim + 8 : dim, backgroundColor: live ? t.danger : big ? t.primary : pill ? "transparent" : t.cardAlt },
				style,
			]}
			testID={testID}
		>
			<Icon
				name={state === "hearing" ? "ellipsis-horizontal" : live ? "radio-button-on" : pill ? "mic-outline" : "mic"}
				size={big ? 24 : 22}
				color={live ? t.onDanger : big ? t.onPrimary : t.text}
			/>
		</Pressable>
	);
}

const s = StyleSheet.create({
	round: { borderRadius: radius.pill, alignItems: "center", justifyContent: "center" },
});
