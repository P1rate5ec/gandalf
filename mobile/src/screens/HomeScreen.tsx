import { useLocalSearchParams, useRouter } from "expo-router";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, RefreshControl, ScrollView, type ScrollViewInstance, StyleSheet, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { isApiError } from "../api/client";
import type { Approval, ApprovalAnswer, AskState, AskTask, StopResult } from "../api/types";
import { useResource } from "../hooks/useResource";
import { type BiometricResult, confirmWithBiometrics } from "../lib/biometric";
import { containsCardNumber, redactCards } from "../lib/format";
import { haptic } from "../lib/haptics";
import { placesFor } from "../lib/moreMenu";
import { refusalWords } from "../lib/refusals";
import { speak } from "../lib/speak";
import { soundsLikeApproval } from "../lib/voice";
import { answerMsg, type ChatMsg, chatOfTurns, newChatId, titleOf, useChats } from "../session/ChatContext";
import { loadPrefs } from "../session/prefs";
import { useSession } from "../session/SessionContext";
import { Button, Card, ConfirmSheet, Field, Icon, IconButton, Notice, Pill, Row, Screen, Sheet, SimulationBanner, Txt } from "../ui/components";
import { EdgeSwipe, useDrawer } from "../ui/Drawer";
import { radius, space, TAP, useTheme } from "../ui/theme";
import { CompactApproval, useApprovalDecider } from "./parts/ApprovalCard";
import { HoldToTalk, type TalkState } from "./parts/HoldToTalk";
import { BriefMessage, ChatMessage, type Chip, Hero, NeedCard, ResultLine, RunningSteps, StreamLabel, SuggestionChips, VoiceState } from "./parts/HomeParts";
import { JobNoteSheet } from "./parts/JobNoteSheet";
import { needsOf } from "./TodayScreen";

export const ASK_POLL_MS = 1_000;
const ACTIVE: AskState[] = ["running"];
/** Still live on the computer: keep polling, so an answer or an approval lets it carry on here. */
const LIVE: AskState[] = ["running", "waiting_owner", "waiting_approval"];

/** The chips above the composer and exactly what each one asks (D-170). */
export const CHIPS: Chip[] = [
	{ key: "check-day", label: "Check my day", ask: "What does my day look like?" },
	{ key: "needs-me", label: "What needs me", ask: "What needs me right now?" },
	{ key: "reply-leads", label: "Reply to new leads", ask: "Draft replies to my new leads for me to check." },
	{ key: "chase-invoices", label: "Chase invoices", ask: "Draft reminders for my late invoices for me to check." },
];

/** Behind the More chip. */
export const MORE_SUGGESTIONS = ["Who owes me money?", "What's on tomorrow?", "Any new leads this week?", "What did callers ask that you couldn't answer?"];

/** How many approvals and "needs you" cards the stream shows before pointing to their place. */
export const STREAM_APPROVALS = 2;
export const STREAM_NEEDS = 4;

/** A tap on the mic, not a hold (lane pushvoice). */
export const VOICE_NOTE = "Hold the mic while you talk, then let go. You'll see the words before anything is sent.";

/** Shown with words heard, before the owner sends them. */
export const HEARD_NOTE = "Check what Gandalf heard. Change it if you need to, then send.";
/** Shown when the words heard sound like a yes: saying it approves nothing. */
export const NO_SPOKEN_APPROVAL = "Saying yes here doesn't approve anything. Approvals are tapped in Approve, with Face ID.";

/** What the assistant is waiting to hear from the owner (contract v2, `GET /ask/questions`). */
export const AssistantQuestions = memo(function AssistantQuestions() {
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
					<Card key={q.id}>
						<View style={{ flexDirection: "row", gap: space.s, alignItems: "center" }}>
							<Icon name="help-circle" size={20} color={t.accentInk} />
							<Pill label={`${q.from} asks`} tone="accent" />
						</View>
						<Txt variant="heading">{redactCards(q.question)}</Txt>
						<Field
							label="Your answer"
							value={text}
							onChangeText={(v) => setAnswers((p) => ({ ...p, [q.id]: v }))}
							multiline
							maxLength={4000}
							testID={`answer-${q.id}`}
						/>
						{card ? <Txt color={t.danger}>A card number is never given to the assistant.</Txt> : null}
						{said[q.id] && !said[q.id]!.ok ? <Txt color={t.danger}>{said[q.id]!.text}</Txt> : null}
						<Button
							label="Answer"
							icon="send"
							onPress={() => void reply(q.id)}
							busy={busy === q.id}
							disabled={!text.trim() || card}
							testID={`answer-send-${q.id}`}
						/>
					</Card>
				);
			})}
		</View>
	);
});

/** One approval in the stream; renders again only when it or its busy state changes (D-172). */
const StreamApproval = memo(function StreamApproval({
	a,
	busy,
	onAnswer,
}: {
	a: Approval;
	busy: boolean;
	onAnswer: (a: Approval, answer: ApprovalAnswer) => void;
}) {
	return (
		<Card style={STREAM_CARD}>
			<View testID={`home-approval-${a.id}`}>
				<CompactApproval a={a} busy={busy} onAnswer={(ans) => onAnswer(a, ans)} />
			</View>
		</Card>
	);
});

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

type Props = {
	pollMs?: number;
	/** Opened as its own page (the `/ask` link from an alert or Today): a back button, no drawer. */
	standalone?: boolean;
	confirm?: (prompt: string) => Promise<BiometricResult>;
};

/**
 * Home (D-170): the conversation the app opens on. A calm greeting; the brief as Gandalf's first
 * message; what needs the owner as compact cards (approvals with the exact words and Approve /
 * Decline with Face ID, as on Approve); the chat, with Gandalf's steps as status lines that fold
 * into the answer; suggestion chips; and the composer pill (+, hold-to-talk, send, Stop).
 */
export default function HomeScreen({ pollMs = ASK_POLL_MS, standalone = false, confirm = confirmWithBiometrics }: Props) {
	const t = useTheme();
	const insets = useSafeAreaInsets();
	const router = useRouter();
	const drawer = useDrawer();
	const chats = useChats();
	const params = useLocalSearchParams<{ voice?: string; heard?: string; task?: string }>();
	const { api, versions } = useSession();
	const [chatId, setChatId] = useState(() => newChatId());
	const [text, setText] = useState("");
	const [msgs, setMsgs] = useState<ChatMsg[]>([]);
	const [task, setTask] = useState<AskTask | null>(null);
	const [conversationId, setConversationId] = useState<string | undefined>(undefined);
	const [sending, setSending] = useState(false);
	const [voiceNote, setVoiceNote] = useState<string | null>(params.voice === "1" ? VOICE_NOTE : null);
	/** Words heard and put in the box, not yet sent: the owner checks them first. */
	const [heard, setHeard] = useState<string | null>(null);
	const [talk, setTalk] = useState<{ state: TalkState; seconds: number; level: number | null }>({ state: "idle", seconds: 0, level: null });
	const talkControl = useRef<{ stop: () => void } | null>(null);
	const [speakAnswers, setSpeakAnswers] = useState(false);
	/** Tasks asked by voice: their answer may be read aloud. */
	const byVoice = useRef<Set<string>>(new Set());
	const [confirmStop, setConfirmStop] = useState(false);
	const [stoppingAll, setStoppingAll] = useState(false);
	const [plusOpen, setPlusOpen] = useState(false);
	const [moreOpen, setMoreOpen] = useState(false);
	const [noteOpen, setNoteOpen] = useState(false);
	/** What saving a job note from here came to (D-178). */
	const [noteSaved, setNoteSaved] = useState<string | null>(null);
	/** Bumped whenever the chat on screen changes, so a slower read of another chat is dropped. */
	const loadSeq = useRef(0);
	const scroll = useRef<ScrollViewInstance>(null);
	const finished = useRef<Set<string>>(new Set());

	const today = useResource((x) => x.today());
	const approvals = useResource((x) => x.approvals());
	const decider = useApprovalDecider({
		confirm,
		onGone: (id) => approvals.setData((prev) => (prev ? { ...prev, approvals: prev.approvals.filter((x) => x.id !== id) } : prev)),
		onStale: () => void approvals.refresh(),
	});

	// Stable callbacks for the memoised stream (D-172): typing renders the composer, not the chat.
	const go = useCallback((href: string) => router.push(href as never), [router]);
	const openApprovals = useCallback(() => go("/approve"), [go]);
	const openToday = useCallback(() => go("/today"), [go]);
	const deciderRef = useRef(decider);
	deciderRef.current = decider;
	const answerApproval = useCallback((a: Approval, ans: ApprovalAnswer) => void deciderRef.current.run(a, ans), []);
	const refreshAll = useCallback(() => {
		void today.refresh();
		void approvals.refresh();
	}, [today.refresh, approvals.refresh]);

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

	const push = useCallback((m: ChatMsg) => setMsgs((prev) => [...prev, m]), []);

	// Keep this chat's words for the drawer's Recent list (in memory; the list itself comes from the computer, D-177).
	const save = chats.save;
	useEffect(() => {
		save({ id: chatId, title: titleOf(msgs), conversationId, msgs });
	}, [save, chatId, msgs, conversationId]);

	const reset = useCallback((load?: { id: string; msgs: ChatMsg[]; conversationId?: string }) => {
		loadSeq.current += 1;
		finished.current = new Set();
		setTask(null);
		setText("");
		setHeard(null);
		setVoiceNote(null);
		setChatId(load?.id ?? newChatId());
		setMsgs(load?.msgs ?? []);
		setConversationId(load?.conversationId);
	}, []);

	// The drawer asked for a new chat or a recent one.
	const seenSeq = useRef(chats.openSeq);
	useEffect(() => {
		if (standalone || chats.openSeq === seenSeq.current) return;
		seenSeq.current = chats.openSeq;
		const c = chats.activeId ? chats.get(chats.activeId) : undefined;
		reset(c ? { id: c.id, msgs: c.msgs, conversationId: c.conversationId } : undefined);
		// The chat as the computer has it (D-177): an answer that came while another chat was open is
		// there (FL-302), and a question it is still on is watched again. If the computer can't be
		// reached, or is older than the route, what the phone remembers stays.
		if (!c?.conversationId) return;
		const conversation = c.conversationId;
		const mine = loadSeq.current;
		api
			.askConversation(conversation)
			.then((view) => {
				if (mine !== loadSeq.current) return;
				const { msgs: loaded, live, settled } = chatOfTurns(view.turns);
				finished.current = new Set(settled);
				setMsgs(loaded);
				setTask(live ? { task_id: live.task_id, conversation_id: conversation, state: live.state, reply: null, steps: [] } : null);
			})
			.catch(() => {});
	}, [chats.openSeq, chats.activeId, chats.get, reset, standalone, api]);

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
			const answer = answerMsg(tk);
			if (answer) push(answer);
			if (tk.state === "waiting_approval") void approvals.refresh();
			if (tk.state === "done") haptic("success");
			if (tk.state === "done" && tk.reply && speakAnswers && byVoice.current.has(tk.task_id)) speak(api.voiceReplySource(tk.task_id));
		},
		[push, speakAnswers, api, approvals.refresh],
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
		if (msgs.length === 0 && !task) return;
		const id = setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 50);
		return () => clearTimeout(id);
	}, [msgs, task?.steps.length, task]);

	const send = async (raw: string) => {
		const q = raw.trim();
		if (!q || sending) return;
		// A read of this chat still on its way would put the list back without this question.
		loadSeq.current += 1;
		haptic("tap");
		setSending(true);
		setText("");
		const spoken = heard !== null;
		setHeard(null);
		setVoiceNote(null);
		push({ id: `q_${Date.now()}_${msgs.length}`, who: "me", text: q });
		try {
			const r = await api.ask(q, conversationId);
			if (spoken) byVoice.current.add(r.task_id);
			setConversationId(r.conversation_id ?? undefined);
			setTask({ task_id: r.task_id, conversation_id: r.conversation_id, state: "running", reply: null, steps: [] });
		} catch (e) {
			const offline = isApiError(e) && e.kind === "offline";
			push({
				id: `e_${Date.now()}`,
				who: "system",
				text: offline ? "Can't reach your computer. Your question wasn't sent." : "That didn't go through. Try again.",
			});
			setText(q);
		} finally {
			setSending(false);
		}
	};

	const stop = async () => {
		if (!task) return;
		haptic("warning");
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
	const asked = msgs.some((m) => m.who === "me");
	const d = today.data;
	const brief = d?.brief?.trim() ? d.brief : null;
	// Approvals are shown one by one below; the assistant's questions have their own answer box.
	const needs = useMemo(() => (d ? needsOf(d).filter((n) => n.kind !== "approval" && n.kind !== "question") : []), [d]);
	const waiting: Approval[] = approvals.data?.approvals ?? [];
	const unreadable = approvals.data?.unreadable ?? [];
	const calm = !brief && needs.length === 0 && waiting.length === 0 && msgs.length === 0 && !running;
	const served = new Set(placesFor(versions).map((p) => p.key));

	return (
		<Screen>
			<View style={{ paddingTop: insets.top, backgroundColor: t.bg }}>
				<View style={styles.bar}>
					{standalone ? (
						<IconButton
							icon="chevron-back"
							label="Back"
							onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))}
							background={t.card}
							size={40}
						/>
					) : (
						<IconButton icon="menu" label="Open menu" hint="Your chats and every place in the app" onPress={drawer.open} testID="open-drawer" />
					)}
					<View style={{ flex: 1 }} />
					<IconButton
						icon="create-outline"
						label="New chat"
						onPress={() => {
							haptic("select");
							reset();
							if (!standalone) chats.newChat();
						}}
						testID="header-new-chat"
					/>
					<IconButton
						icon="hand-left-outline"
						label="Stop everything"
						hint="Asks before ending computer control and all running tasks"
						onPress={() => setConfirmStop(true)}
						color={t.danger}
						testID="stop-everything"
					/>
				</View>
				<View style={{ paddingBottom: space.s }}>
					<SimulationBanner />
				</View>
			</View>
			<KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
				<ScrollView
					ref={scroll}
					contentContainerStyle={styles.stream}
					keyboardShouldPersistTaps="handled"
					refreshControl={<RefreshControl refreshing={today.refreshing || approvals.refreshing} onRefresh={refreshAll} tintColor={t.muted} />}
					testID="home-stream"
				>
					<Hero greeting={d?.greeting ?? "Hello"} calm={calm} />
					{!d && !today.loading ? (
						<Txt variant="small" muted testID="home-today-error">
							{isApiError(today.error) && today.error.kind === "offline"
								? "Can't reach your computer, so your brief isn't here yet. Pull down to try again."
								: "Your brief didn't load. Pull down to try again."}
						</Txt>
					) : null}
					{brief ? <BriefMessage text={brief} /> : null}

					{decider.notice ? <Notice text={decider.notice.text} tone={decider.notice.tone} testID="home-approve-notice" /> : null}
					{noteSaved ? <Notice text={noteSaved} tone="good" testID="home-job-note-saved" /> : null}
					{waiting.length > 0 || unreadable.length > 0 ? (
						<StreamLabel testID="home-approvals-label">{`Waiting for your OK (${waiting.length})`}</StreamLabel>
					) : null}
					{unreadable.length > 0 ? (
						<Card tone="danger">
							<Txt testID="home-approvals-unreadable">{`Couldn't read ${unreadable.join(", ")} on the computer, so this list may be missing some. Check on the computer.`}</Txt>
						</Card>
					) : null}
					{waiting.slice(0, STREAM_APPROVALS).map((a) => (
						<StreamApproval key={a.id} a={a} busy={decider.busy === a.id} onAnswer={answerApproval} />
					))}
					{waiting.length > STREAM_APPROVALS ? (
						<ResultLine
							icon="checkmark-circle-outline"
							text={`${waiting.length - STREAM_APPROVALS} more waiting`}
							action="Open Approvals"
							onPress={openApprovals}
							testID="home-more-approvals"
						/>
					) : null}

					{needs.length > 0 ? <StreamLabel testID="home-needs-label">Needs you</StreamLabel> : null}
					{needs.slice(0, STREAM_NEEDS).map((n) => (
						<NeedCard key={n.id} n={n} onOpen={go} />
					))}
					{d && (needs.length > STREAM_NEEDS || d.appointments.length > 0) ? (
						<ResultLine
							icon="sunny-outline"
							text={
								needs.length > STREAM_NEEDS
									? `${needs.length - STREAM_NEEDS} more, and today's visits`
									: `${d.appointments.length} ${d.appointments.length === 1 ? "visit" : "visits"} today`
							}
							action="Open Today"
							onPress={openToday}
							testID="home-see-today"
						/>
					) : null}

					<AssistantQuestions />

					{msgs.length > 0 ? <View style={[styles.rule, { backgroundColor: t.separator }]} /> : null}
					{msgs.map((m) => (
						<ChatMessage key={m.id} m={m} onOpenApprovals={openApprovals} />
					))}
					{running && task ? <RunningSteps steps={task.steps} /> : null}
				</ScrollView>

				{heard !== null ? (
					<View style={[styles.voiceNote, { backgroundColor: t.card, alignItems: "flex-start" }]} accessibilityRole="alert" testID="voice-heard">
						<Icon name="mic-outline" size={20} color={t.accentInk} />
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
					<View style={[styles.voiceNote, { backgroundColor: t.card }]} accessibilityRole="alert" testID="voice-note">
						<Icon name="mic-outline" size={20} color={t.accentInk} />
						<Txt variant="small" style={{ flex: 1 }}>
							{voiceNote}
						</Txt>
						<Pressable onPress={() => setVoiceNote(null)} accessibilityRole="button" accessibilityLabel="Close note" hitSlop={12}>
							<Icon name="close" size={20} color={t.muted} />
						</Pressable>
					</View>
				) : null}

				{!asked && !running && !text && heard === null ? (
					<SuggestionChips chips={CHIPS} onPick={(c) => void send(c.ask)} onMore={() => setMoreOpen(true)} />
				) : null}

				<View style={[styles.composerWrap, { paddingBottom: Math.max(insets.bottom, space.s) }]}>
					<View style={[styles.composer, { backgroundColor: t.card, borderColor: t.separator }]} testID="composer">
						<IconButton icon="add" label="Add a photo or a note" onPress={() => setPlusOpen(true)} testID="composer-plus" size={40} iconSize={24} />
						<TextInput
							value={text}
							onChangeText={setText}
							placeholder="Ask anything"
							placeholderTextColor={t.muted}
							style={[styles.input, { color: t.text }, WEB_NO_OUTLINE]}
							multiline
							numberOfLines={1}
							accessibilityLabel="Your question"
							onSubmitEditing={() => void send(text)}
							submitBehavior="submit"
							returnKeyType="send"
							testID="ask-input"
						/>
						{running ? (
							<IconButton
								icon="stop"
								label="Stop"
								hint="Stops this question"
								onPress={() => void stop()}
								background={t.primary}
								color={t.onPrimary}
								size={40}
								iconSize={18}
								testID="ask-stop"
							/>
						) : text.trim() ? (
							<IconButton
								icon="arrow-up"
								label="Send"
								onPress={() => void send(text)}
								disabled={sending}
								background={t.primary}
								color={t.onPrimary}
								size={40}
								iconSize={22}
								testID="ask-send"
							/>
						) : (
							<HoldToTalk
								size="pill"
								control={talkControl}
								onHeard={putHeard}
								onProblem={(m) => {
									setHeard(null);
									setVoiceNote(m);
								}}
								onTap={() => setVoiceNote(VOICE_NOTE)}
								onState={(state, seconds, level) => setTalk({ state, seconds, level: level ?? null })}
							/>
						)}
					</View>
				</View>
			</KeyboardAvoidingView>

			{talk.state !== "idle" ? <VoiceState state={talk.state} seconds={talk.seconds} level={talk.level} onStop={() => talkControl.current?.stop()} /> : null}
			{!standalone ? <EdgeSwipe /> : null}

			<Sheet visible={plusOpen} title="Add" detail="A photo or a note for a job or for stock." onClose={() => setPlusOpen(false)}>
				{served.has("intake") ? (
					<Row
						icon="camera-outline"
						title="Photo for stock"
						detail="Take a photo, say what it is"
						onPress={() => {
							setPlusOpen(false);
							go("/stock/intake");
						}}
						testID="plus-stock"
					/>
				) : null}
				<Row
					icon="image-outline"
					title="Job photo"
					detail="Open the job, then Add a photo"
					onPress={() => {
						setPlusOpen(false);
						go("/jobs");
					}}
					testID="plus-job-photo"
				/>
				<Row
					icon="document-text-outline"
					title="Job note"
					detail="Pick the job and write it; it's saved on the job"
					onPress={() => {
						setPlusOpen(false);
						setNoteSaved(null);
						setNoteOpen(true);
					}}
					testID="plus-job-note"
				/>
			</Sheet>

			{noteOpen ? (
				<JobNoteSheet
					onClose={() => setNoteOpen(false)}
					onSaved={(words) => {
						setNoteOpen(false);
						setNoteSaved(words);
					}}
				/>
			) : null}

			<Sheet visible={moreOpen} title="Ask about" onClose={() => setMoreOpen(false)}>
				{MORE_SUGGESTIONS.map((s, i) => (
					<Row
						key={s}
						icon="sparkles-outline"
						title={s}
						onPress={() => {
							setMoreOpen(false);
							void send(s);
						}}
						accessibilityLabel={`Ask: ${s}`}
						testID={`more-suggestion-${i}`}
					/>
				))}
			</Sheet>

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
			{decider.practiceSheet}
		</Screen>
	);
}

/** The pill is the field's outline; the web preview's focus ring would draw a second box inside it. */
const WEB_NO_OUTLINE = (Platform.OS === "web" ? { outlineWidth: 0 } : null) as object | null;

const STREAM_CARD = { gap: space.m, padding: space.l } as const;

const styles = StyleSheet.create({
	stream: { paddingHorizontal: space.l, paddingBottom: space.xl, gap: space.m, flexGrow: 1 },
	bar: { flexDirection: "row", alignItems: "center", gap: space.xs, paddingHorizontal: space.s, minHeight: TAP },
	rule: { height: StyleSheet.hairlineWidth, marginVertical: space.s },
	composerWrap: { paddingHorizontal: space.m, paddingTop: space.xs },
	composer: {
		flexDirection: "row",
		alignItems: "flex-end",
		gap: space.xs,
		borderRadius: radius.l,
		borderWidth: StyleSheet.hairlineWidth,
		padding: 6,
		minHeight: TAP + 4,
	},
	input: { flex: 1, minHeight: 40, maxHeight: 140, paddingHorizontal: space.xs, paddingTop: 9, paddingBottom: 9, fontSize: 17 },
	voiceNote: {
		flexDirection: "row",
		alignItems: "center",
		gap: space.s,
		marginHorizontal: space.m,
		marginBottom: space.s,
		padding: space.m,
		borderRadius: radius.m,
	},
});
