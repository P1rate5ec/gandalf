import * as Haptics from "expo-haptics";
import { useRef, useState } from "react";
import { Animated, PanResponder, Platform, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import type { Approval, ApprovalAnswer } from "../api/types";
import { useResource } from "../hooks/useResource";
import { approvalKindLabel, decide, holdsCard, OUTCOME_WORDS } from "../lib/approve";
import { type BiometricResult, confirmWithBiometrics } from "../lib/biometric";
import { formatExpires, formatMoney } from "../lib/format";
import { useLive } from "../session/LiveContext";
import { useSession } from "../session/SessionContext";
import { Button, Card, ConfirmSheet, EmptyView, ErrorView, Icon, LoadingView, Pill, Screen, ScreenHeader, Txt } from "../ui/components";
import { radius, space, useTheme } from "../ui/theme";

const SWIPE = 110;

function SwipeCard({ a, busy, onAnswer }: { a: Approval; busy: boolean; onAnswer: (answer: ApprovalAnswer) => void }) {
	const t = useTheme();
	const x = useRef(new Animated.Value(0)).current;
	const answerRef = useRef(onAnswer);
	answerRef.current = onAnswer;
	const pan = useRef(
		PanResponder.create({
			onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dx) > 14 && Math.abs(g.dx) > Math.abs(g.dy) * 1.6,
			onPanResponderMove: Animated.event([null, { dx: x }], { useNativeDriver: false }),
			onPanResponderRelease: (_e, g) => {
				const answer: ApprovalAnswer | null = g.dx > SWIPE ? "approve" : g.dx < -SWIPE ? "decline" : null;
				Animated.spring(x, { toValue: 0, useNativeDriver: Platform.OS !== "web" }).start();
				if (answer) answerRef.current(answer);
			},
			onPanResponderTerminate: () => Animated.spring(x, { toValue: 0, useNativeDriver: Platform.OS !== "web" }).start(),
		}),
	).current;
	const rotate = x.interpolate({ inputRange: [-300, 0, 300], outputRange: ["-4deg", "0deg", "4deg"] });
	const approveOpacity = x.interpolate({ inputRange: [0, SWIPE], outputRange: [0, 1], extrapolate: "clamp" });
	const declineOpacity = x.interpolate({ inputRange: [-SWIPE, 0], outputRange: [1, 0], extrapolate: "clamp" });
	const card = holdsCard(a);

	return (
		<View testID={`approval-${a.id}`}>
			<View style={[StyleSheet.absoluteFill, styles.under]} pointerEvents="none">
				<Animated.View style={[styles.hint, { backgroundColor: t.goodSoft, opacity: approveOpacity }]}>
					<Icon name="checkmark" size={28} color={t.good} />
					<Txt variant="heading" color={t.good}>
						Approve
					</Txt>
				</Animated.View>
				<Animated.View style={[styles.hint, styles.hintRight, { backgroundColor: t.dangerSoft, opacity: declineOpacity }]}>
					<Txt variant="heading" color={t.danger}>
						Decline
					</Txt>
					<Icon name="close" size={28} color={t.danger} />
				</Animated.View>
			</View>
			<Animated.View
				{...pan.panHandlers}
				style={{ transform: [{ translateX: x }, { rotate }] }}
				accessibilityActions={[
					{ name: "approve", label: "Approve" },
					{ name: "decline", label: "Decline" },
				]}
				onAccessibilityAction={(e) => onAnswer(e.nativeEvent.actionName === "approve" ? "approve" : "decline")}
			>
				<Card style={{ gap: space.m }}>
					<View style={{ flexDirection: "row", gap: space.s, flexWrap: "wrap" }}>
						<Pill label={approvalKindLabel(a.kind)} tone="primary" />
						{a.needs_face_id ? <Pill label="Face ID needed" tone="accent" /> : null}
						<Pill label={formatExpires(a.expires_at)} />
					</View>
					<Txt variant="title">{a.title}</Txt>
					<Txt muted>{a.summary}</Txt>
					{a.money ? (
						<View style={[styles.money, { backgroundColor: t.accentSoft }]}>
							<Txt variant="small" muted>
								Amount
							</Txt>
							<Txt variant="title" testID={`approval-money-${a.id}`}>
								{formatMoney(a.money)}
							</Txt>
						</View>
					) : null}
					<Txt variant="tiny" muted style={{ textTransform: "uppercase" }}>
						Exactly what will happen
					</Txt>
					<View style={[styles.payload, { backgroundColor: t.cardAlt, borderColor: t.border }]}>
						<Txt
							selectable
							variant="small"
							style={{ fontFamily: Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" }) }}
							testID={`approval-payload-${a.id}`}
						>
							{a.payload}
						</Txt>
					</View>
					{card ? (
						<View style={[styles.money, { backgroundColor: t.dangerSoft }]} testID={`approval-card-${a.id}`}>
							<Txt color={t.danger}>These words hold a card number, so the phone can't approve them. Approve on the computer, or decline here.</Txt>
						</View>
					) : null}
					<View style={{ flexDirection: "row", gap: space.s }}>
						<Button
							label="Decline"
							kind="secondary"
							icon="close"
							onPress={() => onAnswer("decline")}
							disabled={busy}
							style={{ flex: 1 }}
							accessibilityLabel={`Decline: ${a.title}`}
							testID={`decline-${a.id}`}
						/>
						<Button
							label="Approve"
							kind="good"
							icon={a.needs_face_id ? "scan" : "checkmark"}
							onPress={() => onAnswer("approve")}
							busy={busy}
							disabled={card}
							style={{ flex: 1.4 }}
							accessibilityLabel={`Approve: ${a.title}`}
							testID={`approve-${a.id}`}
						/>
					</View>
					<Txt variant="small" muted style={{ textAlign: "center" }}>
						Swipe right to approve, left to decline
					</Txt>
				</Card>
			</Animated.View>
		</View>
	);
}

type Props = { confirm?: (prompt: string) => Promise<BiometricResult> };

export default function ApproveScreen({ confirm = confirmWithBiometrics }: Props) {
	const t = useTheme();
	const { api, me, mock } = useSession();
	const live = useLive();
	const r = useResource(async (x) => x.approvals());
	const [busy, setBusy] = useState<string | null>(null);
	const [notice, setNotice] = useState<{ text: string; tone: "good" | "danger" | "plain" } | null>(null);
	const [practice, setPractice] = useState<Approval | null>(null);

	const run = async (a: Approval, answer: ApprovalAnswer, confirmFn: (p: string) => Promise<BiometricResult>) => {
		setBusy(a.id);
		setNotice(null);
		try {
			const res = await decide(api, a, answer, confirmFn);
			if (!res.done) {
				if (res.why === "biometric" && res.unavailable && mock && Platform.OS === "web") {
					setPractice(a);
					return;
				}
				setNotice({ text: res.message, tone: "danger" });
				// Gone or answered elsewhere: take it off this list.
				if (res.why === "refused" && (res.refusal === "not_found" || res.refusal === "already_answered")) {
					r.setData((prev) => (prev ? { ...prev, approvals: prev.approvals.filter((x) => x.id !== a.id) } : prev));
					void live.refreshApprovals();
				}
				return;
			}
			if (Platform.OS !== "web") void Haptics.notificationAsync(res.outcome === "approved" ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Warning);
			const sim = res.outcome === "approved" && me?.simulation ? " Simulation: nothing real was sent." : "";
			const nothingDone = res.outcome === "changed" || res.outcome === "refused";
			setNotice({ text: `${OUTCOME_WORDS[res.outcome] ?? OUTCOME_WORDS.refused}${sim}`, tone: res.outcome === "approved" ? "good" : nothingDone ? "danger" : "plain" });
			r.setData((prev) => (prev ? { ...prev, approvals: prev.approvals.filter((x) => x.id !== a.id) } : prev));
			// It changed or was refused: read the list again (the words, and so the hash, may be new).
			if (nothingDone) void r.refresh();
			void live.refreshApprovals();
		} catch (e) {
			const message = e instanceof Error ? e.message : "Something went wrong.";
			setNotice({ text: `${message} Nothing was done.`, tone: "danger" });
		} finally {
			setBusy(null);
		}
	};

	const list = r.data?.approvals ?? [];
	const unreadable = r.data?.unreadable ?? [];
	return (
		<Screen>
			<ScreenHeader title="Approve" subtitle={list.length > 0 ? `${list.length} waiting for your OK` : undefined} />
			{notice ? (
				<View
					accessibilityRole="alert"
					accessibilityLiveRegion="polite"
					style={[styles.notice, { backgroundColor: notice.tone === "good" ? t.goodSoft : notice.tone === "danger" ? t.dangerSoft : t.cardAlt }]}
					testID="approve-notice"
				>
					<Txt color={notice.tone === "good" ? t.good : notice.tone === "danger" ? t.danger : t.text}>{notice.text}</Txt>
				</View>
			) : null}
			{r.loading ? (
				<LoadingView />
			) : !r.data ? (
				<ErrorView error={r.error} onRetry={r.reload} />
			) : (
				<ScrollView
					contentContainerStyle={{ padding: space.l, gap: space.l, paddingBottom: space.xxl, flexGrow: 1 }}
					refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.primary} />}
				>
					{unreadable.length > 0 ? (
						<Card tone="danger">
							<Txt testID="approvals-unreadable">{`Couldn't read ${unreadable.join(", ")} on the computer, so this list may be missing some. Check on the computer.`}</Txt>
						</Card>
					) : null}
					{list.length === 0 && unreadable.length === 0 ? (
						<EmptyView title="All clear" detail="Nothing is waiting for your OK. Gandalf asks here before anything goes out." />
					) : (
						list.map((a) => <SwipeCard key={a.id} a={a} busy={busy === a.id} onAnswer={(ans) => void run(a, ans, confirm)} />)
					)}
				</ScrollView>
			)}
			<ConfirmSheet
				visible={practice !== null}
				title="Practice approval"
				detail="This web preview can't check Face ID. On a phone, Face ID or your passcode is asked here. Approve this practice item?"
				confirmLabel="Approve (practice)"
				onCancel={() => setPractice(null)}
				onConfirm={() => {
					const a = practice;
					setPractice(null);
					if (a) void run(a, "approve", async () => ({ ok: true }));
				}}
			/>
		</Screen>
	);
}

const styles = StyleSheet.create({
	under: { flexDirection: "row", borderRadius: radius.m, overflow: "hidden" },
	hint: { position: "absolute", top: 0, bottom: 0, left: 0, right: 0, flexDirection: "row", alignItems: "center", gap: space.s, paddingHorizontal: space.xl, borderRadius: radius.m },
	hintRight: { justifyContent: "flex-end" },
	money: { borderRadius: radius.s, padding: space.m },
	payload: { borderRadius: radius.s, borderWidth: StyleSheet.hairlineWidth, padding: space.m },
	notice: { marginHorizontal: space.l, padding: space.m, borderRadius: radius.s },
});
