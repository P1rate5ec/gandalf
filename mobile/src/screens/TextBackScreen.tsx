import { useState } from "react";
import { RefreshControl, ScrollView, Switch, View } from "react-native";
import { isApiError } from "../api/client";
import { LIVE_OLD_COMPUTER, type TextBackSending, type TextBackView } from "../api/livecalls";
import { useResource } from "../hooks/useResource";
import type { BiometricResult } from "../lib/biometric";
import { afterSheet, useFaceId } from "../lib/guard";
import { refusalWords } from "../lib/refusals";
import { useSession } from "../session/SessionContext";
import { Button, Card, Chips, ConfirmSheet, EmptyView, ErrorView, Field, LoadingView, Notice, Screen, ScreenHeader, Txt } from "../ui/components";
import { space, useTheme, webThumb } from "../ui/theme";
import { isOldComputer } from "./LiveScreen";

export const SENDING_WORDS: Record<TextBackSending, string> = {
	owner_approves_each: "Each text waits for my yes",
	automatic: "Send them by themselves",
};

/** The computer's own words for why the words were refused; the phone's for anything else. */
function wordsRefusal(e: unknown): string {
	return isApiError(e) && e.kind === "server" && e.code === "bad_words" ? e.message : refusalWords(e);
}

/**
 * Missed-call text-back (D-165): when a caller hangs up before speaking, or the line misses a
 * call, a text goes from the words the owner saved. Off until he turns it on; each text waits for
 * his yes in Approve unless he chooses otherwise. Quiet hours and STOP are kept by the computer.
 */
export default function TextBackScreen({ confirm }: { confirm?: (p: string) => Promise<BiometricResult> }) {
	const t = useTheme();
	const { api } = useSession();
	const face = useFaceId(confirm);
	const r = useResource((x) => x.textBack());
	const [words, setWords] = useState<string | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const [askAuto, setAskAuto] = useState(false);
	const [notice, setNotice] = useState<{ text: string; tone: "good" | "danger" } | null>(null);

	const apply = async (what: string, work: () => Promise<TextBackView>, done: string) => {
		setBusy(what);
		setNotice(null);
		try {
			const v = await work();
			r.setData(() => v);
			setNotice({ text: done, tone: "good" });
			return true;
		} catch (e) {
			setNotice({ text: wordsRefusal(e), tone: "danger" });
			return false;
		} finally {
			setBusy(null);
		}
	};

	const choose = async (sending: TextBackSending) => {
		if (!r.data || sending === r.data.sending) return;
		if (sending === "automatic") return setAskAuto(true);
		await apply("sending", () => api.setTextBack({ sending }), "Each text-back now waits for your yes in Approve.");
	};
	const goAutomatic = async () => {
		const b = await face.check("Let text-backs go without asking you");
		if (!b.ok) return setNotice({ text: b.message, tone: "danger" });
		await apply(
			"sending",
			() => api.setTextBack({ sending: "automatic" }),
			"Text-backs now go by themselves, outside quiet hours, never to anyone who said STOP.",
		);
	};
	const save = async () => {
		const body = (words ?? "").trim();
		if (!body) return;
		const b = await face.check("Save these text-back words");
		if (!b.ok) return setNotice({ text: b.message, tone: "danger" });
		if (await apply("words", () => api.saveTextBackWords(body), "Saved. These are the words a text-back uses.")) setWords(null);
	};

	return (
		<Screen>
			<ScreenHeader title="Missed-call text-back" back subtitle="A text when a call is missed" />
			{notice ? <Notice text={notice.text} tone={notice.tone} testID="text-back-notice" /> : null}
			{r.loading ? (
				<LoadingView />
			) : !r.data ? (
				isOldComputer(r.error) ? (
					<EmptyView icon="cloud-offline-outline" title="Not on this computer yet" detail={LIVE_OLD_COMPUTER} />
				) : (
					<ErrorView error={r.error} onRetry={r.reload} />
				)
			) : (
				<ScrollView
					contentContainerStyle={{ padding: space.l, gap: space.m, paddingBottom: space.xxl }}
					refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.primary} />}
				>
					<Card>
						<View style={{ flexDirection: "row", alignItems: "center", gap: space.m }}>
							<View style={{ flex: 1 }}>
								<Txt variant="heading">Text back missed calls</Txt>
								<Txt variant="small" muted>
									When a caller hangs up before saying anything, or nobody answered.
								</Txt>
							</View>
							<Switch
								value={r.data.on}
								onValueChange={(on) => void apply("on", () => api.setTextBack({ on }), on ? "Turned on." : "Turned off. No text-back goes.")}
								disabled={busy === "on"}
								trackColor={{ true: t.primary, false: t.border }}
								thumbColor={t.thumb}
								{...webThumb(t)}
								accessibilityLabel={`Text back missed calls, ${r.data.on ? "on" : "off"}`}
								testID="text-back-switch"
							/>
						</View>
						<Chips
							label="How they go"
							options={[
								{ value: "owner_approves_each", label: SENDING_WORDS.owner_approves_each },
								{ value: "automatic", label: SENDING_WORDS.automatic },
							]}
							value={r.data.sending}
							onChange={(v) => void choose(v)}
							testID="text-back-sending"
						/>
						{r.data.waiting > 0 ? (
							<Txt testID="text-back-waiting">
								{r.data.waiting === 1 ? "1 text-back waits for you in Approve." : `${r.data.waiting} text-backs wait for you in Approve.`}
							</Txt>
						) : null}
					</Card>
					{r.data.blockers.length > 0 ? (
						<Card tone="accent">
							<Txt variant="heading">Nothing goes yet</Txt>
							{r.data.blockers.map((b) => (
								<Txt key={b.code} testID={`text-back-blocker-${b.code}`}>
									{b.words}
								</Txt>
							))}
						</Card>
					) : null}
					<Card>
						<Txt variant="heading">The words</Txt>
						<Field
							label="What the text says"
							value={words ?? r.data.words?.body ?? r.data.starter}
							onChangeText={setWords}
							multiline
							maxLength={480}
							testID="text-back-words"
						/>
						<Txt variant="small" muted>
							Keep {"{{business_name}}"} so they know who it is, and STOP so they can opt out.{" "}
							{r.data.words ? `Saved words, version ${r.data.words.version}.` : "Not saved yet: these are suggested words."}
						</Txt>
						<Button
							label="Save the words"
							icon="checkmark"
							onPress={() => void save()}
							busy={busy === "words"}
							disabled={(words ?? r.data.words?.body ?? r.data.starter).trim() === (r.data.words?.body ?? "")}
							testID="text-back-save"
						/>
					</Card>
					<Txt variant="small" muted>
						{r.data.quiet_hours ? `Never between ${r.data.quiet_hours.start} and ${r.data.quiet_hours.end}. ` : ""}
						{r.data.wait_minutes !== null ? `Sent ${r.data.wait_minutes} minutes after the missed call. ` : ""}
						At most one text per missed call; never to anyone who replied STOP.
					</Txt>
				</ScrollView>
			)}
			<ConfirmSheet
				visible={askAuto}
				title="Send text-backs by themselves?"
				detail="Each missed call gets your saved words without asking you, outside quiet hours and never to anyone who replied STOP."
				confirmLabel="Send by themselves"
				onCancel={() => setAskAuto(false)}
				onConfirm={() => {
					setAskAuto(false);
					afterSheet(() => void goAutomatic());
				}}
			/>
			{face.sheet}
		</Screen>
	);
}
