import { memo, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Animated, Easing, ScrollView, StyleSheet, View } from "react-native";
import type { AskStep } from "../../api/types";
import { redactCards } from "../../lib/format";
import { haptic } from "../../lib/haptics";
import type { ChatMsg } from "../../session/ChatContext";
import { Button, Icon, type IconName, Txt } from "../../ui/components";
import { Appear, NATIVE_DRIVER, PressableScale, TypingDots, useReduceMotion } from "../../ui/motion";
import { radius, space, TAP, useTheme } from "../../ui/theme";
import type { Need } from "../TodayScreen";
import type { TalkState } from "./HoldToTalk";

/*
 * The pieces of Home's conversation stream (D-170): the calm hero, the brief as Gandalf's first
 * message, compact "needs you" cards with one action, chat messages, Myco-style status lines that
 * collapse into the answer, suggestion chips, and the full-screen voice state.
 *
 * D-172: the stream's pieces are memoised and take stable callbacks from Home, so typing in the
 * composer or a poll that finds nothing new does not render the conversation again.
 */

export const Hero = memo(function Hero({ greeting, calm }: { greeting: string; calm: boolean }) {
	return (
		<View style={[styles.hero, calm ? styles.heroCalm : null]} testID="home-hero">
			<Txt variant="display" accessibilityRole="header" style={calm ? { textAlign: "center" } : undefined}>
				{greeting}
			</Txt>
			<Txt variant="title" muted style={[{ fontWeight: "400" }, calm ? { textAlign: "center" } : undefined]}>
				How can I help you today?
			</Txt>
		</View>
	);
});

/** Gandalf's side of the conversation: plain text on the canvas, no bubble. */
function GandalfMark() {
	const t = useTheme();
	return (
		<View style={[styles.mark, { backgroundColor: t.card }]}>
			<Icon name="sparkles" size={14} color={t.accentInk} />
		</View>
	);
}

export const BriefMessage = memo(function BriefMessage({ text }: { text: string }) {
	return (
		<Appear>
			<View style={styles.assistant} testID="stream-brief" accessible accessibilityLabel={`Gandalf, your brief: ${redactCards(text)}`}>
				<View style={styles.assistantHead}>
					<GandalfMark />
					<Txt variant="tiny" muted style={{ textTransform: "uppercase", letterSpacing: 0.6 }}>
						Your brief
					</Txt>
				</View>
				<Txt testID="brief">{redactCards(text)}</Txt>
			</View>
		</Appear>
	);
});

export const StreamLabel = memo(function StreamLabel({ children, testID }: { children: string; testID?: string }) {
	return (
		<Txt variant="tiny" muted accessibilityRole="header" style={styles.streamLabel} testID={testID}>
			{children.toUpperCase()}
		</Txt>
	);
});

const ACTION: Record<Need["kind"], string> = {
	alert: "Open alert",
	approval: "Open Approvals",
	question: "Answer",
	callback: "Open task",
	lead: "Open lead",
	estimate: "Open estimate",
	invoice: "Open invoice",
	task: "Open task",
	unanswered: "Review",
};

export function actionFor(n: Pick<Need, "kind" | "id">): string {
	if (n.id === "alerts") return "Open alerts";
	return ACTION[n.kind] ?? "Open";
}

/** A compact "needs you" card: what it is, one line of detail, one action. */
export const NeedCard = memo(function NeedCard({ n, onOpen }: { n: Need; onOpen: (href: string) => void }) {
	const t = useTheme();
	const action = actionFor(n);
	return (
		<View style={[styles.need, { backgroundColor: t.card }]} testID={`home-need-${n.id}`}>
			<View style={[styles.needDot, { backgroundColor: n.urgent ? t.dangerSoft : t.primarySoft }]}>
				<Icon name={n.icon} size={18} color={n.urgent ? t.danger : t.accentInk} />
			</View>
			<View style={{ flex: 1, gap: 2 }}>
				<Txt variant="heading" numberOfLines={2}>
					{n.title}
				</Txt>
				{n.detail ? (
					<Txt variant="small" muted numberOfLines={2}>
						{redactCards(n.detail)}
					</Txt>
				) : null}
			</View>
			<PressableScale
				onPress={() => {
					haptic("select");
					onOpen(n.href);
				}}
				accessibilityRole="button"
				accessibilityLabel={`${action}: ${n.title}`}
				testID={`need-${n.id}`}
				hitSlop={6}
				style={({ pressed }) => [styles.needAction, { backgroundColor: pressed ? t.border : t.cardAlt }]}
			>
				<Txt variant="small" style={{ fontWeight: "600" }}>
					{action}
				</Txt>
			</PressableScale>
		</View>
	);
});

/** A compact result line with one action ("4 more waiting · Open Approvals"). */
export const ResultLine = memo(function ResultLine({
	icon,
	text,
	action,
	onPress,
	testID,
}: {
	icon: IconName;
	text: string;
	action: string;
	onPress: () => void;
	testID?: string;
}) {
	const t = useTheme();
	return (
		<PressableScale
			onPress={onPress}
			accessibilityRole="button"
			accessibilityLabel={`${text}. ${action}`}
			testID={testID}
			style={({ pressed }) => [styles.result, { backgroundColor: pressed ? t.cardAlt : t.card }]}
		>
			<Icon name={icon} size={18} color={t.muted} />
			<Txt variant="small" style={{ flex: 1 }}>
				{text}
			</Txt>
			<Txt variant="small" style={{ fontWeight: "600" }}>
				{action}
			</Txt>
			<Icon name="chevron-forward" size={16} color={t.muted} />
		</PressableScale>
	);
});

/** A status line: a check when done, a spinner when it is the step running now. */
function StatusLine({ text, running }: { text: string; running: boolean }) {
	const t = useTheme();
	return (
		<View style={styles.statusLine}>
			{running ? <TypingDots color={t.muted} size={5} /> : <Icon name="checkmark-circle" size={16} color={t.muted} />}
			<Txt variant="small" muted style={{ flex: 1 }}>
				{redactCards(text)}
			</Txt>
		</View>
	);
}

/** While Gandalf works: each step as a line, the newest still turning. */
export const RunningSteps = memo(function RunningSteps({ steps }: { steps: AskStep[] }) {
	return (
		<Appear>
			<View style={styles.assistant} testID="ask-steps" accessibilityLiveRegion="polite">
				<View style={styles.assistantHead}>
					<GandalfMark />
					<Txt variant="small" muted>
						Working on it…
					</Txt>
				</View>
				<View style={{ gap: 6, paddingLeft: 2 }}>
					{steps.length === 0 ? <StatusLine text="Thinking…" running /> : null}
					{steps.map((s, i) => (
						<StatusLine key={`${s.at}_${i}`} text={i === steps.length - 1 ? `${s.text}…` : s.text} running={i === steps.length - 1} />
					))}
				</View>
			</View>
		</Appear>
	);
});

/** Once answered, the steps fold into one line above the answer; a tap opens them. */
function FoldedSteps({ id, steps }: { id: string; steps: { at: string; text: string }[] }) {
	const t = useTheme();
	const [open, setOpen] = useState(false);
	return (
		<View style={{ gap: 6 }}>
			<PressableScale
				onPress={() => setOpen((v) => !v)}
				accessibilityRole="button"
				accessibilityLabel={open ? "Hide the steps" : `Show the ${steps.length} ${steps.length === 1 ? "step" : "steps"} Gandalf took`}
				accessibilityState={{ expanded: open }}
				testID={`steps-toggle-${id}`}
				hitSlop={8}
				style={styles.fold}
			>
				<Txt variant="small" muted>
					{`${steps.length} ${steps.length === 1 ? "step" : "steps"}`}
				</Txt>
				<Icon name={open ? "chevron-up" : "chevron-down"} size={14} color={t.muted} />
			</PressableScale>
			{open ? steps.map((s, i) => <StatusLine key={`${s.at}_${i}`} text={s.text} running={false} />) : null}
		</View>
	);
}

export const ChatMessage = memo(function ChatMessage({ m, onOpenApprovals }: { m: ChatMsg; onOpenApprovals: () => void }) {
	const t = useTheme();
	const who = m.who === "me" ? "You" : m.who === "gandalf" ? "Gandalf" : "Note";
	if (m.who === "me") {
		return (
			<Appear style={{ alignItems: "flex-end" }}>
				<View accessible accessibilityLabel={`${who}: ${m.text}`} style={[styles.mine, { backgroundColor: t.bubbleOut }]}>
					<Txt color={t.onBubbleOut}>{redactCards(m.text)}</Txt>
				</View>
			</Appear>
		);
	}
	return (
		<Appear style={styles.assistant}>
			{m.who === "gandalf" ? (
				<View style={styles.assistantHead}>
					<GandalfMark />
					{m.steps && m.steps.length > 0 ? <FoldedSteps id={m.id} steps={m.steps} /> : null}
				</View>
			) : null}
			<View accessible accessibilityLabel={`${who}: ${m.text}`} style={m.who === "system" ? [styles.note, { backgroundColor: t.card }] : undefined}>
				<Txt variant={m.who === "system" ? "small" : "body"} color={m.who === "system" ? t.muted : t.text}>
					{redactCards(m.text)}
				</Txt>
			</View>
			{m.state === "waiting_approval" ? <Button label="Open Approvals" kind="secondary" onPress={onOpenApprovals} style={{ alignSelf: "flex-start" }} /> : null}
		</Appear>
	);
});

export type Chip = { key: string; label: string; ask: string };

export function SuggestionChips({ chips, onPick, onMore }: { chips: Chip[]; onPick: (c: Chip) => void; onMore: () => void }) {
	const t = useTheme();
	return (
		<ScrollView
			horizontal
			showsHorizontalScrollIndicator={false}
			style={{ flexGrow: 0, flexShrink: 0 }}
			contentContainerStyle={styles.chips}
			keyboardShouldPersistTaps="handled"
			testID="home-chips"
		>
			{chips.map((c) => (
				<PressableScale
					key={c.key}
					onPress={() => {
						haptic("select");
						onPick(c);
					}}
					accessibilityRole="button"
					accessibilityLabel={`Ask: ${c.label}`}
					testID={`chip-${c.key}`}
					style={({ pressed }) => [styles.chip, { backgroundColor: pressed ? t.cardAlt : t.card, borderColor: t.separator }]}
				>
					<Txt variant="small">{c.label}</Txt>
				</PressableScale>
			))}
			<PressableScale
				onPress={onMore}
				accessibilityRole="button"
				accessibilityLabel="More suggestions"
				testID="chip-more"
				style={({ pressed }) => [styles.chip, { backgroundColor: pressed ? t.cardAlt : t.card, borderColor: t.separator }]}
			>
				<Txt variant="small">More</Txt>
			</PressableScale>
		</ScrollView>
	);
}

/**
 * The full-screen voice state: a calm canvas, a big level orb that follows the microphone when the
 * recorder meters (else a slow pulse, or nothing moving with Reduce Motion), and a big Stop.
 */
export function VoiceState({ state, seconds, level, onStop }: { state: TalkState; seconds: number; level: number | null; onStop: () => void }) {
	const t = useTheme();
	const scale = useRef(new Animated.Value(1)).current;
	const still = useReduceMotion();
	const metered = level !== null;
	useEffect(() => {
		if (state !== "recording" || still) {
			scale.setValue(1);
			return;
		}
		const native = NATIVE_DRIVER;
		if (metered) {
			Animated.timing(scale, { toValue: 1 + (level ?? 0) * 0.55, duration: 110, useNativeDriver: native }).start();
			return;
		}
		const loop = Animated.loop(
			Animated.sequence([
				Animated.timing(scale, { toValue: 1.12, duration: 900, easing: Easing.inOut(Easing.quad), useNativeDriver: native }),
				Animated.timing(scale, { toValue: 1, duration: 900, easing: Easing.inOut(Easing.quad), useNativeDriver: native }),
			]),
		);
		loop.start();
		return () => loop.stop();
	}, [state, still, metered, level, scale]);

	const recording = state === "recording";
	return (
		<View style={[StyleSheet.absoluteFill, styles.voice, { backgroundColor: t.bg }]} pointerEvents="box-none" testID="voice-live">
			<View style={styles.voiceMiddle} pointerEvents="none" accessibilityRole="alert" accessibilityLiveRegion="polite">
				<Animated.View style={[styles.orbHalo, { backgroundColor: t.accentSoft, transform: [{ scale }] }]}>
					<View style={[styles.orb, { backgroundColor: t.accent }]}>
						{recording ? <Icon name="mic" size={40} color={t.onAccent} /> : <ActivityIndicator color={t.onAccent} />}
					</View>
				</Animated.View>
				<Txt variant="title" style={{ textAlign: "center" }}>
					{recording ? "Listening…" : "Hearing what you said…"}
				</Txt>
				<Txt muted style={{ textAlign: "center" }}>
					{recording ? `${seconds}s of 60. Let go to see the words. Nothing is sent until you press Send.` : "The words come back to the box for you to check."}
				</Txt>
			</View>
			{recording ? (
				<View style={styles.voiceBottom} pointerEvents="box-none">
					<PressableScale
						onPress={onStop}
						accessibilityRole="button"
						accessibilityLabel="Stop and see the words"
						testID="voice-stop"
						style={({ pressed }) => [styles.bigStop, { backgroundColor: pressed ? t.cardAlt : t.card, borderColor: t.border }]}
					>
						<View style={[styles.stopSquare, { backgroundColor: t.text }]} />
					</PressableScale>
					<Txt variant="small" muted>
						Stop
					</Txt>
				</View>
			) : null}
		</View>
	);
}

const styles = StyleSheet.create({
	hero: { gap: space.xs, paddingTop: space.l, paddingBottom: space.s },
	heroCalm: { paddingTop: "38%", alignItems: "center" },
	assistant: { gap: space.s },
	assistantHead: { flexDirection: "row", alignItems: "center", gap: space.s },
	mark: { width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center" },
	streamLabel: { paddingTop: space.m, letterSpacing: 0.6 },
	need: { flexDirection: "row", alignItems: "center", gap: space.m, padding: space.m, paddingLeft: space.m, borderRadius: radius.m, minHeight: TAP + 12 },
	needDot: { width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center" },
	needAction: { borderRadius: radius.pill, paddingHorizontal: space.m, minHeight: 36, alignItems: "center", justifyContent: "center" },
	result: { flexDirection: "row", alignItems: "center", gap: space.s, padding: space.m, borderRadius: radius.m, minHeight: TAP },
	statusLine: { flexDirection: "row", alignItems: "center", gap: space.s, minHeight: 22 },
	fold: { flexDirection: "row", alignItems: "center", gap: 4 },
	mine: { maxWidth: "84%", borderRadius: radius.l, paddingHorizontal: space.l, paddingVertical: space.m },
	note: { borderRadius: radius.s, paddingHorizontal: space.m, paddingVertical: space.s },
	chips: { gap: space.s, paddingHorizontal: space.l, paddingBottom: space.s },
	chip: {
		minHeight: 40,
		borderRadius: radius.pill,
		borderWidth: StyleSheet.hairlineWidth,
		paddingHorizontal: space.l,
		alignItems: "center",
		justifyContent: "center",
	},
	voice: { zIndex: 20, alignItems: "center", justifyContent: "space-between", paddingHorizontal: space.xl },
	voiceMiddle: { flex: 1, alignItems: "center", justifyContent: "center", gap: space.l },
	orbHalo: { width: 200, height: 200, borderRadius: 100, alignItems: "center", justifyContent: "center", marginBottom: space.xl },
	orb: { width: 120, height: 120, borderRadius: 60, alignItems: "center", justifyContent: "center" },
	voiceBottom: { alignItems: "center", gap: space.s, paddingBottom: space.xxxl },
	bigStop: { width: 84, height: 84, borderRadius: 42, alignItems: "center", justifyContent: "center", borderWidth: StyleSheet.hairlineWidth },
	stopSquare: { width: 26, height: 26, borderRadius: 6 },
});
