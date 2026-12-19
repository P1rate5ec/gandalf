import { useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { isApiError } from "../api/client";
import {
	CHANNEL_WORDS,
	LIVE_CALL_POLL_MS,
	LIVE_LINE_MAX,
	LIVE_OLD_COMPUTER,
	type LiveCallView,
	type LiveTurn,
	REQUEST_STATE_WORDS,
	REQUEST_WORDS,
} from "../api/livecalls";
import { useBusinessTz } from "../hooks/useBusinessTz";
import type { BiometricResult } from "../lib/biometric";
import { formatWhen, redactCards } from "../lib/format";
import { afterSheet, useFaceId } from "../lib/guard";
import { refusalWords } from "../lib/refusals";
import { useSession } from "../session/SessionContext";
import { Button, Card, ConfirmSheet, EmptyView, ErrorView, Field, LoadingView, Notice, Pill, Screen, ScreenHeader, SectionTitle, Txt } from "../ui/components";
import { radius, space, useTheme } from "../ui/theme";
import { isOldComputer, whoIsOn } from "./LiveScreen";

type Act = "callback" | "take_over" | "hand_back";

const ACT_SHEET: Record<Act, { title: string; detail: string; confirm: string }> = {
	callback: {
		title: "Call them back yourself?",
		detail: "The receptionist tells them someone from the team will call shortly, says goodbye and ends the call. A callback task is made for you.",
		confirm: "I'll call them back",
	},
	take_over: {
		title: "Take this chat over?",
		detail: "The receptionist tells them someone from the team has joined and stops answering. Your lines go to the chat as you send them.",
		confirm: "Take it over",
	},
	hand_back: {
		title: "Hand the chat back?",
		detail: "The receptionist answers them again from here.",
		confirm: "Hand it back",
	},
};

/** The computer's own words for a refusal of the owner's word; the phone's for anything else. */
export function liveRefusal(e: unknown): string {
	return isApiError(e) && e.kind === "server" && e.message ? e.message : refusalWords(e);
}

/** New turns added after the ones already shown, none twice. */
export function mergeTurns(shown: LiveTurn[], fresh: LiveTurn[]): LiveTurn[] {
	const last = shown.at(-1)?.seq ?? 0;
	return [...shown, ...fresh.filter((x) => x.seq > last)];
}

/**
 * One live call or chat (D-165): its words as they come, what the caller seems to want, and the
 * owner's word into it. Face ID is asked before the first thing the owner sends into a call.
 * The computer queues it; the receptionist carries it out at the call's next turn.
 */
export default function LiveCallScreen({ confirm, pollMs = LIVE_CALL_POLL_MS }: { confirm?: (p: string) => Promise<BiometricResult>; pollMs?: number }) {
	const { id: rawId } = useLocalSearchParams<{ id: string }>();
	const id = String(rawId ?? "");
	const t = useTheme();
	const tz = useBusinessTz();
	const { api, me } = useSession();
	const face = useFaceId(confirm);
	const [view, setView] = useState<LiveCallView | null>(null);
	const [turns, setTurns] = useState<LiveTurn[]>([]);
	const [error, setError] = useState<unknown>(null);
	const [line, setLine] = useState("");
	const [busy, setBusy] = useState<string | null>(null);
	const [asking, setAsking] = useState<Act | null>(null);
	const [notice, setNotice] = useState<{ text: string; tone: "good" | "danger" } | null>(null);
	const seen = useRef(0);
	const confirmed = useRef(false);
	const alive = useRef(true);

	const poll = useCallback(async () => {
		try {
			const v = await api.liveCall(id, seen.current);
			if (!alive.current) return;
			seen.current = v.last_seq;
			setTurns((prev) => mergeTurns(prev, v.turns));
			setView(v);
			setError(null);
			return v.live;
		} catch (e) {
			if (!alive.current) return;
			if (!(isApiError(e) && e.kind === "unpaired")) setError(e);
			return undefined;
		}
	}, [api, id]);

	useFocusEffect(
		useCallback(() => {
			alive.current = true;
			let timer: ReturnType<typeof setTimeout> | undefined;
			const tick = async () => {
				const live = await poll();
				// An ended call is not asked again; an unreachable computer is, more slowly.
				if (alive.current && live !== false) timer = setTimeout(() => void tick(), live === undefined ? pollMs * 3 : pollMs);
			};
			void tick();
			return () => {
				alive.current = false;
				if (timer) clearTimeout(timer);
			};
		}, [poll, pollMs]),
	);

	/** Face ID once per call, before the owner's first word into it. */
	const guard = async (prompt: string): Promise<boolean> => {
		if (confirmed.current) return true;
		const b = await face.check(prompt);
		if (!b.ok) {
			setNotice({ text: b.message, tone: "danger" });
			return false;
		}
		confirmed.current = true;
		return true;
	};

	const sendLine = async () => {
		const text = line.trim();
		if (!text) return;
		setNotice(null);
		if (!(await guard("Send a line into this call"))) return;
		setBusy("say");
		try {
			await api.liveSay(id, text);
			setLine("");
			setNotice({
				text: view?.channel === "call" ? "Sent. The receptionist says it when the caller next stops talking." : "Sent. It shows in the chat in a few seconds.",
				tone: "good",
			});
			void poll();
		} catch (e) {
			setNotice({ text: liveRefusal(e), tone: "danger" });
		} finally {
			setBusy(null);
		}
	};

	const act = async (what: Act) => {
		setNotice(null);
		if (!(await guard(ACT_SHEET[what].title))) return;
		setBusy(what);
		try {
			if (what === "callback") await api.liveCallback(id);
			else if (what === "take_over") await api.liveTakeOver(id);
			else await api.liveHandBack(id);
			setNotice({
				text:
					what === "callback"
						? "Done. The receptionist is wrapping up; a callback task is in Tasks."
						: what === "take_over"
							? "Asked. You hold the chat once the receptionist tells them."
							: "Handed back.",
				tone: "good",
			});
			void poll();
		} catch (e) {
			setNotice({ text: liveRefusal(e), tone: "danger" });
		} finally {
			setBusy(null);
		}
	};

	const name = view ? whoIsOn(view) : "Live call";
	return (
		<Screen>
			<ScreenHeader title={name} back subtitle={view ? `${CHANNEL_WORDS[view.channel]}${view.live ? ", in progress" : ", ended"}` : undefined} />
			{notice ? <Notice text={notice.text} tone={notice.tone} testID="live-notice" /> : null}
			{view === null && error === null ? (
				<LoadingView />
			) : view === null ? (
				isOldComputer(error) && !(isApiError(error) && error.code === "not_found") ? (
					<EmptyView icon="cloud-offline-outline" title="Not on this computer yet" detail={LIVE_OLD_COMPUTER} />
				) : (
					<ErrorView error={error} onRetry={async () => void (await poll())} />
				)
			) : (
				<ScrollView contentContainerStyle={{ padding: space.l, gap: space.m, paddingBottom: space.xxl }}>
					<View style={{ flexDirection: "row", gap: space.s, flexWrap: "wrap" }}>
						{view.urgent ? <Pill label="Urgent" tone="danger" /> : null}
						{view.simulated || me?.simulation ? <Pill label="Simulated" tone="sim" /> : null}
						{view.taken_over ? <Pill label="You hold this chat" tone="accent" /> : null}
						{!view.live ? <Pill label="Ended" /> : null}
					</View>
					<Card>
						<Txt variant="heading">What they seem to want</Txt>
						{view.intent_lines.length === 0 ? <Txt>Not clear yet.</Txt> : view.intent_lines.map((l) => <Txt key={l}>{l}</Txt>)}
					</Card>
					{view.live ? (
						<Card>
							<Field
								label={view.channel === "call" ? "A line for the receptionist to say" : "A line for the chat"}
								value={line}
								onChangeText={setLine}
								maxLength={LIVE_LINE_MAX}
								multiline
								testID="live-line"
								editable={view.can.say}
							/>
							<Txt variant="small" muted>
								Text only, up to {LIVE_LINE_MAX} characters. No prices or figures: send those in a quote.
							</Txt>
							<Button
								label="Send the line"
								icon="send-outline"
								onPress={() => void sendLine()}
								disabled={!view.can.say || !line.trim()}
								busy={busy === "say"}
								testID="live-say"
							/>
							{view.can.callback ? (
								<Button
									label="I'll call them back now"
									kind="secondary"
									icon="call-outline"
									onPress={() => setAsking("callback")}
									busy={busy === "callback"}
									testID="live-callback"
								/>
							) : null}
							{view.can.take_over ? (
								<Button
									label="Take the chat over"
									kind="secondary"
									icon="hand-left-outline"
									onPress={() => setAsking("take_over")}
									busy={busy === "take_over"}
									testID="live-take-over"
								/>
							) : null}
							{view.can.hand_back ? (
								<Button
									label="Hand back to the receptionist"
									kind="secondary"
									icon="return-down-back-outline"
									onPress={() => setAsking("hand_back")}
									busy={busy === "hand_back"}
									testID="live-hand-back"
								/>
							) : null}
						</Card>
					) : (
						<Notice text="This has ended. Nothing more can be sent into it." tone="plain" testID="live-ended" />
					)}
					{view.requests.length > 0 ? (
						<>
							<SectionTitle>What you sent</SectionTitle>
							{view.requests.map((r) => (
								<Card key={r.id}>
									<Txt variant="heading">
										{REQUEST_WORDS[r.kind]}
										{r.text ? `: ${redactCards(r.text)}` : ""}
									</Txt>
									<View style={{ flexDirection: "row", gap: space.s, alignItems: "center", flexWrap: "wrap" }}>
										<Pill
											label={REQUEST_STATE_WORDS[r.state]}
											tone={r.state === "said" ? "good" : r.state === "refused" ? "danger" : r.state === "waiting" ? "accent" : "plain"}
										/>
										{r.reason_words ? <Txt variant="small">{r.reason_words}</Txt> : null}
									</View>
								</Card>
							))}
						</>
					) : null}
					<SectionTitle>Words so far</SectionTitle>
					{turns.length === 0 ? (
						<Txt muted>Nothing has been said yet.</Txt>
					) : (
						turns.map((x) => (
							<View
								key={x.seq}
								accessible
								accessibilityLabel={`${x.role === "caller" ? "Caller" : "Receptionist"}: ${x.text}`}
								style={[
									styles.turn,
									{
										alignSelf: x.role === "caller" ? "flex-start" : "flex-end",
										backgroundColor: x.role === "caller" ? t.bubbleIn : t.card,
										borderColor: t.border,
									},
								]}
								testID={`live-turn-${x.seq}`}
							>
								<Txt variant="tiny" muted>
									{x.role === "caller" ? "Caller" : "Receptionist"} · {formatWhen(x.at, tz)}
								</Txt>
								<Txt>{redactCards(x.text)}</Txt>
							</View>
						))
					)}
				</ScrollView>
			)}
			<ConfirmSheet
				visible={asking !== null}
				title={asking ? ACT_SHEET[asking].title : ""}
				detail={asking ? ACT_SHEET[asking].detail : ""}
				confirmLabel={asking ? ACT_SHEET[asking].confirm : ""}
				onCancel={() => setAsking(null)}
				onConfirm={() => {
					const x = asking;
					setAsking(null);
					if (x) afterSheet(() => void act(x));
				}}
			/>
			{face.sheet}
		</Screen>
	);
}

const styles = StyleSheet.create({
	turn: { maxWidth: "88%", borderRadius: radius.m, padding: space.m, borderWidth: 1, gap: 4 },
});
