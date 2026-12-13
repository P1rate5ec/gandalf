import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, type ScrollViewInstance, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { isApiError } from "../api/client";
import type { AskState, AskTask } from "../api/types";
import { redactCards } from "../lib/format";
import { useSession } from "../session/SessionContext";
import { Button, ConfirmSheet, Icon, Screen, ScreenHeader, Txt } from "../ui/components";
import { radius, space, TAP, useTheme } from "../ui/theme";

export const ASK_POLL_MS = 1_000;
const ACTIVE: AskState[] = ["running"];

type Msg = { id: string; who: "me" | "gandalf" | "system"; text: string; state?: AskState };

const SUGGESTIONS = ["Who owes me money?", "What's on tomorrow?", "Any new leads this week?"];

export const VOICE_NOTE = "Voice arrives in the next update. For now, type your question.";

export default function AskScreen({ pollMs = ASK_POLL_MS }: { pollMs?: number }) {
	const t = useTheme();
	const router = useRouter();
	const params = useLocalSearchParams<{ voice?: string }>();
	const { api } = useSession();
	const [text, setText] = useState("");
	const [msgs, setMsgs] = useState<Msg[]>([]);
	const [task, setTask] = useState<AskTask | null>(null);
	const [conversationId, setConversationId] = useState<string | undefined>(undefined);
	const [sending, setSending] = useState(false);
	const [voiceNote, setVoiceNote] = useState(params.voice === "1");
	const [confirmStop, setConfirmStop] = useState(false);
	const [stoppingAll, setStoppingAll] = useState(false);
	const scroll = useRef<ScrollViewInstance>(null);
	const finished = useRef<Set<string>>(new Set());

	useEffect(() => {
		if (params.voice === "1") setVoiceNote(true);
	}, [params.voice]);

	const push = useCallback((m: Msg) => setMsgs((prev) => [...prev, m]), []);

	const settle = useCallback(
		(tk: AskTask) => {
			if (finished.current.has(tk.task_id)) return;
			if (ACTIVE.includes(tk.state)) return;
			finished.current.add(tk.task_id);
			const words: Record<AskState, string> = {
				running: "",
				done: tk.reply ?? "Done.",
				waiting_owner: tk.reply ?? "Gandalf has a question for you.",
				waiting_approval: "This needs your OK first. It's waiting in Approve.",
				failed: tk.reply ?? "Gandalf couldn't finish that. Nothing was changed.",
				stopped: "Stopped. Nothing more will be done.",
			};
			push({ id: `r_${tk.task_id}`, who: tk.state === "done" || tk.state === "waiting_owner" ? "gandalf" : "system", text: words[tk.state], state: tk.state });
		},
		[push],
	);

	// Poll the running task.
	useEffect(() => {
		if (!task || !ACTIVE.includes(task.state)) return;
		let alive = true;
		const id = setInterval(async () => {
			try {
				const next = await api.askTask(task.task_id);
				if (!alive) return;
				setTask(next);
				settle(next);
			} catch (e) {
				if (!alive || (isApiError(e) && e.kind === "unpaired")) return;
				if (isApiError(e) && e.kind === "offline") return; // try again on the next beat
				setTask((prev) => (prev ? { ...prev, state: "failed" } : prev));
				push({ id: `err_${task.task_id}`, who: "system", text: "Lost track of that question. Ask again." });
				finished.current.add(task.task_id);
			}
		}, pollMs);
		return () => {
			alive = false;
			clearInterval(id);
		};
	}, [api, task, pollMs, settle, push]);

	useEffect(() => {
		setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 50);
	}, [msgs, task?.steps.length]);

	const send = async (raw: string) => {
		const q = raw.trim();
		if (!q || sending) return;
		setSending(true);
		setText("");
		push({ id: `q_${Date.now()}`, who: "me", text: q });
		try {
			const r = await api.ask(q, conversationId);
			setConversationId(r.conversation_id);
			setTask({ task_id: r.task_id, conversation_id: r.conversation_id, state: "running", reply: null, steps: [] });
		} catch (e) {
			const offline = isApiError(e) && e.kind === "offline";
			push({ id: `e_${Date.now()}`, who: "system", text: offline ? "Can't reach your computer. Your question wasn't sent." : "That didn't go through. Try again." });
			setText(q);
		} finally {
			setSending(false);
		}
	};

	const stop = async () => {
		if (!task) return;
		try {
			const r = await api.stopAsk(task.task_id);
			if (r.stopped) {
				const next = { ...task, state: "stopped" as const };
				setTask(next);
				settle(next);
			}
		} catch {
			push({ id: `se_${Date.now()}`, who: "system", text: "Couldn't reach the computer to stop it. Try again or use Stop everything." });
		}
	};

	const stopEverything = async () => {
		setStoppingAll(true);
		try {
			await api.stopEverything();
			if (task && ACTIVE.includes(task.state)) {
				const next = { ...task, state: "stopped" as const };
				setTask(next);
				settle(next);
			}
			push({ id: `sa_${Date.now()}`, who: "system", text: "Everything stopped. Gandalf has let go of the computer and ended running tasks." });
		} catch {
			push({ id: `sae_${Date.now()}`, who: "system", text: "Couldn't reach the computer. Nothing was stopped. Try again." });
		} finally {
			setStoppingAll(false);
			setConfirmStop(false);
		}
	};

	const running = !!task && ACTIVE.includes(task.state);

	return (
		<Screen>
			<ScreenHeader
				title="Ask Gandalf"
				right={
					<Pressable
						onPress={() => setConfirmStop(true)}
						accessibilityRole="button"
						accessibilityLabel="Stop everything"
						accessibilityHint="Asks before ending computer control and all running tasks"
						style={[styles.stopAll, { borderColor: t.danger }]}
						testID="stop-everything"
					>
						<Icon name="hand-left" size={18} color={t.danger} />
						<Txt variant="small" color={t.danger} style={{ fontWeight: "700" }}>
							Stop all
						</Txt>
					</Pressable>
				}
			/>
			<KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
				<ScrollView ref={scroll} contentContainerStyle={{ padding: space.l, gap: space.m, flexGrow: 1 }} keyboardShouldPersistTaps="handled">
					{msgs.length === 0 && !running ? (
						<View style={{ gap: space.m, paddingTop: space.l }}>
							<Txt variant="heading">Ask anything about the business.</Txt>
							<Txt muted>Gandalf looks it up on your computer. It asks you before it sends, spends or deletes anything.</Txt>
							{SUGGESTIONS.map((s) => (
								<Pressable
									key={s}
									onPress={() => void send(s)}
									accessibilityRole="button"
									accessibilityLabel={`Ask: ${s}`}
									style={({ pressed }) => [styles.suggestion, { borderColor: t.border, backgroundColor: pressed ? t.cardAlt : t.card }]}
								>
									<Icon name="sparkles-outline" size={18} color={t.primary} />
									<Txt>{s}</Txt>
								</Pressable>
							))}
						</View>
					) : null}
					{msgs.map((m) => (
						<View key={m.id} style={{ alignItems: m.who === "me" ? "flex-end" : "flex-start" }}>
							<View
								accessible
								accessibilityLabel={`${m.who === "me" ? "You" : m.who === "gandalf" ? "Gandalf" : "Note"}: ${m.text}`}
								style={[
									styles.msg,
									m.who === "me"
										? { backgroundColor: t.bubbleOut }
										: m.who === "gandalf"
											? { backgroundColor: t.card, borderColor: t.border, borderWidth: StyleSheet.hairlineWidth }
											: { backgroundColor: t.cardAlt },
								]}
							>
								<Txt color={m.who === "me" ? t.onBubbleOut : m.who === "system" ? t.muted : t.text}>{redactCards(m.text)}</Txt>
								{m.state === "waiting_approval" ? <Button label="Open Approve" kind="secondary" onPress={() => router.push("/approve" as never)} /> : null}
							</View>
						</View>
					))}
					{running && task ? (
						<View style={[styles.working, { backgroundColor: t.card, borderColor: t.border }]} testID="ask-steps">
							<View style={{ flexDirection: "row", alignItems: "center", gap: space.s }}>
								<ActivityIndicator color={t.primary} />
								<Txt variant="heading" style={{ flex: 1 }}>
									Working on it…
								</Txt>
								<Button label="Stop" kind="secondary" icon="stop" onPress={() => void stop()} style={{ minHeight: 44 }} testID="ask-stop" />
							</View>
							{task.steps.map((s, i) => (
								<View key={`${s.at}_${i}`} style={{ flexDirection: "row", gap: space.s, alignItems: "center" }}>
									<Icon name="checkmark-circle" size={18} color={t.good} />
									<Txt variant="small" muted>
										{s.text}
									</Txt>
								</View>
							))}
						</View>
					) : null}
				</ScrollView>
				{voiceNote ? (
					<View style={[styles.voiceNote, { backgroundColor: t.accentSoft }]} accessibilityRole="alert" testID="voice-note">
						<Icon name="mic-off-outline" size={20} color={t.scheme === "dark" ? t.accent : "#6B4A00"} />
						<Txt variant="small" style={{ flex: 1 }}>
							{VOICE_NOTE}
						</Txt>
						<Pressable onPress={() => setVoiceNote(false)} accessibilityRole="button" accessibilityLabel="Close note" hitSlop={12}>
							<Icon name="close" size={20} color={t.muted} />
						</Pressable>
					</View>
				) : null}
				<View style={[styles.composer, { borderTopColor: t.border, backgroundColor: t.bg }]}>
					<TextInput
						value={text}
						onChangeText={setText}
						placeholder="Ask Gandalf…"
						placeholderTextColor={t.muted}
						style={[styles.input, { color: t.text, backgroundColor: t.card, borderColor: t.border }]}
						multiline
						numberOfLines={1}
						accessibilityLabel="Your question"
						onSubmitEditing={() => void send(text)}
						submitBehavior="submit"
						returnKeyType="send"
						testID="ask-input"
					/>
					<Pressable
						onPress={() => setVoiceNote(true)}
						accessibilityRole="button"
						accessibilityLabel="Voice"
						accessibilityHint="Voice isn't available yet"
						style={[styles.round, { backgroundColor: t.cardAlt }]}
						testID="ask-voice"
					>
						<Icon name="mic" size={22} color={t.primary} />
					</Pressable>
					<Pressable
						onPress={() => void send(text)}
						disabled={!text.trim() || sending}
						accessibilityRole="button"
						accessibilityLabel="Send"
						accessibilityState={{ disabled: !text.trim() || sending }}
						style={[styles.round, { backgroundColor: t.primary, opacity: !text.trim() || sending ? 0.45 : 1 }]}
						testID="ask-send"
					>
						<Icon name="arrow-up" size={24} color={t.onPrimary} />
					</Pressable>
				</View>
			</KeyboardAvoidingView>
			<ConfirmSheet
				visible={confirmStop}
				title="Stop everything?"
				detail="Gandalf lets go of the computer and ends every running task right away. Things already sent stay sent. You can ask again after."
				confirmLabel="Stop everything"
				danger
				busy={stoppingAll}
				onCancel={() => setConfirmStop(false)}
				onConfirm={() => void stopEverything()}
			/>
		</Screen>
	);
}

const styles = StyleSheet.create({
	stopAll: { flexDirection: "row", alignItems: "center", gap: 6, borderWidth: 1.5, borderRadius: radius.pill, paddingHorizontal: space.m, minHeight: 44 },
	suggestion: { flexDirection: "row", gap: space.s, alignItems: "center", borderWidth: 1, borderRadius: radius.m, padding: space.m, minHeight: TAP },
	msg: { maxWidth: "88%", borderRadius: radius.m, padding: space.m, gap: space.s },
	working: { borderRadius: radius.m, padding: space.m, gap: space.s, borderWidth: StyleSheet.hairlineWidth },
	composer: { flexDirection: "row", alignItems: "flex-end", gap: space.s, padding: space.s, paddingHorizontal: space.m, borderTopWidth: StyleSheet.hairlineWidth },
	input: { flex: 1, minHeight: TAP - 4, maxHeight: 140, borderRadius: radius.l, borderWidth: 1, paddingHorizontal: space.l, paddingTop: 13, paddingBottom: 13, fontSize: 17 },
	round: { width: TAP - 4, height: TAP - 4, borderRadius: radius.pill, alignItems: "center", justifyContent: "center" },
	voiceNote: { flexDirection: "row", alignItems: "center", gap: space.s, marginHorizontal: space.m, marginBottom: space.s, padding: space.m, borderRadius: radius.s },
});
