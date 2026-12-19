import { useCallback, useEffect, useState } from "react";
import { Linking, Platform, Switch, View } from "react-native";
import type { PushStatus, VoiceStatus } from "../../api/pushvoice";
import { turnOnPush } from "../../lib/push";
import { refusalWords } from "../../lib/refusals";
import { loadPrefs, savePrefs } from "../../session/prefs";
import { useSession } from "../../session/SessionContext";
import { Button, Card, Notice, Row, SectionTitle, Txt } from "../../ui/components";
import { space, useTheme } from "../../ui/theme";

/** Words of the Settings section (lane pushvoice, D-158), kept here so tests read the same text. */
export const ALERT_WORDS = {
	privacy: "An alert only says that something needs you, never a name, a number or an amount. Open the app to see what.",
	urgent: "Urgent calls come through even in Focus (time-sensitive). Everything else is a normal alert.",
	sendingOff: "The computer isn't sending alerts yet. It keeps this phone's alert address and starts once alerts are turned on there (see mobile/README.md).",
	dead: "Apple or Google said this phone's alert address stopped working. Turn alerts off and on again.",
	testSent: "Test alert sent. It should arrive in a few seconds.",
	voiceOn: "Hold the mic on Today or Ask and talk. You see the words before anything is sent.",
	voiceOff: "Voice is off on the computer. Turning it on is done there (see mobile/README.md).",
	noSpokenApprovals: "Nothing is ever approved by voice: approvals are a tap and Face ID.",
} as const;

function Toggle({
	value,
	onChange,
	disabled,
	label,
	testID,
}: {
	value: boolean;
	onChange: (v: boolean) => void;
	disabled?: boolean;
	label: string;
	testID: string;
}) {
	const t = useTheme();
	return (
		<Switch
			value={value}
			onValueChange={onChange}
			disabled={disabled}
			accessibilityLabel={label}
			trackColor={{ true: t.good, false: t.border }}
			testID={testID}
		/>
	);
}

export function AlertsAndVoice() {
	const { api } = useSession();
	const [push, setPush] = useState<PushStatus | null>(null);
	const [voice, setVoice] = useState<VoiceStatus | null>(null);
	const [speak, setSpeak] = useState(false);
	const [busy, setBusy] = useState<string | null>(null);
	const [note, setNote] = useState<{ text: string; tone: "good" | "danger" | "plain"; settings?: boolean } | null>(null);

	const load = useCallback(async () => {
		const [p, v, prefs] = await Promise.allSettled([api.pushStatus(), api.voiceStatus(), loadPrefs()]);
		if (p.status === "fulfilled") setPush(p.value);
		if (v.status === "fulfilled") setVoice(v.value);
		if (prefs.status === "fulfilled") setSpeak(prefs.value.speakAnswers);
	}, [api]);

	useEffect(() => {
		void load();
	}, [load]);

	const run = async (what: string, act: () => Promise<void>) => {
		setBusy(what);
		setNote(null);
		try {
			await act();
		} catch (e) {
			setNote({ text: refusalWords(e), tone: "danger" });
		} finally {
			setBusy(null);
		}
	};

	const setAlerts = (on: boolean) =>
		run("alerts", async () => {
			if (!on) {
				setPush(await api.pushOff());
				return;
			}
			const r = await turnOnPush(api, push?.urgent_only ?? false);
			if (r.ok) setPush(r.status);
			else setNote({ text: r.message, tone: "danger", settings: r.why === "denied" });
		});

	const registered = push?.registered === true;
	return (
		<>
			<SectionTitle>Alerts on this phone</SectionTitle>
			<View style={{ paddingHorizontal: space.l, gap: space.s }}>
				<Card style={{ padding: 0, gap: 0 }}>
					<Row
						icon="notifications-outline"
						title="Send alerts to this phone"
						detail={push === null ? "Can't tell right now" : registered ? "On" : "Off"}
						right={
							<Toggle
								value={registered}
								onChange={(v) => void setAlerts(v)}
								disabled={busy !== null || push === null}
								label="Send alerts to this phone"
								testID="alerts-toggle"
							/>
						}
					/>
					<Row
						divider
						icon="alert-circle-outline"
						title="Only urgent calls"
						detail="Leave the rest for when you open the app"
						right={
							<Toggle
								value={push?.urgent_only === true}
								onChange={(v) => void run("urgent", async () => setPush(await api.pushSettings(v)))}
								disabled={!registered || busy !== null}
								label="Only urgent calls"
								testID="alerts-urgent-only"
							/>
						}
					/>
				</Card>
				{push?.sending === "off" && registered ? <Notice text={ALERT_WORDS.sendingOff} tone="plain" testID="alerts-sending-off" /> : null}
				{push?.dropped === "device_not_registered" && !registered ? <Notice text={ALERT_WORDS.dead} tone="danger" testID="alerts-dead" /> : null}
				{note ? <Notice text={note.text} tone={note.tone} testID="alerts-note" /> : null}
				{note?.settings ? (
					<Button
						label="Open phone Settings"
						kind="secondary"
						icon="settings-outline"
						onPress={() => void Linking.openSettings()}
						testID="alerts-open-settings"
					/>
				) : null}
				{registered && push?.sending === "on" ? (
					<Button
						label="Send a test alert"
						kind="secondary"
						icon="paper-plane-outline"
						busy={busy === "test"}
						onPress={() =>
							void run("test", async () => {
								await api.pushTest();
								setNote({ text: ALERT_WORDS.testSent, tone: "good" });
							})
						}
						testID="alerts-test"
					/>
				) : null}
				<Txt variant="small" muted>
					{ALERT_WORDS.privacy} {ALERT_WORDS.urgent}
				</Txt>
			</View>

			<SectionTitle>Voice</SectionTitle>
			<View style={{ paddingHorizontal: space.l, gap: space.s }}>
				<Card style={{ padding: 0, gap: 0 }}>
					<Row
						icon="mic-outline"
						title={voice === null ? "Can't tell right now" : voice.hear ? "The computer can hear you" : "Voice is off on the computer"}
						detail={voice?.hear ? `Up to ${voice.max_seconds} seconds at a time` : null}
					/>
					<Row
						divider
						icon="volume-high-outline"
						title="Read answers aloud"
						detail={voice?.speak ? "When you asked by voice" : "Needs the computer's voice"}
						right={
							<Toggle
								value={speak}
								onChange={(v) => {
									setSpeak(v);
									void savePrefs({ speakAnswers: v });
								}}
								disabled={Platform.OS === "web"}
								label="Read answers aloud"
								testID="voice-speak-toggle"
							/>
						}
					/>
				</Card>
				<Txt variant="small" muted testID="voice-words">
					{voice?.hear ? ALERT_WORDS.voiceOn : ALERT_WORDS.voiceOff} {ALERT_WORDS.noSpokenApprovals}
				</Txt>
			</View>
		</>
	);
}
