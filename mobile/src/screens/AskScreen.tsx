import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, type ScrollViewInstance, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { isApiError } from "../api/client";
import type { AskState, AskTask, StopResult } from "../api/types";
import { containsCardNumber, redactCards } from "../lib/format";
import { refusalWords } from "../lib/refusals";
import { useResource } from "../hooks/useResource";
import { speak } from "../lib/speak";
import { soundsLikeApproval } from "../lib/voice";
import { loadPrefs } from "../session/prefs";
import { useSession } from "../session/SessionContext";
import { HoldToTalk, type TalkState } from "./parts/HoldToTalk";
import { Button, Card, ConfirmSheet, Field, Icon, Pill, Screen, ScreenHeader, Txt } from "../ui/components";
import { radius, space, TAP, useTheme } from "../ui/theme";

export const ASK_POLL_MS = 1_000;
const ACTIVE: AskState[] = ["running"];
/** Still live on the computer: keep polling, so an answer or an approval lets it carry on here. */
const LIVE: AskState[] = ["running", "waiting_owner", "waiting_approval"];

type Msg = { id: string; who: "me" | "gandalf" | "system"; text: string; state?: AskState };

const SUGGESTIONS = ["Who owes me money?", "What's on tomorrow?", "Any new leads this week?"];

/** A tap on the mic, not a hold (lane pushvoice). */
export const VOICE_NOTE = "Hold the mic while you talk, then let go. You'll see the words before anything is sent.";

/** Shown with words heard, before the owner sends them. */
export const HEARD_NOTE = "Check what Gandalf heard. Change it if you need to, then send.";
/** Shown when the words heard sound like a yes: saying it approves nothing. */
export const NO_SPOKEN_APPROVAL = "Saying yes here doesn't approve anything. Approvals are tapped in Approve, with Face ID.";

/** What the assistant is waiting to hear from the owner (contract v2, `GET /ask/questions`). */
export function AssistantQuestions() {
	const t = useTheme();
	const { api } = useSession();
	const r = useResource((x) => x.askQuestions());
	const [answers, setAnswers] = useState<Record<string, string>>({});
	const [busy, setBusy] = useState<string | null>(null);
	const [said, setSaid] = useState<Record<string, { text: string; ok: boolean }>>({});
	const list = r.data?.questions ?? [];
	if (list.length === 0 && Object.keys(said).length === 0) return null;

	const reply = async (id: string) => {
		const text = (answers[id] ?? "").trim();
		if (!text) return;
		setBusy(id);
		try {
			await api.answerAskQuestion(id, text);
			setSaid((p) => ({ ...p, [id]: { text: "Answered. Gandalf carries on.", ok: true } }));
			r.setData((prev) => (prev ? { questions: prev.questions.filter((q) => q.id !== id) } : prev));
		} catch (e) {
			setSaid((p) => ({ ...p, [id]: { text: refusalWords(e), ok: false } }));
		} finally {
			setBusy(null);
		}
	};

	return (
		<View style={{ gap: space.s }} testID="assistant-questions">
			{Object.entries(said)
				.filter(([, v]) => v.ok)
				.map(([id, v]) => (
					<Txt key={id} color={t.good} testID="question-answered">
						{v.text}
					</Txt>
				))}
			{list.map((q) => {
				const text = answers[q.id] ?? "";
				const card = containsCardNumber(text);
				return (
					<Card key={q.id} tone="accent">
						<View style={{ flexDirection: "row", gap: space.s, alignItems: "center" }}>
							<Icon name="help-circle" size={20} color={t.scheme === "dark" ? t.accent : "#7A5300"} />
							<Pill label={`${q.from} asks`} tone="accent" />
						</View>
						<Txt variant="heading">{redactCards(q.question)}</Txt>
						<Field label="Your answer" value={text} onChangeText={(v) => setAnswers((p) => ({ ...p, [q.id]: v }))} multiline maxLength={4000} testID={`answer-${q.id}`} />
						{card ? <Txt color={t.danger}>A card number is never given to the assistant.</Txt> : null}
						{said[q.id] && !said[q.id]!.ok ? <Txt color={t.danger}>{said[q.id]!.text}</Txt> : null}
						<Button label="Answer" icon="send" onPress={() => void reply(q.id)} busy={busy === q.id} disabled={!text.trim() || card} testID={`answer-send-${q.id}`} />
					</Card>
				);
			})}
		</View>
	);
}

/**
 * What Stop everything did, in plain words. "N stopped, M will stop shortly": tasks run by the
 * computer's other process stop at its next beat (FL-160). The first build answered only
 * `{ stopped: true }`, which says nothing about counts.
 */
export function stopWords(r: StopResult): string {
	const here = typeof r.stopped_here === "number" ? r.stopped_here : typeof r.stopped === "number" ? r.stopped : null;
	const later = typeof r.pending_elsewhere === "number" ? r.pending_elsewhere : 0;
	if (here === null) {
		return later > 0
			? `Gandalf has let go of the computer. ${later} running ${later === 1 ? "task" : "tasks"} will stop shortly.`
			: "Gandalf has let go of the computer and asked every running task to end.";
	}
	if (here === 0 && later === 0) return "Nothing was running. Gandalf has let go of the computer.";
	return `${here} stopped${later > 0 ? `, ${later} will stop shortly` : ""}. Gandalf has let go of the computer.`;
}

export default function AskScreen({ pollMs = ASK_POLL_MS }: { pollMs?: number }) {
	const t = useTheme();
	const router = useRouter();
	const params = useLocalSearchParams<{ voice?: string; heard?: string; task?: string }>();
	const { api } = useSession();
	const [text, setText] = useState("");
	const [msgs, setMsgs] = useState<Msg[]>([]);
	const [task, setTask] = useState<AskTask | null>(null);
	const [conversationId, setConversationId] = useState<string | undefined>(undefined);
	const [sending, setSending] = useState(false);
	const [voiceNote, setVoiceNote] = useState<string | null>(params.voice === "1" ? VOICE_NOTE : null);
	/** Words heard and put in the box, not yet sent: the owner checks them first. */
	const [heard, setHeard] = useState<string | null>(null);
	const [talk, setTalk] = useState<{ state: TalkState; seconds: number }>({ state: "idle", seconds: 0 });
	const [speakAnswers, setSpeakAnswers] = useState(false);
	/** Tasks asked by voice: their answer may be read aloud. */
	const byVoice = useRef<Set<string>>(new Set());
	const [confirmStop, setConfirmStop] = useState(false);
	const [stoppingAll, setStoppingAll] = useState(false);
	const scroll = useRef<ScrollViewInstance>(null);
	const finished = useRef<Set<string>>(new Set());

	useEffect(() => {
		if (params.voice === "1") setVoiceNote(VOICE_NOTE);
	}, [params.voice]);

	useEffect(() => {
		let alive = true;
		void loadPrefs().then((p) => alive && setSpeakAnswers(p.speakAnswers));
		return () => {
			alive = false;
		};
	}, []);

	const putHeard = useCallback((words: string) => {
		setVoiceNote(null);
		setText(words);
		setHeard(words);
	}, []);

	// Words heard on Today come here to be checked, never sent on their own.
	useEffect(() => {
		if (typeof params.heard === "string" && params.heard.trim()) putHeard(params.heard.trim().slice(0, 8000));
	}, [params.heard, putHeard]);

	const push = useCallback((m: Msg) => setMsgs((prev) => [...prev, m]), []);

	// A tapped alert "Your answer is ready" opens the answer it names.
	useEffect(() => {
		const id = params.task;
		if (typeof id !== "string" || !/^[A-Za-z0-9-]{1,80}$/.test(id)) return;
		let alive = true;
		api
			.askTask(id)
			.then((tk) => {
				if (!alive) return;
				finished.current.add(`${tk.task_id}:running`);
				setConversationId(tk.conversation_id ?? undefined);
				setTask(tk);
			})
			.catch(() => {
				if (alive) push({ id: `pt_${id}`, who: "system", text: "That answer isn't on the computer any more." });
			});
		return () => {
			alive = false;
		};
	}, [api, params.task, push]);

	const settle = useCallback(
		(tk: AskTask) => {
			const key = `${tk.task_id}:${tk.state}`;
			if (finished.current.has(tk.task_id) || finished.current.has(key)) return;
			if (ACTIVE.includes(tk.state)) return;
			finished.current.add(key);
			const words: Record<AskState, string> = {
				running: "",
				done: tk.reply ?? "Done.",
				waiting_owner: tk.reply ?? "Gandalf has a question for you. Answer it at the top of this screen.",
				waiting_approval: "This needs your OK first. It's waiting in Approve.",
				failed: tk.reply ?? "Gandalf couldn't finish that. Nothing was changed.",
				stopped: "Stopped. Nothing more will be done.",
			};
			push({ id: `r_${key}`, who: tk.state === "done" || tk.state === "waiting_owner" ? "gandalf" : "system", text: words[tk.state], state: tk.state });
			if (tk.state === "done" && tk.reply && speakAnswers && byVoice.current.has(tk.task_id)) speak(api.voiceReplySource(tk.task_id));
		},
		[push, speakAnswers, api],
	);

	// Poll the running task.
	useEffect(() => {
		if (!task || !LIVE.includes(task.state)) return;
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

	// An answer opened from an alert that is already finished: show it once.
	useEffect(() => {
		if (task && !LIVE.includes(task.state)) settle(task);
	}, [task, settle]);

	useEffect(() => {
		setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 50);
	}, [msgs, task?.steps.length]);

	const send = async (raw: string) => {
		const q = raw.trim();
		if (!q || sending) return;
		setSending(true);
		setText("");
		const spoken = heard !== null;
		setHeard(null);
		push({ id: `q_${Date.now()}`, who: "me", text: q });
		try {
			const r = await api.ask(q, conversationId);
			if (spoken) byVoice.current.add(r.task_id);
			setConversationId(r.conversation_id ?? undefined);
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
			const res = await api.stopEverything();
			if (task && ACTIVE.includes(task.state)) {
				const next = { ...task, state: "stopped" as const };
				setTask(next);
				settle(next);
			}
			push({ id: `sa_${Date.now()}`, who: "system", text: stopWords(res) });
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
					<AssistantQuestions />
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
				{talk.state !== "idle" ? (
					<View style={[styles.voiceNote, { backgroundColor: talk.state === "recording" ? t.dangerSoft : t.cardAlt }]} accessibilityRole="alert" accessibilityLiveRegion="polite" testID="voice-live">
						{talk.state === "recording" ? <Icon name="radio-button-on" size={20} color={t.danger} /> : <ActivityIndicator color={t.primary} />}
						<Txt variant="small" style={{ flex: 1 }}>
							{talk.state === "recording" ? `Listening… ${talk.seconds}s of 60. Let go to stop.` : "Hearing what you said…"}
						</Txt>
					</View>
				) : heard !== null ? (
					<View style={[styles.voiceNote, { backgroundColor: t.primarySoft, alignItems: "flex-start" }]} accessibilityRole="alert" testID="voice-heard">
						<Icon name="mic-outline" size={20} color={t.primary} />
						<View style={{ flex: 1, gap: 4 }}>
							<Txt variant="small">{HEARD_NOTE}</Txt>
							{soundsLikeApproval(text) ? (
								<Txt variant="small" color={t.danger} testID="voice-no-approval">
									{NO_SPOKEN_APPROVAL}
								</Txt>
							) : null}
						</View>
						<Pressable
							onPress={() => {
								setHeard(null);
								setText("");
							}}
							accessibilityRole="button"
							accessibilityLabel="Discard what was heard"
							hitSlop={12}
							testID="voice-discard"
						>
							<Icon name="trash-outline" size={20} color={t.muted} />
						</Pressable>
					</View>
				) : voiceNote ? (
					<View style={[styles.voiceNote, { backgroundColor: t.accentSoft }]} accessibilityRole="alert" testID="voice-note">
						<Icon name="mic-outline" size={20} color={t.scheme === "dark" ? t.accent : "#6B4A00"} />
						<Txt variant="small" style={{ flex: 1 }}>
							{voiceNote}
						</Txt>
						<Pressable onPress={() => setVoiceNote(null)} accessibilityRole="button" accessibilityLabel="Close note" hitSlop={12}>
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
					<HoldToTalk
						onHeard={putHeard}
						onProblem={(m) => {
							setHeard(null);
							setVoiceNote(m);
						}}
						onTap={() => setVoiceNote(VOICE_NOTE)}
						onState={(state, seconds) => setTalk({ state, seconds })}
					/>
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
